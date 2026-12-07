import { Body, Controller, Get, Inject, Post, Put, Query } from '@nestjs/common';
import type { Principal } from '@crm/auth';
import { audit, connectionStatuses, json, ListQuery, listWebhookLogs, saveConnectionCheck, WebhookLogFilter } from '@crm/domain';
import { ZALO_PLATFORM_ADAPTER, metaPlatformContext, zaloPlatformContext, sealSecrets, secretHint, secretKeyConfigured, whatsappSignupConfig, type IntegrationRegistry } from '@crm/integrations';
import { integrationContext, secretAad } from '@crm/workers';
import { BadRequestException } from '@nestjs/common';
import { actorOf, ApiDoc, Auth, DB, RequirePermission } from '@crm/nest-common';
import { newId, type Db } from '@crm/db';
import { z } from 'zod';
import { TenantController } from './base.js';
import { INTEGRATIONS } from '../tokens.js';

const Upsert = z.object({
  kind: z.enum(['messaging', 'voice', 'sms', 'email', 'payment', 'invoice', 'commerce']),
  adapter: z.string().min(1),
  enabled: z.boolean().default(true),
  settings: z.record(z.string(), z.unknown()).default({}),
  /** Tên biến môi trường/đường dẫn Vault chứa secret (cách cũ, dùng khi tự vận hành). */
  secretRef: z.string().regex(/^[A-Z0-9_/:-]+$/i).optional(),
  /**
   * Secret chủ cửa hàng tự nhập (Client ID, Secret Token...): mã hóa trước khi lưu, không bao giờ trả lại qua API.
   * Bỏ trống thì giữ secret đã lưu; gửi chuỗi rỗng cho một khóa để xóa khóa đó.
   */
  secrets: z.record(z.string().max(60), z.string().max(4000)).optional(),
});

const CheckInput = z.object({ kind: Upsert.shape.kind, adapter: z.string().min(1).max(60) });

/** Integration Hub: tổng đài, SMS, email marketing, Zalo/Messenger, thanh toán đều chìa sẵn qua đây. */
@Controller('integrations')
export class IntegrationsController extends TenantController {
  constructor(@Inject(DB) db: Db, @Inject(INTEGRATIONS) private readonly reg: IntegrationRegistry) { super(db); }

  @Get('adapters') @RequirePermission('integration:configure')
  adapters() {
    return this.reg.list().filter((a) => a.id !== ZALO_PLATFORM_ADAPTER).map((a) => ({ kind: a.kind, id: a.id, name: a.displayName, fields: a.configFields ?? [] }));
  }

  @Get() @RequirePermission('integration:configure')
  list(@Auth() p: Principal) {
    return this.tx(p, async (tx) => ({
      secretStorage: secretKeyConfigured(),
      whatsappSignup: secretKeyConfigured() ? whatsappSignupConfig(p.tenantId) : null,
      metaPlatformReady: secretKeyConfigured() && !!metaPlatformContext(p.tenantId),
      zaloPlatformReady: secretKeyConfigured() && !!zaloPlatformContext(p.tenantId),
      items: await tx.selectFrom('integration_configs').select(['id', 'kind', 'adapter', 'enabled', 'settings', 'secret_ref', 'secret_hint', 'updated_at']).execute(),
    }));
  }

  /** M12c: trạng thái từng kết nối (Đang chạy, Giả lập, Lỗi gần đây, Token sắp hết hạn) */
  @Get('status') @RequirePermission('integration:configure')
  @ApiDoc({ summary: 'Trạng thái kết nối và số webhook 24 giờ qua' })
  status(@Auth() p: Principal) {
    return this.tx(p, (tx) => connectionStatuses(tx));
  }

  /** M12c: nhật ký webhook dùng chung (30 ngày, không có nội dung tin hay SĐT) */
  @Get('webhook-logs') @RequirePermission('integration:configure')
  @ApiDoc({ summary: 'Nhật ký webhook', query: WebhookLogFilter })
  logs(@Auth() p: Principal, @Query() query: Record<string, string>) {
    return this.tx(p, (tx) => listWebhookLogs(tx, ListQuery.parse(query), WebhookLogFilter.parse(query)));
  }

