import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { hasPermission, type Principal } from '@crm/auth';
import {
  acceptQuote, CancelOrderInput, cancelOrder, completeOrder, confirmOrder, CreateOrderInput, createOrder, createQuote, getCommerceSettings, getOrder, getQuote, ListQuery,
  listOrders, listQuotes, listReasons, orderCounts, OrderFilter, previewPrice, PricePreviewInput, QuoteFilter, QuoteInput, RejectQuoteInput, rejectQuote, reopenOrderDraft,
  sendQuote, shipOrder, UpdateOrderInput, updateOrder, UpdateQuoteInput, updateQuote,
} from '@crm/domain';
import type { Tx } from '@crm/db';
import { accessOf, actorOf, ApiDoc, Auth, PageOf, RequirePermission } from '@crm/nest-common';
import { z } from 'zod';
import { TenantController } from './base.js';
import { listQueryWith, OrderRow, QuoteRow } from './schemas.js';

const uuid = z.string().uuid();
/** Người có quyền cài đặt cửa hàng được chiết khấu không giới hạn (giống chiết khấu trong cơ hội). */
const unlimited = (p: Principal) => hasPermission(p, 'settings:manage');

async function store(tx: Tx) {
  const t = await tx.selectFrom('tenants').select('name').executeTakeFirst();
  const s = await getCommerceSettings(tx);
  return { name: t?.name ?? '', address: s.storeAddress, phone: s.storePhone, taxCode: s.taxCode, pricesIncludeVat: s.pricesIncludeVat };
}

/** M5: đơn hàng (vòng đời, giữ và trừ tồn) và báo giá. Giá, VAT, tổng luôn do server tính từ danh mục. */
@Controller()
export class OrdersController extends TenantController {
  @Get('orders') @RequirePermission('order:read')
  @ApiDoc({ summary: 'Danh sách đơn hàng (sắp xếp: created_at, total_vnd, code). status=open|draft|confirmed|shipping|completed|cancelled; paymentStatus=due: còn nợ', query: listQueryWith(OrderFilter.shape), response: PageOf(OrderRow) })
  list(@Auth() p: Principal, @Query() query: Record<string, string>) {
    return this.tx(p, (tx) => listOrders(tx, ListQuery.parse(query), OrderFilter.parse(query), accessOf(p)));
  }

  @Get('orders/counts') @RequirePermission('order:read')
  @ApiDoc({ summary: 'Số đơn nháp, đã xác nhận, đang giao, còn nợ (và tổng nợ)' })
  counts(@Auth() p: Principal) {
    return this.tx(p, (tx) => orderCounts(tx, accessOf(p)));
  }

  @Get('orders/cancel-reasons') @RequirePermission('order:read')
  @ApiDoc({ summary: 'Lý do hủy đơn đang dùng' })
  cancelReasons(@Auth() p: Principal) {
    return this.tx(p, (tx) => listReasons(tx, 'order_cancelled'));
  }

  @Post('orders/price-preview') @RequirePermission('order:read') @HttpCode(200)
  @ApiDoc({ summary: 'Tính thử tiền hàng, chiết khấu, VAT, tổng theo giá danh mục (không lưu)', body: PricePreviewInput })
  preview(@Auth() p: Principal, @Body() body: unknown) {
    return this.tx(p, (tx) => previewPrice(tx, body, { unlimitedDiscount: unlimited(p) }));
  }

  @Post('orders') @RequirePermission('order:write')
  @ApiDoc({ summary: 'Tạo đơn nháp (giá, VAT, tổng lấy từ DB)', body: CreateOrderInput })
  create(@Auth() p: Principal, @Body() body: unknown) {
    return this.tx(p, (tx) => createOrder(tx, p.tenantId, body as never, actorOf(p), { branchId: p.branchId, unlimitedDiscount: unlimited(p), access: accessOf(p) }));
  }

  @Get('orders/:id') @RequirePermission('order:read')
  @ApiDoc({ summary: 'Chi tiết đơn: dòng hàng, lịch sử trạng thái, thanh toán' })
  get(@Auth() p: Principal, @Param('id') id: string) {
    return this.tx(p, (tx) => getOrder(tx, uuid.parse(id), accessOf(p)));
  }

  @Get('orders/:id/print') @RequirePermission('order:read')
  @ApiDoc({ summary: 'Dữ liệu in phiếu đơn hàng (kèm thông tin cửa hàng)' })
  print(@Auth() p: Principal, @Param('id') id: string) {
    return this.tx(p, async (tx) => ({ order: await getOrder(tx, uuid.parse(id), accessOf(p)), store: await store(tx) }));
  }

  @Patch('orders/:id') @RequirePermission('order:write')
  @ApiDoc({ summary: 'Sửa đơn: nháp sửa tự do; đã xác nhận chỉ sửa giao hàng, phí ship, ghi chú; đang giao trở đi chỉ sửa ghi chú', body: UpdateOrderInput })
  update(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    return this.tx(p, (tx) => updateOrder(tx, p.tenantId, uuid.parse(id), body, actorOf(p), { access: accessOf(p), unlimitedDiscount: unlimited(p) }));
  }

  @Post('orders/:id/confirm') @RequirePermission('order:write') @HttpCode(200)
  @ApiDoc({ summary: 'Xác nhận đơn và giữ hàng ở kho chi nhánh' })
  confirm(@Auth() p: Principal, @Param('id') id: string) {
    return this.tx(p, (tx) => confirmOrder(tx, p.tenantId, uuid.parse(id), actorOf(p), { access: accessOf(p) }));
  }

