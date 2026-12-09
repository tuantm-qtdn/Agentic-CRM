import { BadRequestException, Body, Controller, Get, Header, HttpCode, Inject, Param, Patch, Post, Query, Redirect, StreamableFile } from '@nestjs/common';
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import type { Principal } from '@crm/auth';
import { can } from '@crm/auth';
import { withTenant, type Db, type Tx } from '@crm/db';
import {
  addIdentity, CHAT_CHANNELS, createWebchat, disconnectChannelAccount, getAttachment, invalid, listChannelAccounts, messagePreview, normalizeVnPhone,
  notFound, readAttachment, recordInbound, saveConnectedAccount, updateChannelAccount, verifyFileLinkToken, webchatByKey, type ChatChannel,
} from '@crm/domain';
import { ZALO_PLATFORM_ADAPTER, isMetaAdapter, metaPlatformContext, openSecrets, sealSecrets, secretKeyConfigured, zaloPlatformContext, whatsappSignupConfig, type WhatsAppMessaging, type IntegrationRegistry, type MessagingProvider } from '@crm/integrations';
import { channelSecretAad, integrationContext } from '@crm/workers';
import { actorOf, ApiDoc, Auth, CONFIG, DB, Public, RequirePermission, type AppConfig } from '@crm/nest-common';
import { z } from 'zod';
import { TenantController } from './base.js';
import { API_PREFIX } from './openapi.js';
import { INTEGRATIONS } from '../tokens.js';
import { fileStores } from '../files.js';
import { fileLinkSecret } from '../file-links.js';
import { WEBCHAT_WIDGET_JS } from '../webchat-widget.js';
import { Ok } from './schemas.js';

const UUID = /^[0-9a-f-]{36}$/i;
const STATE_AAD = 'channel-oauth-state';
const STATE_TTL_MS = 15 * 60_000;
const stores = fileStores();

const apiBase = (cfg: AppConfig) => `${cfg.PUBLIC_BASE_URL.replace(/\/$/, '')}/${API_PREFIX}`;
const redirectUri = (cfg: AppConfig, adapter: string) => `${apiBase(cfg)}/channels/oauth/${adapter}/callback`;
const webIntegrations = (cfg: AppConfig, q: Record<string, string>) => `${cfg.WEB_BASE_URL.replace(/\/$/, '')}/integrations?${new URLSearchParams(q)}`;

const DirectConnectQuery = z.object({ branchId: z.string().uuid().optional() });
const ConnectQuery = DirectConnectQuery.extend({ app: z.enum(['platform', 'private']).optional() });
const WhatsAppSignup = z.object({
  code: z.string().min(1).max(4096),
  phoneId: z.string().regex(/^\d{1,30}$/),
  wabaId: z.string().regex(/^\d{1,30}$/),
});
const ChannelRow = z.object({
  id: z.string(), channel: z.string(), adapter: z.string(), external_id: z.string(), name: z.string(), branch_id: z.string().nullable(), branch_name: z.string().nullable(),
  status: z.string(), settings: z.record(z.string(), z.unknown()), token_expires_at: z.unknown(), last_error: z.string().nullable(), avatar_url: z.string().nullable(),
});

/** M4: tài khoản kênh chat của cửa hàng (Zalo OA, Fanpage, Instagram, WhatsApp, Telegram, webchat). Chủ cửa hàng tự kết nối bằng ủy quyền, không nhập token tay. */
@Controller('channels')
export class ChannelsController extends TenantController {
  constructor(@Inject(DB) db: Db, @Inject(CONFIG) private readonly cfg: AppConfig, @Inject(INTEGRATIONS) private readonly reg: IntegrationRegistry) { super(db); }

  @Get() @RequirePermission('conversation:read')
  @ApiDoc({ summary: 'Tài khoản kênh chat (không trả token)', response: z.array(ChannelRow) })
  list(@Auth() p: Principal) {
    return this.tx(p, async (tx) => (await listChannelAccounts(tx)).map((a) => ({ ...a, embed: a.channel === 'webchat' ? this.embed(p.tenantId, a.external_id) : undefined })));
  }

