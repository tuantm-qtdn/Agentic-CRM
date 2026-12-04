import { Body, Controller, Get, Inject, Put } from '@nestjs/common';
import type { Principal } from '@crm/auth';
import { audit, json } from '@crm/domain';
import type { IntegrationRegistry } from '@crm/integrations';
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
  /** Tên biến môi trường/đường dẫn Vault chứa secret. Không bao giờ nhận secret thô qua API. */
  secretRef: z.string().regex(/^[A-Z0-9_/:-]+$/i).optional(),
});

/** Integration Hub: tổng đài, SMS, email marketing, Zalo/Messenger, thanh toán đều chìa sẵn qua đây. */
@Controller('integrations')
export class IntegrationsController extends TenantController {
  constructor(@Inject(DB) db: Db, @Inject(INTEGRATIONS) private readonly reg: IntegrationRegistry) { super(db); }

  @Get('adapters') @RequirePermission('integration:configure')
  adapters() {
    return this.reg.list().map((a) => ({ kind: a.kind, id: a.id, name: a.displayName }));
  }

  @Get() @RequirePermission('integration:configure')
  list(@Auth() p: Principal) {
    return this.tx(p, (tx) => tx.selectFrom('integration_configs').select(['id', 'kind', 'adapter', 'enabled', 'settings', 'secret_ref']).execute());
  }

  @Put() @RequirePermission('integration:configure')
  upsert(@Auth() p: Principal, @Body() body: unknown) {
    const b = Upsert.parse(body);
    this.reg.get(b.kind, b.adapter); // ném lỗi nếu adapter không tồn tại
    return this.tx(p, async (tx) => {
      const existing = await tx.selectFrom('integration_configs').select('id').where('kind', '=', b.kind).where('adapter', '=', b.adapter).executeTakeFirst();
      const row = existing
        ? await tx.updateTable('integration_configs').set({ enabled: b.enabled, settings: json(b.settings), secret_ref: b.secretRef ?? null }).where('id', '=', existing.id).returningAll().executeTakeFirstOrThrow()
        : await tx.insertInto('integration_configs').values({ tenant_id: p.tenantId, id: newId(), kind: b.kind, adapter: b.adapter, enabled: b.enabled, settings: json(b.settings), secret_ref: b.secretRef ?? null }).returningAll().executeTakeFirstOrThrow();
      await audit(tx, p.tenantId, actorOf(p), 'integration.upsert', 'integration_configs', row.id, null, { kind: b.kind, adapter: b.adapter, enabled: b.enabled });
      return row;
    });
  }
}
