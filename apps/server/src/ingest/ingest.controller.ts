import { BadRequestException, Controller, ForbiddenException, Get, Header, HttpCode, Inject, Logger, NotFoundException, Param, Post, Query, Req } from '@nestjs/common';
import { createEvent, Topics } from '@crm/contracts';
import { withSystem, withTenant, type Db, type Tx } from '@crm/db';
import { logWebhook, type WebhookResult, applyEmailEvent, applySmsStatus, handleInboundSms, markOrderPaid, markSeen, receiveBankTransaction, receiveMarketplaceOrder, recordCallEvent, recordInbound, shopByExternal, type MessageAttachment } from '@crm/domain';
import { META_ADAPTERS, ZALO_PLATFORM_ADAPTER, isMetaAdapter, metaAdapterForWebhook, metaPlatformContext, safeEqual, zaloConversationRecipient, zaloPlatformContext } from '@crm/integrations';
import type { AdapterContext, AnyProvider, CommerceProvider, EmailProvider, IntegrationKind, IntegrationRegistry, MessagingProvider, PaymentProvider, RawWebhookInput, SmsProvider, VoiceProvider } from '@crm/integrations';
import { enqueue } from '@crm/kafka';
import { CONFIG, DB, Public, type AppConfig } from '@crm/nest-common';
import { integrationContext } from '@crm/workers';
import type { Request } from 'express';
import { INTEGRATIONS } from '../tokens.js';
import { mockWebhookPolicy } from './mock-policy.js';

const KINDS: IntegrationKind[] = ['messaging', 'voice', 'sms', 'email', 'payment', 'commerce'];
const UUID = /^[0-9a-f-]{36}$/i;
/** Mã hub.challenge của Meta là chuỗi số; chỉ trả lại chuỗi an toàn để không phản chiếu nội dung tùy ý. */
const CHALLENGE = /^[A-Za-z0-9._-]{1,128}$/;


/**
 * Cổng nhận webhook từ Zalo OA, Messenger, Instagram, WhatsApp, Telegram, tổng đài, SMS, email, cổng thanh toán.
 * Xác thực chữ ký bằng adapter → ghi DB + outbox trong một transaction → trả 200 nhanh.
 * Production: ingest chạy nhiều replica sau Ingress, chịu được đỉnh tải livestream/flash sale.
 */
@Controller('webhooks')
export class IngestController {
  private readonly logger = new Logger(IngestController.name);

  constructor(@Inject(DB) private readonly db: Db, @Inject(INTEGRATIONS) private readonly reg: IntegrationRegistry, @Inject(CONFIG) private readonly cfg: AppConfig) {}

  @Public() @Get('zalo-oa')
  verifyZaloPlatform() { return { ok: true }; }

  @Public() @Post('zalo-oa') @HttpCode(200)
  async receiveZaloPlatform(@Req() req: Pick<Request, 'body' | 'headers'> & { rawBody?: Buffer }) {
    const raw: RawWebhookInput = { headers: lower(req.headers), body: req.body, rawBody: req.rawBody?.toString('utf8') };
    if (isZaloRegistrationProbe(raw)) return { received: 0 };
    const ctx = zaloPlatformContext('');
    if (!ctx) throw new NotFoundException();
    const a = this.reg.get<MessagingProvider>('messaging', ZALO_PLATFORM_ADAPTER);
    const body = raw.body as { app_id?: unknown } | null;
    if (body?.app_id !== ctx.settings.appId || !a.verifyWebhook(ctx, raw)) throw new ForbiddenException('Sai chữ ký webhook Zalo');
    const oaId = zaloConversationRecipient(raw);
    if (!oaId) return { received: 0 };
    const route = await withSystem(this.db, (tx) => tx.selectFrom('zalo_platform_routes').select('owner_tenant_id')
      .where('oa_id', '=', oaId).where('app_id', '=', String(ctx.settings.appId)).executeTakeFirst());
    if (!route) return { received: 0 };
    return withTenant(this.db, route.owner_tenant_id, async (tx) => {
      const account = await tx.selectFrom('channel_accounts').select('id')
        .where('adapter', '=', ZALO_PLATFORM_ADAPTER).where('channel', '=', 'zalo')
        .where('external_id', '=', oaId).where('status', '!=', 'disconnected').forShare().executeTakeFirst();
      if (!account) return { received: 0 };
      const current = await tx.selectFrom('zalo_platform_routes').select('oa_id').where('oa_id', '=', oaId)
        .where('app_id', '=', String(ctx.settings.appId)).executeTakeFirst();
      if (!current) return { received: 0 };
      const result = await this.messaging(tx, route.owner_tenant_id, a, { ...ctx, tenantId: route.owner_tenant_id }, raw, account.id);
      await logWebhook(tx, route.owner_tenant_id, { kind: 'messaging', adapter: a.id, result: resultOf(result),
        event: eventOf('messaging', result), ref: refOf(result) });
      return result;
    });
  }

