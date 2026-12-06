import { Body, Controller, Get, Inject, Param, Post, Put, Query, StreamableFile } from '@nestjs/common';
import { hasPermission, type Principal } from '@crm/auth';
import type { Db } from '@crm/db';
import {
  cancelInvoice, createInvoiceDraft, createReplacementDraft, exportInvoices, getInvoice, getInvoiceSettings, InvoiceBuyerInput, InvoiceFilter, InvoiceSettings,
  invoiceStats, issueInvoice, listInvoices, ListQuery, orderInvoiceInfo, paidOrdersWithoutInvoice, queueInvoiceEmail, saveInvoiceSettings, updateInvoiceBuyer,
} from '@crm/domain';
import type { IntegrationRegistry, InvoiceProvider } from '@crm/integrations';
import { actorOf, ApiDoc, Auth, CONFIG, DB, RequirePermission, type AppConfig } from '@crm/nest-common';
import { findAdapter, invoiceIssuerFor } from '@crm/workers';
import { z } from 'zod';
import { TenantController } from './base.js';
import { emailLinks } from './email.controller.js';
import { listQueryWith } from './schemas.js';
import { INTEGRATIONS } from '../tokens.js';

const uuid = z.string().uuid();
const Reason = z.object({ reason: z.string().trim().min(3).max(500) });
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/**
 * M12a Hoá đơn điện tử. Kế toán, chủ phát hành (invoice:issue); quản lý xem (invoice:view);
 * sale chỉ thấy đơn đã có hoá đơn hay chưa (GET orders/:id/invoice).
 */
@Controller()
export class InvoicesController extends TenantController {
  constructor(@Inject(DB) db: Db, @Inject(INTEGRATIONS) private readonly reg: IntegrationRegistry, @Inject(CONFIG) private readonly cfg: AppConfig) { super(db); }

  @Get('invoices/settings') @RequirePermission('invoice:view')
  @ApiDoc({ summary: 'Cài đặt hoá đơn điện tử và nhà cung cấp đang dùng (giả lập hay thật)' })
  settings(@Auth() p: Principal) {
    return this.tx(p, async (tx) => {
      const connection = await findAdapter<InvoiceProvider>(tx, this.reg, p.tenantId, 'invoice');
      const adapter = connection?.adapter;
      return { settings: await getInvoiceSettings(tx), provider: adapter?.id ?? null, providerName: adapter?.displayName ?? 'Chưa kết nối hoá đơn điện tử', mock: adapter?.id.startsWith('mock') ?? false };
    });
  }

  @Put('invoices/settings') @RequirePermission('settings:manage')
  @ApiDoc({ summary: 'Lưu cài đặt hoá đơn: bật, cách xuất (nháp/tự phát hành), mẫu số, ký hiệu, mã số thuế người bán', body: InvoiceSettings })
  saveSettings(@Auth() p: Principal, @Body() body: unknown) {
    return this.tx(p, (tx) => saveInvoiceSettings(tx, p.tenantId, body, actorOf(p)));
  }

  @Get('invoices') @RequirePermission('invoice:view')
  @ApiDoc({ summary: 'Danh sách hoá đơn (lọc trạng thái, loại, tháng, chi nhánh; tìm theo số hoá đơn, mã đơn, người mua, mã số thuế)', query: listQueryWith(InvoiceFilter.shape) })
  list(@Auth() p: Principal, @Query() query: Record<string, string>) {
    return this.tx(p, (tx) => listInvoices(tx, ListQuery.parse(query), InvoiceFilter.parse(query)));
  }

  @Get('invoices/stats') @RequirePermission('invoice:view')
  @ApiDoc({ summary: 'Số hoá đơn theo trạng thái trong tháng, số đơn đã thu đủ chưa có hoá đơn', query: z.object({ month: z.string().optional() }) })
  stats(@Auth() p: Principal, @Query('month') month?: string) {
    const m = z.string().regex(/^\d{4}-\d{2}$/).optional().parse(month || undefined);
    return this.tx(p, (tx) => invoiceStats(tx, m));
  }

