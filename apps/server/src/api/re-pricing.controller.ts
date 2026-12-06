import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put, Query, StreamableFile } from '@nestjs/common';
import type { Principal } from '@crm/auth';
import type { Tx } from '@crm/db';
import {
  addAttachment, assertSheetUsable, cancelPriceSheet, createPriceSheet, decidePriceSheet, DecideSheetInput, deleteDiscount, deletePaymentPlan, DiscountInput,
  getCommerceSettings, getPriceSheet, listDiscounts, listPaymentPlans, listPriceSheets, markPriceSheetSent, PaymentPlanInput, PriceSheetFilter, PriceSheetInput,
  previewPriceSheet, renderPriceSheetPdf, saveDiscount, savePaymentPlan,
} from '@crm/domain';
import { accessOf, actorOf, ApiDoc, Auth, RequirePermission } from '@crm/nest-common';
import { z } from 'zod';
import { fileStores } from '../files.js';
import { TenantController } from './base.js';

const uuid = z.string().uuid();
const stores = fileStores();
const PDF_MAX_BYTES = 10 * 1024 * 1024;

async function storeInfo(tx: Tx) {
  const t = await tx.selectFrom('tenants').select('name').executeTakeFirst();
  const s = await getCommerceSettings(tx);
  return { store: { name: t?.name ?? '', address: s.storeAddress, phone: s.storePhone, taxCode: s.taxCode }, terms: null };
}

/** Gói bất động sản BĐS 3: chính sách thanh toán, chiết khấu, phiếu tính giá có duyệt hai cấp, PDF gửi khách. */
@Controller()
export class RePricingController extends TenantController {
  @Get('re/projects/:id/payment-plans') @RequirePermission('order:read')
  @ApiDoc({ summary: 'Phương án thanh toán của dự án (đợt theo % hoặc số tiền, hạn theo số ngày sau cọc, ngày cố định hoặc mốc xây dựng)' })
  plans(@Auth() p: Principal, @Param('id') id: string) {
    return this.tx(p, (tx) => listPaymentPlans(tx, uuid.parse(id)));
  }

  @Post('re/projects/:id/payment-plans') @RequirePermission('product:manage')
  @ApiDoc({ summary: 'Thêm phương án thanh toán (tổng % các đợt bằng 100%)', body: PaymentPlanInput })
  addPlan(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    return this.tx(p, (tx) => savePaymentPlan(tx, p.tenantId, uuid.parse(id), null, body, actorOf(p)));
  }

  @Put('re/projects/:id/payment-plans/:planId') @RequirePermission('product:manage')
  @ApiDoc({ summary: 'Sửa phương án thanh toán (phiếu đã lập giữ bản chụp cũ)', body: PaymentPlanInput })
  editPlan(@Auth() p: Principal, @Param('id') id: string, @Param('planId') planId: string, @Body() body: unknown) {
    return this.tx(p, (tx) => savePaymentPlan(tx, p.tenantId, uuid.parse(id), uuid.parse(planId), body, actorOf(p)));
  }

  @Delete('re/projects/:id/payment-plans/:planId') @RequirePermission('product:manage')
  @ApiDoc({ summary: 'Xoá phương án (đã dùng trong phiếu thì chỉ tắt)' })
  delPlan(@Auth() p: Principal, @Param('id') id: string, @Param('planId') planId: string) {
    return this.tx(p, (tx) => deletePaymentPlan(tx, p.tenantId, uuid.parse(id), uuid.parse(planId), actorOf(p)));
  }

  @Get('re/projects/:id/discounts') @RequirePermission('order:read')
  @ApiDoc({ summary: 'Chiết khấu của dự án và điều kiện áp dụng' })
  discounts(@Auth() p: Principal, @Param('id') id: string) {
    return this.tx(p, (tx) => listDiscounts(tx, uuid.parse(id)));
  }

  @Post('re/projects/:id/discounts') @RequirePermission('product:manage')
  @ApiDoc({ summary: 'Thêm chiết khấu (% hoặc số tiền, cộng dồn hay không, điều kiện)', body: DiscountInput })
  addDiscount(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    return this.tx(p, (tx) => saveDiscount(tx, p.tenantId, uuid.parse(id), null, body, actorOf(p)));
  }

  @Put('re/projects/:id/discounts/:discountId') @RequirePermission('product:manage')
  @ApiDoc({ summary: 'Sửa chiết khấu', body: DiscountInput })
  editDiscount(@Auth() p: Principal, @Param('id') id: string, @Param('discountId') did: string, @Body() body: unknown) {
    return this.tx(p, (tx) => saveDiscount(tx, p.tenantId, uuid.parse(id), uuid.parse(did), body, actorOf(p)));
  }

