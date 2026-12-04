import { Body, Controller, Get, Inject, Param, Post, Query } from '@nestjs/common';
import type { Principal } from '@crm/auth';
import { createOrder, CreateOrderInput, ListQuery, listOrders, notFound, OrderFilter, searchProducts } from '@crm/domain';
import type { IntegrationRegistry, PaymentProvider } from '@crm/integrations';
import { accessOf, actorOf, ApiDoc, Auth, PageOf, RequirePermission } from '@crm/nest-common';
import { listQueryWith, OrderRow } from './schemas.js';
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
  @ApiDoc({ summary: 'Danh sách đơn hàng (phân trang, sắp xếp: created_at, total_vnd, code)', query: listQueryWith(OrderFilter.shape), response: PageOf(OrderRow) })
  orders(@Auth() p: Principal, @Query() query: Record<string, string>) {
    const q = ListQuery.parse(query);
    const f = OrderFilter.parse(query);
    return this.tx(p, (tx) => listOrders(tx, q, f, accessOf(p)));
  }

  @Post('orders') @RequirePermission('order:write')
  @ApiDoc({ summary: 'Tạo đơn (giá, tồn kho lấy từ DB)', body: CreateOrderInput })
  create(@Auth() p: Principal, @Body() body: unknown) {
    return this.tx(p, (tx) => createOrder(tx, p.tenantId, CreateOrderInput.parse(body), actorOf(p), { branchId: p.branchId }));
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