  @Post('orders/:id/draft') @RequirePermission('order:write') @HttpCode(200)
  @ApiDoc({ summary: 'Đưa đơn đã xác nhận về nháp để sửa (nhả hàng đang giữ)' })
  draft(@Auth() p: Principal, @Param('id') id: string) {
    return this.tx(p, (tx) => reopenOrderDraft(tx, p.tenantId, uuid.parse(id), actorOf(p), { access: accessOf(p) }));
  }

  @Post('orders/:id/ship') @RequirePermission('order:write') @HttpCode(200)
  @ApiDoc({ summary: 'Giao hàng: xuất kho' })
  ship(@Auth() p: Principal, @Param('id') id: string) {
    return this.tx(p, (tx) => shipOrder(tx, p.tenantId, uuid.parse(id), actorOf(p), { access: accessOf(p) }));
  }

  @Post('orders/:id/complete') @RequirePermission('order:write') @HttpCode(200)
  @ApiDoc({ summary: 'Hoàn thành đơn (đơn đã xác nhận thì xuất kho luôn, bán tại quầy)' })
  complete(@Auth() p: Principal, @Param('id') id: string) {
    return this.tx(p, (tx) => completeOrder(tx, p.tenantId, uuid.parse(id), actorOf(p), { access: accessOf(p) }));
  }

  @Post('orders/:id/cancel') @RequirePermission('order:write') @HttpCode(200)
  @ApiDoc({ summary: 'Hủy đơn có lý do: nhả hàng giữ hoặc nhập lại kho', body: CancelOrderInput })
  cancel(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    return this.tx(p, (tx) => cancelOrder(tx, p.tenantId, uuid.parse(id), body, actorOf(p), { access: accessOf(p) }));
  }

  // ---------- Báo giá ----------

  @Get('quotes') @RequirePermission('order:read')
  @ApiDoc({ summary: 'Danh sách báo giá (sắp xếp: created_at, total_vnd, valid_until). status=expired: quá hạn chưa chốt', query: listQueryWith(QuoteFilter.shape), response: PageOf(QuoteRow) })
  quotes(@Auth() p: Principal, @Query() query: Record<string, string>) {
    return this.tx(p, (tx) => listQuotes(tx, ListQuery.parse(query), QuoteFilter.parse(query), accessOf(p)));
  }

  @Post('quotes') @RequirePermission('order:write')
  @ApiDoc({ summary: 'Tạo báo giá nháp (giá lấy từ danh mục)', body: QuoteInput })
  createQuote(@Auth() p: Principal, @Body() body: unknown) {
    return this.tx(p, (tx) => createQuote(tx, p.tenantId, body, actorOf(p), { access: accessOf(p), unlimitedDiscount: unlimited(p), branchId: p.branchId }));
  }

  @Get('quotes/:id') @RequirePermission('order:read')
  @ApiDoc({ summary: 'Chi tiết báo giá kèm các phiên bản' })
  quote(@Auth() p: Principal, @Param('id') id: string) {
    return this.tx(p, (tx) => getQuote(tx, uuid.parse(id), accessOf(p)));
  }

  @Get('quotes/:id/print') @RequirePermission('order:read')
  @ApiDoc({ summary: 'Dữ liệu in báo giá (kèm thông tin cửa hàng)' })
  printQuote(@Auth() p: Principal, @Param('id') id: string) {
    return this.tx(p, async (tx) => ({ quote: await getQuote(tx, uuid.parse(id), accessOf(p)), store: await store(tx) }));
  }

  @Patch('quotes/:id') @RequirePermission('order:write')
  @ApiDoc({ summary: 'Sửa báo giá: nháp sửa tại chỗ; đã gửi thì tạo phiên bản mới', body: UpdateQuoteInput })
  updateQuote(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    return this.tx(p, (tx) => updateQuote(tx, p.tenantId, uuid.parse(id), body, actorOf(p), { access: accessOf(p), unlimitedDiscount: unlimited(p) }));
  }

  @Post('quotes/:id/send') @RequirePermission('order:write') @HttpCode(200)
  @ApiDoc({ summary: 'Đánh dấu đã gửi báo giá cho khách' })
  sendQuote(@Auth() p: Principal, @Param('id') id: string) {
    return this.tx(p, (tx) => sendQuote(tx, p.tenantId, uuid.parse(id), actorOf(p), { access: accessOf(p) }));
  }

  @Post('quotes/:id/accept') @RequirePermission('order:write') @HttpCode(200)
  @ApiDoc({ summary: 'Khách đồng ý: tạo đơn nháp theo đúng giá đã báo' })
  acceptQuote(@Auth() p: Principal, @Param('id') id: string) {
    return this.tx(p, (tx) => acceptQuote(tx, p.tenantId, uuid.parse(id), actorOf(p), { access: accessOf(p), branchId: p.branchId }));
  }

  @Post('quotes/:id/reject') @RequirePermission('order:write') @HttpCode(200)
  @ApiDoc({ summary: 'Khách từ chối báo giá', body: RejectQuoteInput })
  rejectQuote(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    return this.tx(p, (tx) => rejectQuote(tx, p.tenantId, uuid.parse(id), body, actorOf(p), { access: accessOf(p) }));
  }
}
