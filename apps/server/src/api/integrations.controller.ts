import { Body, Controller, Get, Inject, Put } from '@nestjs/common';
import type { Principal } from '@crm/auth';
import { audit, json } from '@crm/domain';
import { sealSecrets, secretHint, secretKeyConfigured, type IntegrationRegistry } from '@crm/integrations';
import { integrationContext, secretAad } from '@crm/workers';
import { BadRequestException } from '@nestjs/common';
import { actorOf, Auth, DB, RequirePermission } from '@crm/nest-common';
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

/** Integration Hub: tổng đài, SMS, email marketing, Zalo/Messenger, thanh toán đều chìa sẵn qua đây. */
@Controller('integrations')
export class IntegrationsController extends TenantController {
  constructor(@Inject(DB) db: Db, @Inject(INTEGRATIONS) private readonly reg: IntegrationRegistry) { super(db); }

  @Get('adapters') @RequirePermission('integration:configure')
  adapters() {
    return this.reg.list().map((a) => ({ kind: a.kind, id: a.id, name: a.displayName, fields: a.configFields ?? [] }));
  }

  @Get() @RequirePermission('integration:configure')
  list(@Auth() p: Principal) {
    return this.tx(p, async (tx) => ({
      secretStorage: secretKeyConfigured(),
      items: await tx.selectFrom('integration_configs').select(['id', 'kind', 'adapter', 'enabled', 'settings', 'secret_ref', 'secret_hint', 'updated_at']).execute(),
    }));
  }

  @Put() @RequirePermission('integration:configure')
  upsert(@Auth() p: Principal, @Body() body: unknown) {
    const b = Upsert.parse(body);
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