  @Public() @Get('meta') @Header('Content-Type', 'text/plain; charset=utf-8') @Header('X-Content-Type-Options', 'nosniff')
  verifyMetaPlatform(@Query('hub.mode') mode?: string, @Query('hub.verify_token') token?: string, @Query('hub.challenge') challenge?: string) {
    const ctx = metaPlatformContext('');
    if (!ctx || mode !== 'subscribe' || typeof token !== 'string' || !safeEqual(token, ctx.secrets.verifyToken) ||
        typeof challenge !== 'string' || !CHALLENGE.test(challenge)) throw new ForbiddenException('Mã xác minh Meta không hợp lệ');
    return challenge;
  }

  @Public() @Post('meta') @HttpCode(200)
  async receiveMetaPlatform(@Req() req: Pick<Request, 'body' | 'headers'> & { rawBody?: Buffer }) {
    const ctx = metaPlatformContext('');
    const id = metaAdapterForWebhook(req.body);
    if (!ctx || !id) throw new NotFoundException();
    const adapter = this.reg.get<MessagingProvider>('messaging', id);
    const raw: RawWebhookInput = { headers: lower(req.headers), body: req.body, rawBody: req.rawBody?.toString('utf8') };
    if (!adapter.verifyWebhook(ctx, raw)) throw new ForbiddenException('Sai chữ ký webhook Meta');
    const ids = metaEventIds(adapter, ctx, raw);
    if (!ids.length) return { received: 0 };
    const appId = String(ctx.settings.appId);
    const routes = await withSystem(this.db, (tx) => tx.selectFrom('meta_platform_routes').select('owner_tenant_id')
      .where('app_id', '=', appId).where('adapter', '=', id).where('external_id', 'in', ids).distinct().execute());
    let received = 0;
    for (const { owner_tenant_id: tenantId } of routes) {
      const result = await withTenant(this.db, tenantId, async (tx) => {
        const result = await this.messaging(tx, tenantId, adapter, { ...ctx, tenantId }, raw, undefined, appId);
        await logWebhook(tx, tenantId, { kind: 'messaging', adapter: id, result: resultOf(result) });
        return result;
      });
      received += result.received;
    }
    return { received };
  }

