import { Body, Controller, Get, Inject, Param, Post, Query } from '@nestjs/common';
import type { Principal } from '@crm/auth';
import { contactScope, createOrder, CreateOrderInput, notFound, searchProducts } from '@crm/domain';
import type { IntegrationRegistry, PaymentProvider } from '@crm/integrations';
import { accessOf, actorOf, Auth, RequirePermission } from '@crm/nest-common';
import { resolveAdapter } from '@crm/workers';
import { TenantController } from './base.js';
import { INTEGRATIONS } from '../tokens.js';
import { DB } from '@crm/nest-common';
import type { Db } from '@crm/db';

@Controller()
export class CommerceController extends TenantController {
  constructor(@Inject(DB) db: Db, @Inject(INTEGRATIONS) private readonly integrations: IntegrationRegistry) { super(db); }

  @Get('products') @RequirePermission('order:read')
  products(@Auth() p: Principal, @Query('q') q?: string) {
    return this.tx(p, async (tx) => q ? searchProducts(tx, q, 50) : (await tx.selectFrom('products').selectAll().orderBy('name').limit(200).execute())
      .map((r) => ({ id: r.id, sku: r.sku, name: r.name, priceVnd: Number(r.price_vnd), stock: r.stock, active: r.active })));
  }

  @Get('orders') @RequirePermission('order:read')
  orders(@Auth() p: Principal) {
    return this.tx(p, (tx) => tx.selectFrom('orders').innerJoin('contacts', 'contacts.id', 'orders.contact_id').where(contactScope(accessOf(p)))
      .select(['orders.id', 'orders.code', 'orders.status', 'orders.total_vnd', 'orders.created_by_type', 'orders.created_at', 'contacts.full_name', 'orders.contact_id'])
      .orderBy('orders.created_at', 'desc').limit(100).execute());
  }

  @Post('orders') @RequirePermission('order:write')
  create(@Auth() p: Principal, @Body() body: unknown) {
    return this.tx(p, (tx) => createOrder(tx, p.tenantId, CreateOrderInput.parse(body), actorOf(p)));
  }

  /** Tạo link/QR thanh toán theo cổng tenant đã cấu hình (mặc định giả lập). */
  @Post('orders/:code/payment-link') @RequirePermission('order:write')
  payLink(@Auth() p: Principal, @Param('code') code: string) {
    return this.tx(p, async (tx) => {
      const order = await tx.selectFrom('orders').selectAll().where('code', '=', code).executeTakeFirst();
      if (!order) throw notFound(`đơn ${code}`);
      const { adapter, ctx } = await resolveAdapter<PaymentProvider>(tx, this.integrations, p.tenantId, 'payment');
      return { provider: adapter.id, ...(await adapter.createPayment(ctx, { orderCode: order.code, amountVnd: Number(order.total_vnd), description: `Thanh toan ${order.code}` })) };
    });
  }
}