  /** Mã nhúng webchat: dán trước thẻ đóng body của web cửa hàng. */
  private embed(tenantId: string, key: string) {
    return `<script src="${apiBase(this.cfg)}/webchat/widget.js" data-tenant="${tenantId}" data-key="${key}" async></script>`;
  }

  @Post('webchat') @RequirePermission('integration:configure')
  @ApiDoc({ summary: 'Tạo webchat nhúng trên web cửa hàng; trả mã nhúng' })
  webchat(@Auth() p: Principal, @Body() body: unknown) {
    return this.tx(p, async (tx) => {
      const r = await createWebchat(tx, p.tenantId, body, actorOf(p));
      return { ...r, embed: this.embed(p.tenantId, r.external_id) };
    });
  }

  @Patch(':id') @RequirePermission('integration:configure')
  @ApiDoc({ summary: 'Đổi tên, gán chi nhánh, sửa cấu hình kênh (cửa sổ gửi, lời chào, AI, giao diện webchat)' })
  update(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    return this.tx(p, (tx) => updateChannelAccount(tx, p.tenantId, id, body, actorOf(p)));
  }

  @Post(':id/disconnect') @RequirePermission('integration:configure')
  @ApiDoc({ summary: 'Ngắt kết nối kênh (xóa token, giữ lịch sử hội thoại)', response: Ok })
  disconnect(@Auth() p: Principal, @Param('id') id: string) {
    return this.tx(p, async (tx) => {
      const result = await disconnectChannelAccount(tx, p.tenantId, id, actorOf(p));
      const account = await tx.selectFrom('channel_accounts').select(['adapter', 'external_id', 'managed_app_id']).where('id', '=', id).executeTakeFirst();
      if (account?.managed_app_id) {
        await tx.deleteFrom('meta_platform_routes').where('adapter', '=', account.adapter)
          .where('external_id', '=', account.external_id).where('app_id', '=', account.managed_app_id).execute();
      }
      return result;
    });
  }

  /**
   * Bắt đầu kết nối OA/Fanpage: trả URL trang ủy quyền của Zalo/Facebook. State được mã hóa (chống giả mạo, hết hạn 15 phút)
   * và mang mã PKCE, nên callback không cần phiên đăng nhập.
   */
  @Get('connect/:adapter') @RequirePermission('integration:configure')
  @ApiDoc({ summary: 'URL ủy quyền để kết nối Zalo OA hoặc Fanpage', query: ConnectQuery, response: z.object({ url: z.string(), redirectUri: z.string() }) })
  connect(@Auth() p: Principal, @Param('adapter') adapterId: string, @Query() query: Record<string, string>) {
    const q = ConnectQuery.parse(query);
    const adapter = this.oauthAdapter(adapterId);
    if (!secretKeyConfigured()) throw new BadRequestException('Máy chủ chưa bật lưu secret (thiếu INTEGRATION_SECRET_KEY)');
    return this.tx(p, async (tx) => {
      const managed = (adapterId === 'facebook' || adapterId === 'instagram') &&
        (q.app === 'platform' || (q.app !== 'private' && !!metaPlatformContext(p.tenantId)));
      const ctx = await channelOAuthContext(tx, p.tenantId, adapterId, managed);
      const verifier = randomBytes(32).toString('base64url');
      const state = sealSecrets({
        tenantId: p.tenantId, userId: p.userId, adapter: adapterId, managed: managed ? 'meta' : '', appId: String(ctx.settings.appId ?? ''), branchId: q.branchId ?? '', verifier, exp: String(Date.now() + STATE_TTL_MS), nonce: randomUUID(),
      }, STATE_AAD);
      const codeChallenge = createHash('sha256').update(verifier).digest('base64url');
      const uri = redirectUri(this.cfg, adapterId);
      return { url: adapter.oauth!.authorizeUrl(ctx, { redirectUri: uri, state, codeChallenge }), redirectUri: uri };
    });
  }