  @Get('invoices/missing') @RequirePermission('invoice:view')
  @ApiDoc({ summary: 'Đơn đã thu đủ chưa xuất hoá đơn', query: ListQuery })
  missing(@Auth() p: Principal, @Query() query: Record<string, string>) {
    return this.tx(p, (tx) => paidOrdersWithoutInvoice(tx, ListQuery.parse(query)));
  }

  @Get('invoices/export.xlsx') @RequirePermission('invoice:view')
  @ApiDoc({ summary: 'Xuất danh sách hoá đơn ra Excel (theo bộ lọc)', query: listQueryWith(InvoiceFilter.shape) })
  async export(@Auth() p: Principal, @Query() query: Record<string, string>) {
    const r = await this.tx(p, (tx) => exportInvoices(tx, ListQuery.parse(query), InvoiceFilter.parse(query)));
    return new StreamableFile(r.buffer, { type: XLSX, disposition: `attachment; filename="hoa-don-${new Date().toISOString().slice(0, 10)}.xlsx"` });
  }

  @Get('invoices/:id') @RequirePermission('invoice:view')
  @ApiDoc({ summary: 'Chi tiết hoá đơn (kèm hoá đơn gốc, điều chỉnh, thay thế)' })
  get(@Auth() p: Principal, @Param('id') id: string) {
    return this.tx(p, (tx) => getInvoice(tx, uuid.parse(id)));
  }

  @Get('orders/:id/invoice') @RequirePermission('order:read')
  @ApiDoc({ summary: 'Đơn đã có hoá đơn chưa; người có quyền xem hoá đơn thấy thêm danh sách hoá đơn' })
  forOrder(@Auth() p: Principal, @Param('id') id: string) {
    return this.tx(p, (tx) => orderInvoiceInfo(tx, uuid.parse(id), hasPermission(p, 'invoice:view')));
  }

  @Post('orders/:id/invoice') @RequirePermission('invoice:issue')
  @ApiDoc({ summary: 'Tạo nháp hoá đơn cho đơn đã thu đủ (đã có thì trả hoá đơn đang có)' })
  draft(@Auth() p: Principal, @Param('id') id: string) {
    return this.tx(p, async (tx) => (await createInvoiceDraft(tx, p.tenantId, uuid.parse(id), actorOf(p))).invoice);
  }

  @Put('invoices/:id/buyer') @RequirePermission('invoice:issue')
  @ApiDoc({ summary: 'Sửa thông tin người mua trên nháp (không sửa được giá, số lượng)', body: InvoiceBuyerInput })
  buyer(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    return this.tx(p, (tx) => updateInvoiceBuyer(tx, p.tenantId, uuid.parse(id), body, actorOf(p)));
  }

  @Post('invoices/:id/issue') @RequirePermission('invoice:issue')
  @ApiDoc({ summary: 'Phát hành (hoặc thử lại khi lỗi). Bấm nhiều lần vẫn chỉ một hoá đơn; phát hành xong gửi email cho người mua' })
  issue(@Auth() p: Principal, @Param('id') id: string) {
    return this.tx(p, async (tx) => {
      const { issuer } = await invoiceIssuerFor(tx, this.reg, p.tenantId);
      const links = emailLinks(this.cfg, p.tenantId);
      return issueInvoice(tx, p.tenantId, uuid.parse(id), actorOf(p), issuer, { sendEmail: (row) => queueInvoiceEmail(tx, p.tenantId, row, actorOf(p), links) });
    });
  }

  @Post('invoices/:id/replace') @RequirePermission('invoice:issue')
  @ApiDoc({ summary: 'Lập nháp hoá đơn thay thế cho hoá đơn đã phát hành (sai thông tin người mua)', body: Reason })
  replace(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    return this.tx(p, (tx) => createReplacementDraft(tx, p.tenantId, uuid.parse(id), body, actorOf(p)));
  }

  @Post('invoices/:id/cancel') @RequirePermission('invoice:issue')
  @ApiDoc({ summary: 'Huỷ nháp, hoặc huỷ hoá đơn đã phát hành ở nhà cung cấp', body: Reason })
  cancel(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    return this.tx(p, async (tx) => {
      const { cancel } = await invoiceIssuerFor(tx, this.reg, p.tenantId);
      return cancelInvoice(tx, p.tenantId, uuid.parse(id), body, actorOf(p), cancel);
    });
  }
}