  @Delete('re/projects/:id/discounts/:discountId') @RequirePermission('product:manage')
  @ApiDoc({ summary: 'Xoá chiết khấu (đã dùng trong phiếu thì chỉ tắt)' })
  delDiscount(@Auth() p: Principal, @Param('id') id: string, @Param('discountId') did: string) {
    return this.tx(p, (tx) => deleteDiscount(tx, p.tenantId, uuid.parse(id), uuid.parse(did), actorOf(p)));
  }

  @Post('re/price-sheets/preview') @RequirePermission('order:read') @HttpCode(200)
  @ApiDoc({ summary: 'Xem trước phiếu tính giá (không lưu): giá từ DB, chiết khấu áp được và lý do chưa áp được, lịch đợt, khoản vay, mức duyệt', body: PriceSheetInput })
  preview(@Auth() p: Principal, @Body() body: unknown) {
    return this.tx(p, (tx) => previewPriceSheet(tx, body, accessOf(p)));
  }

  @Post('re/price-sheets') @RequirePermission('unit:hold')
  @ApiDoc({ summary: 'Lập phiếu tính giá. Chiết khấu thêm vượt ngưỡng thì chờ duyệt (quản lý hoặc chủ)', body: PriceSheetInput })
  create(@Auth() p: Principal, @Body() body: unknown) {
    return this.tx(p, (tx) => createPriceSheet(tx, p.tenantId, body, actorOf(p), { access: accessOf(p) }));
  }

  @Get('re/price-sheets') @RequirePermission('order:read')
  @ApiDoc({ summary: 'Danh sách phiếu tính giá (sale phạm vi "của mình" chỉ thấy phiếu mình lập hoặc của khách mình)', query: PriceSheetFilter })
  list(@Auth() p: Principal, @Query() q: Record<string, string>) {
    return this.tx(p, (tx) => listPriceSheets(tx, q, accessOf(p)));
  }

  @Get('re/price-sheets/:id') @RequirePermission('order:read')
  @ApiDoc({ summary: 'Chi tiết phiếu tính giá (bản chụp lúc lập)' })
  get(@Auth() p: Principal, @Param('id') id: string) {
    return this.tx(p, (tx) => getPriceSheet(tx, uuid.parse(id), accessOf(p)));
  }

  @Get('re/price-sheets/:id/pdf') @RequirePermission('order:read')
  @ApiDoc({ summary: 'Tải PDF phiếu tính giá (phiếu chờ duyệt, bị từ chối, hết hạn không in được)' })
  async pdf(@Auth() p: Principal, @Param('id') id: string) {
    const { s, info } = await this.tx(p, async (tx) => {
      const s = await getPriceSheet(tx, uuid.parse(id), accessOf(p));
      assertSheetUsable(s);
      return { s, info: await storeInfo(tx) };
    });
    const buf = await renderPriceSheetPdf({ code: s.code, createdAt: new Date(s.created_at), validUntil: s.valid_until, status: s.status, snapshot: s.snapshot, ...info });
    return new StreamableFile(buf, { type: 'application/pdf', disposition: `inline; filename="phieu-tinh-gia-${s.code}.pdf"` });
  }

  @Post('re/price-sheets/:id/decide') @RequirePermission('order:read') @HttpCode(200)
  @ApiDoc({ summary: 'Duyệt hoặc từ chối chiết khấu: mức quản lý thì Quản lý hoặc Chủ, mức chủ thì chỉ Chủ', body: DecideSheetInput })
  decide(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    return this.tx(p, (tx) => decidePriceSheet(tx, p.tenantId, uuid.parse(id), body, actorOf(p), { role: p.role }));
  }

  @Post('re/price-sheets/:id/cancel') @RequirePermission('unit:hold') @HttpCode(200)
  @ApiDoc({ summary: 'Huỷ phiếu tính giá' })
  cancel(@Auth() p: Principal, @Param('id') id: string) {
    return this.tx(p, (tx) => cancelPriceSheet(tx, p.tenantId, uuid.parse(id), actorOf(p), accessOf(p)));
  }

  @Post('re/price-sheets/:id/send') @RequirePermission('unit:hold') @HttpCode(200)
  @ApiDoc({ summary: 'Gửi khách: soạn tin (dán Zalo, SMS), lưu PDF vào hồ sơ khách, ghi lịch sử', body: z.object({ contactId: uuid.nullish() }) })
  send(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    return this.tx(p, async (tx) => {
      const r = await markPriceSheetSent(tx, p.tenantId, uuid.parse(id), body, actorOf(p), accessOf(p));
      if (r.contactId) {
        const info = await storeInfo(tx);
        const buf = await renderPriceSheetPdf({ code: r.code, createdAt: new Date(r.created_at), validUntil: r.valid_until, status: r.status, snapshot: r.snapshot, ...info });
        await addAttachment(tx, p.tenantId, { entity: 'contact', entityId: r.contactId, fileName: `phieu-tinh-gia-${r.code}.pdf`, data: buf }, actorOf(p), { store: stores.forWrite(), maxBytes: PDF_MAX_BYTES });
      }
      return r;
    });
  }
}