  /**
   * Kết nối kênh bằng thông tin đã nhập ở trang Tích hợp (WhatsApp: token System User; Telegram: mã bot):
   * CRM kiểm tra token, tự đăng ký webhook nếu kênh cho phép, rồi thêm tài khoản kênh.
   */
  @Post('connect/:adapter/direct') @RequirePermission('integration:configure') @HttpCode(200)
  @ApiDoc({ summary: 'Kết nối WhatsApp hoặc Telegram bằng thông tin đã nhập ở Tích hợp', query: DirectConnectQuery })
  async connectDirect(@Auth() p: Principal, @Param('adapter') adapterId: string, @Query() query: Record<string, string>) {
    const q = DirectConnectQuery.parse(query);
    let a: MessagingProvider;
    try { a = this.reg.get<MessagingProvider>('messaging', adapterId); } catch { throw notFound('kênh'); }
    if (!a.connect || !(CHAT_CHANNELS as readonly string[]).includes(a.channel)) throw invalid(`${a.displayName} kết nối bằng nút ủy quyền, không kết nối trực tiếp`);
    if (!secretKeyConfigured()) throw new BadRequestException('Máy chủ chưa bật lưu secret (thiếu INTEGRATION_SECRET_KEY)');
    const cfg = await this.tx(p, (tx) => tx.selectFrom('integration_configs').selectAll().where('kind', '=', 'messaging').where('adapter', '=', adapterId).where('enabled', '=', true).executeTakeFirst());
    if (!cfg) throw invalid(`Nhập thông tin ${a.displayName} ở mục Tích hợp trước khi kết nối`);
    const ctx = integrationContext(p.tenantId, cfg);
    // Gọi dịch vụ ngoài bên ngoài transaction
    let accounts;
    try {
      accounts = await a.connect(ctx, { webhookUrl: `${this.cfg.PUBLIC_BASE_URL.replace(/\/$/, '')}/webhooks/messaging/${isMetaAdapter(adapterId) ? 'meta' : adapterId}/${p.tenantId}` });
    } catch (e) {
      throw invalid(`Không kết nối được ${a.displayName}: ${e instanceof Error ? e.message : 'lỗi không rõ'}`);
    }
    return this.tx(p, async (tx) => {
      const out = [];
      for (const acc of accounts) {
        const saved = await saveConnectedAccount(tx, p.tenantId, {
          channel: a.channel as ChatChannel, adapter: adapterId, externalId: acc.externalId, name: acc.name, avatarUrl: acc.avatarUrl ?? null,
          tokenExpiresAt: acc.expiresAt ?? null, branchId: q.branchId,
          initialSettings: isMetaAdapter(adapterId) ? { aiEnabled: false } : undefined, seal: (id) => sealSecrets(acc.secrets, channelSecretAad(p.tenantId, id)),
        }, actorOf(p));
        if (isMetaAdapter(adapterId)) {
          await tx.deleteFrom('meta_platform_routes').where('adapter', '=', adapterId).where('external_id', '=', acc.externalId).execute();
        }
        out.push(saved);
      }
      return { accounts: out };
    });
  }