  /** Một URL cho cả ba Webhook object khi dùng cùng ứng dụng Meta. */
  @Public() @Get(':kind/:adapter/:tenantId') @Header('Content-Type', 'text/plain; charset=utf-8') @Header('X-Content-Type-Options', 'nosniff')
  async verify(@Param('kind') kind: string, @Param('adapter') adapterId: string, @Param('tenantId') tenantId: string,
    @Query('hub.mode') mode?: string, @Query('hub.verify_token') token?: string, @Query('hub.challenge') challenge?: string) {
    if (adapterId !== 'meta' && !isMetaAdapter(adapterId)) {
      if (challenge === undefined) return 'ok';
      if (typeof challenge !== 'string' || !CHALLENGE.test(challenge)) throw new BadRequestException('hub.challenge không hợp lệ');
      return challenge;
    }
    if (kind !== 'messaging' || !UUID.test(tenantId)) throw new NotFoundException();
    if (mode !== 'subscribe' || typeof token !== 'string' || typeof challenge !== 'string' || !CHALLENGE.test(challenge)) {
      throw new BadRequestException('Yêu cầu xác minh webhook Meta không hợp lệ');
    }
    const ids = isMetaAdapter(adapterId) ? [adapterId] : [...META_ADAPTERS];
    const valid = await withTenant(this.db, tenantId, async (tx) => {
      const rows = await tx.selectFrom('integration_configs').selectAll().where('kind', '=', 'messaging')
        .where('adapter', 'in', ids).where('enabled', '=', true).execute();
      return rows.some((row) => safeEqual(token, integrationContext(tenantId, row).secrets.verifyToken));
    });
    if (!valid) throw new ForbiddenException('Webhook Verify Token của Meta không hợp lệ');
    return challenge;
  }

  @Public() @Post(':kind/:adapter/:tenantId') @HttpCode(200)
  async receive(@Param('kind') kind: IntegrationKind, @Param('adapter') adapterId: string, @Param('tenantId') tenantId: string, @Req() req: Request & { rawBody?: Buffer }) {
    if (adapterId === ZALO_PLATFORM_ADAPTER || !KINDS.includes(kind) || !UUID.test(tenantId)) throw new NotFoundException();
    if (kind === 'messaging' && adapterId === 'meta') {
      const provider = metaAdapterForWebhook(req.body);
      if (!provider) throw new BadRequestException('Webhook object của Meta không hỗ trợ');
      adapterId = provider;
    }
    if (kind === 'messaging' && isMetaAdapter(adapterId) && metaAdapterForWebhook(req.body) !== adapterId) {
      throw new BadRequestException('Webhook object không khớp với kênh Meta');
    }
    if (mockWebhookPolicy(this.cfg.APP_ENV, adapterId, true) === 'not_found') throw new NotFoundException('Adapter không tồn tại');
    let adapter: AnyProvider;
    try { adapter = this.reg.get(kind, adapterId); } catch { throw new NotFoundException('Adapter không tồn tại'); }
    const raw: RawWebhookInput = { headers: lower(req.headers), body: req.body, rawBody: req.rawBody?.toString('utf8') };
    if (kind === 'messaging' && adapter.id === 'zalo-oa' && isZaloRegistrationProbe(raw)) return { received: 0 };

    // M12c: mọi webhook đều ghi nhật ký (kể cả sai chữ ký, lỗi), ghi riêng để lỗi xử lý không cuốn mất dòng nhật ký
    const log = async (result: WebhookResult, e: { event?: string; error?: string; ref?: string }) => {
      try { await withTenant(this.db, tenantId, (tx) => logWebhook(tx, tenantId, { kind, adapter: adapterId, result, ...e })); } catch { /* cửa hàng không tồn tại */ }
    };
    try {
      const r = await this.handle(kind, adapter, adapterId, tenantId, raw);
      await log(resultOf(r), { event: eventOf(kind, r), ref: refOf(r) });
      return r;
    } catch (e) {
      if (this.cfg.APP_ENV === 'demo' && kind === 'messaging' && adapter.id === 'zalo-oa' && e instanceof ForbiddenException) {
        const body = raw.body as { event_name?: unknown; app_id?: unknown; timestamp?: unknown } | null;
        this.logger.warn({
          event: 'zalo_webhook_rejected_shape',
          reason: e.message === 'Sai chữ ký webhook' ? 'signature' : 'integration',
          signatureHeader: raw.headers['x-zevent-signature'] !== undefined,
          eventName: typeof body?.event_name === 'string',
          appId: typeof body?.app_id === 'string',
          timestamp: typeof body?.timestamp,
          conversationRecipient: zaloConversationRecipient(raw) !== null,
        });
      }
      const msg = e instanceof Error ? e.message : String(e);
      await log(e instanceof ForbiddenException && /chữ ký|xác thực/i.test(msg) ? 'bad_signature' : 'error', { event: kind, error: msg });
      throw e;
    }
  }

