import { Controller, Inject, Param, Post, Ip } from '@nestjs/common';
import type { Principal } from '@crm/auth';
import { notFound } from '@crm/domain';
import type { IntegrationRegistry } from '@crm/integrations';
import { accessOf, actorOf, Auth, RequirePermission } from '@crm/nest-common';
import { requestPayment } from '@crm/workers';
import { TenantController } from './base.js';
import { INTEGRATIONS } from '../tokens.js';
import { DB } from '@crm/nest-common';
import type { Db } from '@crm/db';

@Controller()
export class CommerceController extends TenantController {
  constructor(@Inject(DB) db: Db, @Inject(INTEGRATIONS) private readonly integrations: IntegrationRegistry) { super(db); }

  /** Tạo link/QR thanh toán theo cổng tenant đã cấu hình. */
  @Post('orders/:code/payment-link') @RequirePermission('order:write')
  payLink(@Auth() p: Principal, @Param('code') code: string, @Ip() clientIp: string) {
    return this.tx(p, async (tx) => {
      const order = await tx.selectFrom('orders').select('id').where('code', '=', code).executeTakeFirst();
      if (!order) throw notFound(`đơn ${code}`);
      const r = await requestPayment(tx, this.integrations, p.tenantId, order.id, actorOf(p), { access: accessOf(p), clientIp });
      return { provider: r.provider, billId: r.billId, qrPayload: r.qrPayload ?? undefined, payUrl: r.payUrl ?? undefined, expiresAt: r.expiresAt ?? undefined };
    });
  }
}