  @Post('connect/whatsapp/complete') @RequirePermission('integration:configure') @HttpCode(200)
  @ApiDoc({ summary: 'Hoàn tất cấp quyền WhatsApp Business', body: WhatsAppSignup, status: 200 })
  completeWhatsApp(@Auth() p: Principal, @Body() body: unknown) {
    const input = WhatsAppSignup.parse(body);
    const ctx = metaPlatformContext(p.tenantId);
    const config = whatsappSignupConfig(p.tenantId);
    if (!ctx || !config || !secretKeyConfigured()) throw invalid('Kết nối WhatsApp đang chờ kích hoạt trên CRM');
    const adapter = this.reg.get<WhatsAppMessaging>('messaging', 'whatsapp');
    // Keep registration retryable if Meta completes registration before the local commit.
    const hash = createHmac('sha256', ctx.secrets.appSecret!).update(`whatsapp-registration:${input.phoneId}`).digest();
    const pin = String(hash.readUInt32BE(0) % 1_000_000).padStart(6, '0');
    return this.tx(p, async (tx) => {
      await tx.selectFrom('channel_accounts').select('id').where('channel', '=', 'whatsapp').where('external_id', '=', input.phoneId).forUpdate().executeTakeFirst();
      await claimMetaRoute(tx, p.tenantId, 'whatsapp', input.phoneId, config.appId);
      const account = await adapter.completeSignup(ctx, { ...input, pin });
      await tx.deleteFrom('meta_platform_routes').where('adapter', '=', 'whatsapp').where('external_id', '=', input.phoneId)
        .where('app_id', '!=', config.appId).execute();
      return saveConnectedAccount(tx, p.tenantId, {
        channel: 'whatsapp', adapter: 'whatsapp', externalId: input.phoneId, name: account.name, managedAppId: config.appId,
        tokenExpiresAt: account.expiresAt, initialSettings: { aiEnabled: false },
        seal: (id) => sealSecrets(account.secrets, channelSecretAad(p.tenantId, id)),
      }, actorOf(p));
    });
  }

  private oauthAdapter(adapterId: string) {
    let a: MessagingProvider;
    try { a = this.reg.get<MessagingProvider>('messaging', adapterId); } catch { throw notFound('kênh'); }
    if (!a.oauth || !(CHAT_CHANNELS as readonly string[]).includes(a.channel)) throw invalid(`${a.displayName} không kết nối bằng ủy quyền`);
    return a;
  }
}

/** Callback ủy quyền từ Zalo/Facebook (trình duyệt của chủ cửa hàng chuyển về đây, không mang token đăng nhập CRM). */
@Controller('channels/oauth')
export class ChannelOAuthController {
  constructor(@Inject(DB) private readonly db: Db, @Inject(CONFIG) private readonly cfg: AppConfig, @Inject(INTEGRATIONS) private readonly reg: IntegrationRegistry) {}

