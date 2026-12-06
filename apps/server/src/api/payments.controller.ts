import { Body, Controller, Get, HttpCode, Inject, Ip, Param, Post, Query } from '@nestjs/common';
import type { Principal } from '@crm/auth';
import type { Db } from '@crm/db';
import {
  BankTxnFilter, IgnoreBankTxnInput, ignoreBankTransaction, listBankTransactions, listPayments, ListQuery, listReceivables, MatchBankTxnInput, matchBankTransaction,
  PaymentLogFilter, paymentSummary, RecordPaymentInput, recordPayment, RefundInput, refundPayment,
} from '@crm/domain';
import type { IntegrationRegistry } from '@crm/integrations';
import { accessOf, actorOf, ApiDoc, Auth, DB, RequirePermission } from '@crm/nest-common';
import { requestPayment } from '@crm/workers';
import { z } from 'zod';
import { TenantController } from './base.js';
import { listQueryWith } from './schemas.js';
import { INTEGRATIONS } from '../tokens.js';

const uuid = z.string().uuid();
const RequestBody = z.object({ expireMinutes: z.number().int().min(5).max(43_200).optional() });

/** M6: thu tiền nhiều lần, hoàn tiền, QR thanh toán, công nợ, đối soát giao dịch ngân hàng. Số tiền luôn lấy từ DB. */
@Controller()
export class PaymentsController extends TenantController {
  constructor(@Inject(DB) db: Db, @Inject(INTEGRATIONS) private readonly integrations: IntegrationRegistry) { super(db); }

  @Post('orders/:id/payments') @RequirePermission('payment:record') @HttpCode(200)
  @ApiDoc({ summary: 'Ghi nhận khoản thu (tiền mặt, chuyển khoản, COD, thẻ); đơn nháp được trả tiền thì tự xác nhận', body: RecordPaymentInput })
  record(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    return this.tx(p, (tx) => recordPayment(tx, p.tenantId, uuid.parse(id), body, actorOf(p), { access: accessOf(p) }));
  }

  @Post('orders/:id/refunds') @RequirePermission('payment:refund') @HttpCode(200)
  @ApiDoc({ summary: 'Hoàn tiền cho khách (không quá số đã thu)', body: RefundInput })
  refund(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    return this.tx(p, (tx) => refundPayment(tx, p.tenantId, uuid.parse(id), body, actorOf(p), { access: accessOf(p) }));
  }

  /** QR thanh toán cho phần còn nợ: ưu tiên Tingee (QR động, tự khớp), rồi VietQR tĩnh, rồi cổng khác đã bật. */
  @Post('orders/:id/payment-request') @RequirePermission('order:read') @HttpCode(200)
  @ApiDoc({ summary: 'Tạo QR hoặc link thanh toán cho số còn phải thu', body: RequestBody })
  request(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown, @Ip() clientIp: string) {
    const b = RequestBody.parse(body ?? {});
    return this.tx(p, (tx) => requestPayment(tx, this.integrations, p.tenantId, uuid.parse(id), actorOf(p), { access: accessOf(p), expireMinutes: b.expireMinutes, clientIp }));
  }

  @Get('payments/summary') @RequirePermission('payment:read')
  @ApiDoc({ summary: 'Tổng còn phải thu, nợ quá 30 ngày, giao dịch chưa khớp, đã thu hôm nay' })
  summary(@Auth() p: Principal) {
    return this.tx(p, (tx) => paymentSummary(tx, accessOf(p)));
  }

  @Get('payments') @RequirePermission('payment:read')
  @ApiDoc({ summary: 'Sổ thu, hoàn (sắp xếp: paid_at, amount_vnd)', query: listQueryWith(PaymentLogFilter.shape) })
  list(@Auth() p: Principal, @Query() query: Record<string, string>) {
    return this.tx(p, (tx) => listPayments(tx, ListQuery.parse(query), PaymentLogFilter.parse(query), accessOf(p)));
  }

  @Get('payments/receivables') @RequirePermission('payment:read')
  @ApiDoc({ summary: 'Công nợ theo khách (sắp xếp: due_vnd, oldest_at, order_count)', query: listQueryWith({}) })
  receivables(@Auth() p: Principal, @Query() query: Record<string, string>) {
    return this.tx(p, (tx) => listReceivables(tx, ListQuery.parse(query), accessOf(p)));
  }

  @Get('payments/bank-transactions') @RequirePermission('payment:read')
  @ApiDoc({ summary: 'Giao dịch ngân hàng nhận qua webhook (status=unmatched: chưa khớp đơn)', query: listQueryWith(BankTxnFilter.shape) })
  bankTxns(@Auth() p: Principal, @Query() query: Record<string, string>) {
    return this.tx(p, (tx) => listBankTransactions(tx, ListQuery.parse(query), BankTxnFilter.parse(query)));
  }

  @Post('payments/bank-transactions/:id/match') @RequirePermission('payment:record') @HttpCode(200)
  @ApiDoc({ summary: 'Khớp tay giao dịch vào đơn', body: MatchBankTxnInput })
  match(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    return this.tx(p, (tx) => matchBankTransaction(tx, p.tenantId, uuid.parse(id), body, actorOf(p), { access: accessOf(p) }));
  }

  @Post('payments/bank-transactions/:id/ignore') @RequirePermission('payment:record') @HttpCode(200)
  @ApiDoc({ summary: 'Bỏ qua giao dịch không phải tiền bán hàng (bắt ghi lý do)', body: IgnoreBankTxnInput })
  ignore(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    return this.tx(p, (tx) => ignoreBankTransaction(tx, p.tenantId, uuid.parse(id), body, actorOf(p)));
  }
}