  private handle(kind: IntegrationKind, adapter: AnyProvider, adapterId: string, tenantId: string, raw: RawWebhookInput) {
    return withTenant(this.db, tenantId, async (tx) => {
      const ctx = await contextFor(tx, tenantId, kind, adapterId);
      if (mockWebhookPolicy(this.cfg.APP_ENV, adapterId, !!ctx) !== 'allow') throw new ForbiddenException('Tenant chưa bật tích hợp này');
      const c: AdapterContext = ctx ?? { tenantId, settings: {}, secrets: {} };
      switch (adapter.kind) {
        case 'messaging': return this.messaging(tx, tenantId, adapter, c, raw);
        case 'payment': return this.payment(tx, tenantId, adapter, c, raw);
        case 'voice': return this.voice(tx, tenantId, adapter, c, raw);
        case 'sms': return this.sms(tx, tenantId, adapter, c, raw);
        case 'email': return this.email(tx, tenantId, adapter, c, raw);
        case 'commerce': return this.commerce(tx, tenantId, adapter, c, raw);
      }
    });
  }

  private async messaging(tx: Tx, tenantId: string, a: MessagingProvider, ctx: AdapterContext, raw: RawWebhookInput, channelAccountId?: string, managedAppId?: string) {
    if (!a.verifyWebhook(ctx, raw)) throw new ForbiddenException('Sai chữ ký webhook');
    if (a.id === 'zalo-oa') {
      const oaId = zaloConversationRecipient(raw);
      if (!oaId) return { received: 0, fresh: 0, seen: 0 };
      const account = await tx.selectFrom('channel_accounts').select(['id', 'adapter', 'status'])
        .where('channel', '=', 'zalo').where('external_id', '=', oaId).forShare().executeTakeFirst();
      if (!account || account.adapter !== a.id || account.status === 'disconnected') return { received: 0, fresh: 0, seen: 0 };
      channelAccountId = account.id;
    }
    const items = a.parseWebhook(raw, ctx);
    const receipts = a.parseSeen?.(raw, ctx) ?? [];
    let accounts: Map<string, string> | undefined;
    if (isMetaAdapter(a.id)) {
      const ids = [...new Set([...items, ...receipts].flatMap((event) => event.accountExternalId ? [event.accountExternalId] : []))];
      const rows = ids.length ? await tx.selectFrom('channel_accounts').select(['id', 'external_id'])
        .where('channel', '=', a.channel).where('adapter', '=', a.id).where('external_id', 'in', ids)
        .where('managed_app_id', managedAppId ? '=' : 'is', managedAppId ?? null)
        .where('status', '!=', 'disconnected').orderBy('id').forUpdate().execute() : [];
      accounts = new Map(rows.map((account) => [account.external_id, account.id]));
    }
    let received = 0, fresh = 0, seen = 0;
    for (const m of items) {
      if (accounts && !accounts.has(m.accountExternalId ?? '')) continue;
      received++;
      const r = await recordInbound(tx, tenantId, { ...m, channel: a.channel, attachments: m.attachments as MessageAttachment[] | undefined });
      if (!r.duplicate) fresh++;
    }
    for (const e of receipts) {
      const accountId = accounts?.get(e.accountExternalId ?? '') ?? channelAccountId;
      if (accounts && !accountId) continue;
      seen += await markSeen(tx, { channel: a.channel, externalUserId: e.externalUserId, externalMessageIds: e.externalMessageIds, at: e.at, channelAccountId: accountId });
    }
    return { received, fresh, seen };
  }