  @Public() @Get(':adapter/callback') @Redirect()
  async callback(@Param('adapter') adapterId: string, @Query() query: Record<string, string>) {
    const fail = (msg: string) => ({ url: webIntegrations(this.cfg, { channel: 'error', message: msg.slice(0, 200) }) });
    let st: Record<string, string>;
    try { st = openSecrets(String(query.state ?? ''), STATE_AAD); } catch { return fail('Phiên kết nối không hợp lệ, thử lại'); }
    if (st.adapter !== adapterId || !UUID.test(st.tenantId ?? '') || !Number.isFinite(Number(st.exp)) || Number(st.exp) < Date.now()) return fail('Phiên kết nối đã hết hạn, thử lại');
    if (query.error || !query.code) return fail(query.error_description || query.error_reason || 'Chưa cấp quyền cho CRM');
    let adapter: MessagingProvider;
    try { adapter = this.reg.get<MessagingProvider>('messaging', adapterId); } catch { return fail('Kênh không tồn tại'); }
    if (!adapter.oauth) return fail('Kênh không kết nối bằng ủy quyền');
    try {
      const names = await withTenant(this.db, st.tenantId!, async (tx) => {
        if (adapter.channel === 'zalo' || isMetaAdapter(adapterId)) {
          const user = await tx.selectFrom('users as u')
            .leftJoin('roles as r', (join) => join.onRef('u.tenant_id', '=', 'r.tenant_id').onRef('u.role', '=', 'r.key'))
            .select(['u.role', 'u.active', 'u.status', 'r.permissions'])
            .where('u.id', '=', st.userId ?? '').executeTakeFirst();
          if (!user?.active || user.status !== 'active' ||
              !(user.permissions?.includes('integration:configure') ?? can(user.role, 'integration:configure'))) {
            throw invalid('Tài khoản không còn quyền kết nối kênh');
          }
        }
        const managed = st.managed === 'meta';
        const ctx = await channelOAuthContext(tx, st.tenantId!, adapterId, managed);
        if (st.appId !== undefined && st.appId !== String(ctx.settings.appId ?? '')) throw invalid('Ứng dụng đã thay đổi, vui lòng kết nối lại');
        const accounts = await adapter.oauth!.exchange(ctx, { code: query.code!, redirectUri: redirectUri(this.cfg, adapterId), codeVerifier: st.verifier!, query });
        const actor = { type: 'user' as const, id: st.userId! };
        const out: string[] = [];
        for (const a of accounts) {
          await saveConnectedAccount(tx, st.tenantId!, {
            channel: adapter.channel as ChatChannel, adapter: adapterId, externalId: a.externalId, name: a.name, avatarUrl: a.avatarUrl ?? null,
            tokenExpiresAt: a.expiresAt ?? null, branchId: st.branchId || undefined,
            managedAppId: managed ? String(ctx.settings.appId) : undefined,
            initialSettings: adapterId === ZALO_PLATFORM_ADAPTER || isMetaAdapter(adapterId) ? { aiEnabled: false } : undefined,
            seal: (id) => sealSecrets(adapterId === ZALO_PLATFORM_ADAPTER
              ? { ...a.secrets, platformAppId: String(ctx.settings.appId) } : a.secrets, channelSecretAad(st.tenantId!, id)),
          }, actor);
          if (adapterId === ZALO_PLATFORM_ADAPTER) {
            await claimZaloRoute(tx, st.tenantId!, a.externalId, String(ctx.settings.appId));
          } else if (adapter.channel === 'zalo') {
            await tx.deleteFrom('zalo_platform_routes').where('oa_id', '=', a.externalId).execute();
          }
          if (isMetaAdapter(adapterId)) {
            const oldRoutes = tx.deleteFrom('meta_platform_routes').where('adapter', '=', adapterId).where('external_id', '=', a.externalId);
            if (managed) {
              const appId = String(ctx.settings.appId);
              await oldRoutes.where('app_id', '!=', appId).execute();
              await claimMetaRoute(tx, st.tenantId!, adapterId, a.externalId, appId);
            } else {
              await oldRoutes.execute();
            }
          }
          out.push(a.name);
        }
        return out;
      });
      if (!names.length) return fail('Không có trang/OA nào được cấp quyền');
      return { url: webIntegrations(this.cfg, { channel: 'connected', names: names.join(', ').slice(0, 300) }) };
    } catch (e) {
      return fail(e instanceof Error ? e.message : 'Kết nối thất bại');
    }
  }
}

async function channelOAuthContext(tx: Tx, tenantId: string, adapterId: string, managed = false) {
  if (managed) {
    const ctx = metaPlatformContext(tenantId);
    if (!ctx) throw invalid('Ứng dụng Meta của CRM chưa sẵn sàng');
    return ctx;
  }
  if (adapterId === ZALO_PLATFORM_ADAPTER) {
    const ctx = zaloPlatformContext(tenantId);
    if (!ctx) throw invalid('Ứng dụng Zalo VNPT chưa sẵn sàng. Có thể kết nối bằng App riêng đã cấu hình.');
    return ctx;
  }
  const row = await tx.selectFrom('integration_configs').selectAll().where('kind', '=', 'messaging')
    .where('adapter', '=', adapterId).where('enabled', '=', true).executeTakeFirst();
  if (!row) throw invalid('Chưa cấu hình ứng dụng trong trang Tích hợp');
  return integrationContext(tenantId, row);
}