  /** M12c: nút "Kiểm tra": gọi một thao tác an toàn của adapter (lấy thông tin tài khoản...) và báo kết quả bằng lời dễ hiểu */
  @Post('check') @RequirePermission('integration:configure')
  @ApiDoc({ summary: 'Kiểm tra kết nối', body: CheckInput })
  async check(@Auth() p: Principal, @Body() body: unknown) {
    const b = CheckInput.parse(body);
    let adapter;
    try { adapter = this.reg.get(b.kind, b.adapter); } catch { throw new BadRequestException('Kết nối không tồn tại'); }
    const row = await this.tx(p, (tx) => tx.selectFrom('integration_configs').selectAll().where('kind', '=', b.kind).where('adapter', '=', b.adapter).executeTakeFirst());
    if (!row && !b.adapter.startsWith('mock')) return { ok: false, detail: 'Chưa nhập thông tin kết nối: bấm Cấu hình trước' };
    if (!adapter.check) return { ok: null, detail: b.adapter.startsWith('mock') ? 'Giả lập: luôn sẵn sàng' : 'Kết nối này chưa có thao tác kiểm tra tự động; xem nhật ký webhook để biết có nhận được sự kiện không' };
    const ctx = row ? integrationContext(p.tenantId, row) : { tenantId: p.tenantId, settings: {}, secrets: {} };
    let r: { ok: boolean; detail: string };
    try {
      const detail = await Promise.race([adapter.check(ctx), new Promise<never>((_, rej) => setTimeout(() => rej(new Error('Nhà cung cấp không phản hồi sau 15 giây')), 15_000))]);
      r = { ok: true, detail };
    } catch (e) { r = { ok: false, detail: e instanceof Error ? e.message : String(e) }; }
    return this.tx(p, async (tx) => (row ? saveConnectionCheck(tx, b.kind, b.adapter, r) : { ...r, at: new Date().toISOString() }));
  }

  @Put() @RequirePermission('integration:configure')
  upsert(@Auth() p: Principal, @Body() body: unknown) {
    const b = Upsert.parse(body);
    if (b.adapter === ZALO_PLATFORM_ADAPTER) throw new BadRequestException('Ứng dụng Zalo VNPT được cấu hình ở máy chủ');
    const adapter = this.reg.get(b.kind, b.adapter); // ném lỗi nếu adapter không tồn tại
    const secretKeys = new Set((adapter.configFields ?? []).filter((f) => f.secret).map((f) => f.key));
    // Secret không được lọt vào settings (settings trả về giao diện, không mã hóa)
    for (const k of Object.keys(b.settings)) if (secretKeys.has(k)) throw new BadRequestException(`"${k}" là secret, gửi trong secrets`);
    return this.tx(p, async (tx) => {
      const existing = await tx.selectFrom('integration_configs').select(['id', 'secret_enc', 'secret_ref']).where('kind', '=', b.kind).where('adapter', '=', b.adapter).executeTakeFirst();
      const sealed: { secret_enc?: string | null; secret_hint?: string | null } = {};
      if (b.secrets && Object.keys(b.secrets).length) {
        for (const k of Object.keys(b.secrets)) if (!secretKeys.has(k)) throw new BadRequestException(`Adapter ${b.adapter} không có secret "${k}"`);
        if (!secretKeyConfigured()) throw new BadRequestException('Máy chủ chưa bật lưu secret (thiếu INTEGRATION_SECRET_KEY)');
        const aad = secretAad(p.tenantId, b.kind, b.adapter);
        const cur = existing?.secret_enc ? integrationContext(p.tenantId, { kind: b.kind, adapter: b.adapter, settings: {}, secret_ref: null, secret_enc: existing.secret_enc }).secrets : {};
        const next = Object.fromEntries(Object.entries({ ...cur, ...b.secrets }).filter(([, v]) => v));
        Object.assign(sealed, Object.keys(next).length ? { secret_enc: sealSecrets(next, aad), secret_hint: secretHint(next) } : { secret_enc: null, secret_hint: null });
      }
      const values = { enabled: b.enabled, settings: json(b.settings), secret_ref: b.secretRef ?? existing?.secret_ref ?? null, ...sealed, updated_at: new Date() };
      const row = existing
        ? await tx.updateTable('integration_configs').set(values).where('id', '=', existing.id).returning(['id', 'kind', 'adapter', 'enabled', 'settings', 'secret_ref', 'secret_hint']).executeTakeFirstOrThrow()
        : await tx.insertInto('integration_configs').values({ tenant_id: p.tenantId, id: newId(), kind: b.kind, adapter: b.adapter, ...values }).returning(['id', 'kind', 'adapter', 'enabled', 'settings', 'secret_ref', 'secret_hint']).executeTakeFirstOrThrow();
      // Nhật ký chỉ ghi tên khóa secret đã đổi, không ghi giá trị
      await audit(tx, p.tenantId, actorOf(p), 'integration.upsert', 'integration_configs', row.id, null, { kind: b.kind, adapter: b.adapter, enabled: b.enabled, settings: b.settings, secretsChanged: Object.keys(b.secrets ?? {}) });
      return row;
    });
  }
}