  /**
   * Thanh toán: cổng có mã đơn (VNPay) ghi thẳng vào đơn; tiền về tài khoản (Tingee, đối soát) đi qua sổ giao dịch ngân hàng
   * để tự khớp đơn hoặc chờ nhân viên khớp tay. Trả body xác nhận theo yêu cầu từng cổng.
   */
  private async payment(tx: Tx, tenantId: string, a: PaymentProvider, ctx: AdapterContext, raw: RawWebhookInput) {
    const hs = a.handshake?.(ctx, raw);
    if (hs) return hs;
    const r = a.verifyWebhook(ctx, raw);
    if (!r) throw new BadRequestException('Webhook thanh toán không hợp lệ');
    const ack = a.ackBody ?? { ok: true };
    if (!r.success && r.amountVnd > 0) return ack;
    const actor = { type: 'integration' as const, id: a.id };
    if (r.orderCode && !r.content && !r.billId) {
      await markOrderPaid(tx, tenantId, { orderCode: r.orderCode, provider: a.id, providerTxnId: r.providerTxnId, amountVnd: r.amountVnd }, actor);
      return ack;
    }
    await receiveBankTransaction(tx, tenantId, { provider: a.id, ...r }, actor);
    return ack;
  }

  /**
   * Tổng đài (M15): ghi lịch sử cuộc gọi, ghép khách theo SĐT và nhân viên theo máy nhánh; phát sự kiện để hiện popup;
   * gọi nhỡ tạo việc gọi lại. Adapter có mã xác thực webhook thì kiểm tra trước.
   */
  private async voice(tx: Tx, tenantId: string, a: VoiceProvider, ctx: AdapterContext, raw: RawWebhookInput) {
    if (a.verifyWebhook && !a.verifyWebhook(ctx, raw)) throw new ForbiddenException('Sai mã xác thực webhook tổng đài');
    const events = a.parseWebhook(raw);
    for (const e of events) await recordCallEvent(tx, tenantId, a.id, e);
    return { received: events.length };
  }

  /**
   * SMS (M16): cập nhật trạng thái tin (đã gửi, đã đến máy, lỗi) theo mã tin của nhà mạng;
   * khách nhắn lại cú pháp từ chối thì rút đồng ý nhận tin SMS chăm sóc, quảng cáo.
   */
  private async sms(tx: Tx, tenantId: string, a: SmsProvider, ctx: AdapterContext, raw: RawWebhookInput) {
    if (a.verifyWebhook && !a.verifyWebhook(ctx, raw)) throw new ForbiddenException('Sai mã xác thực webhook SMS');
    const events = a.parseWebhook(raw);
    let updated = 0;
    for (const e of events) if (await applySmsStatus(tx, a.id, e)) updated++;
    if (events.length) await this.statusEvents(tx, tenantId, Topics.SmsStatus, events);
    let optedOut = 0;
    for (const m of a.parseInbound?.(raw) ?? []) optedOut += await handleInboundSms(tx, tenantId, { from: m.from, text: m.text, provider: a.id });
    return { received: events.length, updated, optedOut };
  }

  /** Email (M17): đã đến hộp thư, mở, click, bị trả lại, hủy đăng ký theo mã email của dịch vụ gửi. */
  private async email(tx: Tx, tenantId: string, a: EmailProvider, ctx: AdapterContext, raw: RawWebhookInput) {
    if (a.verifyWebhook && !a.verifyWebhook(ctx, raw)) throw new ForbiddenException('Sai chữ ký webhook email');
    const events = a.parseWebhook(raw);
    let updated = 0;
    for (const e of events) if (await applyEmailEvent(tx, tenantId, a.id, e)) updated++;
    if (events.length) await this.statusEvents(tx, tenantId, Topics.EmailEvent, events);
    return { received: events.length, updated };
  }