async function claimZaloRoute(tx: Tx, tenantId: string, oaId: string, appId: string) {
  if (!/^\d{1,30}$/.test(oaId)) throw invalid('Zalo trả về mã OA không hợp lệ');
  const inserted = await tx.insertInto('zalo_platform_routes').values({ owner_tenant_id: tenantId, oa_id: oaId, app_id: appId })
    .onConflict((oc) => oc.column('oa_id').doNothing()).returning('oa_id').executeTakeFirst();
  if (inserted) return;
  // RLS chỉ cho phép cập nhật liên kết thuộc tenant hiện tại.
  const existing = await tx.updateTable('zalo_platform_routes').set({ app_id: appId })
    .where('oa_id', '=', oaId).where('owner_tenant_id', '=', tenantId).returning('oa_id').executeTakeFirst();
  if (!existing) throw invalid('OA đã liên kết với một cửa hàng khác trên Agentic CRM');
}

// ===================== Webchat công khai =====================

const VisitorId = z.string().regex(/^[A-Za-z0-9_-]{16,64}$/, 'Mã khách không hợp lệ');
const WebchatSend = z.object({
  visitorId: VisitorId,
  text: z.string().trim().min(1, 'Nhập nội dung').max(2000),
  name: z.string().trim().max(120).optional(),
  phone: z.string().trim().max(20).optional(),
});
const WebchatPoll = z.object({ visitorId: VisitorId, after: z.string().datetime().optional() });

/** Giới hạn đơn giản theo khách: tối đa 20 tin/phút (chống spam vào hộp thư). */
const rate = new Map<string, number[]>();
function allow(key: string, max = 20, windowMs = 60_000) {
  const now = Date.now();
  const hits = (rate.get(key) ?? []).filter((t) => now - t < windowMs);
  if (hits.length >= max) return false;
  hits.push(now);
  rate.set(key, hits);
  if (rate.size > 50_000) rate.clear();
  return true;
}

/** API cho widget webchat trên web cửa hàng (không đăng nhập; mở CORS không kèm cookie). */
@Controller('webchat')
export class WebchatController {
  constructor(@Inject(DB) private readonly db: Db) {}

  @Public() @Get('widget.js') @Header('Content-Type', 'application/javascript; charset=utf-8') @Header('Cache-Control', 'public, max-age=300')
  widget() { return WEBCHAT_WIDGET_JS; }

  private guard(tenantId: string) { if (!UUID.test(tenantId)) throw notFound('webchat'); }

  @Public() @Get(':tenantId/:key/config')
  async config(@Param('tenantId') tenantId: string, @Param('key') key: string) {
    this.guard(tenantId);
    return withTenant(this.db, tenantId, async (tx) => {
      const a = await webchatByKey(tx, key);
      const store = await tx.selectFrom('tenants').select('name').executeTakeFirst();
      return {
        title: a.settings.widgetTitle || store?.name || a.name, color: a.settings.widgetColor ?? '#1677ff',
        greeting: a.settings.greeting ?? 'Xin chào! Cửa hàng có thể giúp gì cho anh/chị?', askPhone: a.settings.askPhone,
      };
    });
  }

  @Public() @Post(':tenantId/:key/messages') @HttpCode(200)
  async send(@Param('tenantId') tenantId: string, @Param('key') key: string, @Body() body: unknown) {
    this.guard(tenantId);
    const b = WebchatSend.parse(body);
    if (!allow(`${tenantId}:${b.visitorId}`)) throw invalid('Gửi quá nhanh, vui lòng chờ một chút');
    return withTenant(this.db, tenantId, async (tx) => {
      const a = await webchatByKey(tx, key);
      const r = await recordInbound(tx, tenantId, {
        channel: 'webchat', externalUserId: b.visitorId, externalMessageId: `wc-${randomUUID()}`, text: b.text, displayName: b.name || undefined, accountExternalId: a.external_id,
      });
      const phone = b.phone ? normalizeVnPhone(b.phone) : null;
      if (phone) {
        await tx.updateTable('contacts').set({ phone }).where('id', '=', r.contactId).where('phone', 'is', null).execute();
        await addIdentity(tx, tenantId, r.contactId, 'phone', phone);
      }
      if (b.name) await tx.updateTable('contacts').set({ full_name: b.name }).where('id', '=', r.contactId).where('full_name', 'like', 'Khách%').execute();
      return { id: r.messageId };
    });
  }

