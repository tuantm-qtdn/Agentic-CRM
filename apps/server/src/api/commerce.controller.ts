import { Controller, Inject, Param, Post } from '@nestjs/common';
import type { Principal } from '@crm/auth';
import { invalid, notFound } from '@crm/domain';
import type { IntegrationRegistry, PaymentProvider } from '@crm/integrations';
import { Auth, RequirePermission } from '@crm/nest-common';
import { resolveAdapter } from '@crm/workers';
import { TenantController } from './base.js';
import { INTEGRATIONS } from '../tokens.js';
import { DB } from '@crm/nest-common';
import type { Db } from '@crm/db';

@Controller()
export class CommerceController extends TenantController {
  constructor(@Inject(DB) db: Db, @Inject(INTEGRATIONS) private readonly integrations: IntegrationRegistry) { super(db); }

  /** Tạo link/QR thanh toán theo cổng tenant đã cấu hình (mặc định giả lập). */
  @Post('orders/:code/payment-link') @RequirePermission('order:write')
  payLink(@Auth() p: Principal, @Param('code') code: string) {
    return this.tx(p, async (tx) => {
      const order = await tx.selectFrom('orders').selectAll().where('code', '=', code).executeTakeFirst();
      if (!order) throw notFound(`đơn ${code}`);
      const due = Number(order.total_vnd) - Number(order.paid_vnd);
      if (order.status === 'cancelled' || due <= 0) throw invalid(`Đơn ${code} không còn khoản cần thu`);
      const { adapter, ctx } = await resolveAdapter<PaymentProvider>(tx, this.integrations, p.tenantId, 'payment');
      return { provider: adapter.id, ...(await adapter.createPayment(ctx, { orderCode: order.code, amountVnd: due, description: `Thanh toan ${order.code}` })) };
    });
  }
}