  /**
   * Sàn TMĐT (M12b): webhook đơn mới/đổi trạng thái. Sàn thật chỉ gửi mã đơn: xếp việc cho worker lấy chi tiết.
   * Bản giả lập gửi kèm cả đơn: nhận luôn. Gửi lại cùng webhook không tạo đơn trùng (khoá shop + mã đơn sàn).
   */
  private async commerce(tx: Tx, tenantId: string, a: CommerceProvider, ctx: AdapterContext, raw: RawWebhookInput) {
    if (!a.verifyWebhook(ctx, raw)) throw new ForbiddenException('Sai chữ ký webhook sàn');
    let received = 0, created = 0, duplicates = 0, queued = 0;
    for (const w of a.parseWebhook(raw)) {
      const shop = await shopByExternal(tx, a.platform, w.shopExternalId);
      if (!shop) continue;
      if (w.orders?.length) {
        for (const o of w.orders) {
          const r = await receiveMarketplaceOrder(tx, tenantId, shop.id, o, { type: 'integration', id: a.id });
          received++;
          if (r.duplicate) duplicates++; else if (r.orderId) created++;
        }
      } else if (w.orderIds.length) {
        await enqueue(tx, Topics.MarketplaceOrderChanged, createEvent({ type: Topics.MarketplaceOrderChanged, tenantId, data: { shopId: shop.id, orderIds: w.orderIds.slice(0, 100) } }));
        queued += w.orderIds.length;
      }
    }
    return { received, created, duplicates, queued };
  }

  private async statusEvents(tx: Tx, tenantId: string, topic: string, events: object[]) {
    for (const e of events) await enqueue(tx, topic, createEvent({ type: topic, tenantId, data: e }));
    return { received: events.length };
  }
}

/** Kết quả cho nhật ký: trùng khi có tin/sự kiện mà không có gì mới */
function resultOf(r: unknown): WebhookResult {
  const o = (r ?? {}) as Record<string, unknown>;
  if (o.duplicate === true) return 'duplicate';
  if (typeof o.duplicates === 'number' && o.duplicates > 0 && !o.created && !o.queued) return 'duplicate';
  if (typeof o.received === 'number' && o.received > 0 && o.fresh === 0 && !o.seen) return 'duplicate';
  return 'processed';
}
const eventOf = (kind: string, r: unknown) => {
  const o = (r ?? {}) as Record<string, unknown>;
  if (kind === 'messaging') return o.received ? 'message' : o.seen ? 'seen' : 'other';
  return kind;
};
/** Mã tham chiếu: chỉ các con số (số tin, số sự kiện), không có nội dung hay SĐT */
const refOf = (r: unknown) => {
  const nums = Object.entries((r ?? {}) as Record<string, unknown>).filter(([, v]) => typeof v === 'number' || typeof v === 'boolean');
  return nums.length ? nums.map(([k, v]) => `${k}=${v}`).join(' ') : undefined;
};

async function contextFor(tx: Tx, tenantId: string, kind: string, adapter: string): Promise<AdapterContext | null> {
  const c = await tx.selectFrom('integration_configs').selectAll().where('kind', '=', kind).where('adapter', '=', adapter).where('enabled', '=', true).executeTakeFirst();
  return c ? integrationContext(tenantId, c) : null;
}

const lower = (h: Request['headers']): Record<string, string> =>
  Object.fromEntries(Object.entries(h).map(([k, v]) => [k.toLowerCase(), Array.isArray(v) ? v.join(',') : String(v ?? '')]));

// Gói kiểm tra đăng ký của Zalo không mang sự kiện OA. Xác nhận trước khi tra
// cấu hình vì Zalo chỉ cấp OA Secret Key sau khi webhook được đăng ký.
function isZaloRegistrationProbe(raw: RawWebhookInput): boolean {
  if (raw.headers['x-zevent-signature'] !== undefined) return false;
  const body = raw.body;
  return body === undefined || (
    body !== null && typeof body === 'object' && !Array.isArray(body) && !('event_name' in body)
  );
}

function metaEventIds(adapter: MessagingProvider, ctx: AdapterContext, raw: RawWebhookInput) {
  const events = [...adapter.parseWebhook(raw, ctx), ...(adapter.parseSeen?.(raw, ctx) ?? [])];
  return [...new Set(events.flatMap((event) => event.accountExternalId ? [event.accountExternalId] : []))];
}