  /** Widget hỏi tin mới (vài giây một lần). Tin cửa hàng gửi mà khách đã tải về thì đánh dấu đã xem. */
  @Public() @Get(':tenantId/:key/messages')
  async poll(@Param('tenantId') tenantId: string, @Param('key') key: string, @Query() query: Record<string, string>) {
    this.guard(tenantId);
    const q = WebchatPoll.parse(query);
    return withTenant(this.db, tenantId, async (tx) => {
      const a = await webchatByKey(tx, key);
      const ident = await tx.selectFrom('contact_identities').select('contact_id').where('kind', '=', 'webchat').where('value', '=', q.visitorId).executeTakeFirst();
      if (!ident) return { items: [] };
      let qb = tx.selectFrom('messages').innerJoin('conversations', 'conversations.id', 'messages.conversation_id')
        .select(['messages.id', 'messages.direction', 'messages.text', 'messages.kind', 'messages.attachments', 'messages.created_at', 'messages.status'])
        .where('conversations.contact_id', '=', ident.contact_id).where('conversations.channel_account_id', '=', a.id)
        .where((eb) => eb.or([eb('messages.direction', '=', 'in'), eb('messages.status', 'in', ['sent', 'seen'])]));
      if (q.after) qb = qb.where('messages.created_at', '>', new Date(q.after));
      const rows = (await qb.orderBy('messages.created_at', 'desc').limit(100).execute()).reverse();
      const unseen = rows.filter((m) => m.direction === 'out' && m.status === 'sent').map((m) => m.id);
      if (unseen.length) await tx.updateTable('messages').set({ status: 'seen', seen_at: new Date() }).where('id', 'in', unseen).execute();
      return {
        items: rows.map((m) => ({
          id: m.id, from: m.direction === 'in' ? 'visitor' : 'store', text: m.text || messagePreview({ text: m.text, kind: m.kind }), kind: m.kind,
          attachments: (Array.isArray(m.attachments) ? m.attachments : []) as unknown[], at: m.created_at,
        })),
      };
    });
  }
}

// ===================== Link tệp công khai =====================

/** Zalo/Facebook tải ảnh, tệp nhân viên gửi cho khách qua link có chữ ký và hạn dùng (không lộ tệp khác). */
@Controller('public/files')
export class PublicFilesController {
  constructor(@Inject(DB) private readonly db: Db, @Inject(CONFIG) private readonly cfg: AppConfig) {}

  @Public() @Get(':token/:name') @Header('X-Content-Type-Options', 'nosniff') @Header('Cache-Control', 'private, max-age=3600')
  async file(@Param('token') token: string) {
    const secret = fileLinkSecret(this.cfg);
    if (!secret) throw notFound('tệp');
    const t = verifyFileLinkToken(secret, token);
    const { meta, data } = await withTenant(this.db, t.tenantId, async (tx) => {
      const m = await getAttachment(tx, t.attachmentId);
      return readAttachment(tx, t.attachmentId, stores.forRead(m.storage));
    });
    const inline = /^(image\/(png|jpeg|webp|gif)|application\/pdf)$/.test(meta.content_type);
    return new StreamableFile(data, { type: meta.content_type, length: data.length, disposition: `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(meta.file_name)}` });
  }
}

async function claimMetaRoute(tx: Tx, tenantId: string, adapter: string, externalId: string, appId: string) {
  await tx.insertInto('meta_platform_routes').values({ adapter, external_id: externalId, app_id: appId, owner_tenant_id: tenantId })
    .onConflict((oc) => oc.columns(['adapter', 'external_id', 'app_id']).doNothing()).execute();
  const route = await tx.selectFrom('meta_platform_routes').select('owner_tenant_id').where('adapter', '=', adapter)
    .where('external_id', '=', externalId).where('app_id', '=', appId).executeTakeFirst();
  if (route?.owner_tenant_id !== tenantId) throw invalid('Tài khoản Meta đã được kết nối với một cửa hàng CRM khác');
}
