import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Put, Query, StreamableFile, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { hasPermission, type Principal } from '@crm/auth';
import {
  addAttachment, addTxnDocument, advanceTransaction, AdvanceTxnInput, assertTxnDocumentSlot, cancelQueueEntry, cancelTransaction, CancelTxnInput, changeTxnUnit, ChangeUnitInput,
  CONTRACT_VARIABLES, ContractTemplateMeta, createContractTemplate, createTransaction, CreateTxnInput, decideTxnCancel, DecideCancelInput, generateContract, getProjectTxnConfig,
  getTransaction, invalid, joinUnitQueue, JoinQueueInput, listContractTemplates, listTransactions, listUnitQueue, QueueFilter, recordTxnPayment, refundTxnPayment, removeTxnDocument,
  ReorderQueueInput, reorderUnitQueue, sampleContractTemplate, saveProjectTxnConfig, transferTransaction, TransferTxnInput, TxnFilter, txnMilestoneOptions, TxnPaymentInput,
  TxnRefundInput, updateContractTemplate, updateTransaction, UpdateTxnInput,
} from '@crm/domain';
import { accessOf, actorOf, ApiDoc, Auth, RequirePermission } from '@crm/nest-common';
import { z } from 'zod';
import { fileStores } from '../files.js';
import { TenantController } from './base.js';

type Upload = { originalname: string; buffer: Buffer; size: number };
const uuid = z.string().uuid();
const stores = fileStores();
const MAX_BYTES = Number(process.env.ATTACHMENT_MAX_MB ?? 10) * 1024 * 1024;
/** Người duyệt giao dịch căn: huỷ cọc, cho qua giấy tờ, đổi căn đã cọc, chuyển nhượng, hàng chờ */
const approver = (p: Principal) => hasPermission(p, 'unit:approve');
/** Chủ, quản lý giữ chỗ không giới hạn số căn (như giữ chỗ ở bảng hàng) */
const unlimited = (p: Principal) => p.role === 'owner' || p.role === 'manager';
const utf8Name = (f: Upload) => Buffer.from(f.originalname, 'latin1').toString('utf8');
const disposition = (name: string) =>
  `attachment; filename="${name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').replace(/[^\x20-\x7e]|["\\]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(name)}`;

const ContractQuery = z.object({ templateId: uuid, format: z.enum(['docx', 'pdf']).default('docx') });

/** Gói bất động sản BĐS 4: giao dịch căn thay cho đơn hàng, giấy tờ theo mốc, ráp căn, hợp đồng mẫu. */
@Controller()
export class ReTransactionsController extends TenantController {
  @Get('re/transactions') @RequirePermission('order:read')
  @ApiDoc({ summary: 'Giao dịch căn (status=active|completed|cancelled|cancel_pending|all, mine=true: tôi phụ trách)', query: TxnFilter })
  list(@Auth() p: Principal, @Query() q: Record<string, string>) {
    return this.tx(p, (tx) => listTransactions(tx, q, accessOf(p)));
  }

  @Get('re/transactions/milestones') @RequirePermission('order:read')
  @ApiDoc({ summary: 'Mốc giao dịch mặc định của cửa hàng (để lọc)' })
  milestones(@Auth() p: Principal) {
    return this.tx(p, (tx) => txnMilestoneOptions(tx));
  }

  @Post('re/transactions') @RequirePermission('unit:hold')
  @ApiDoc({ summary: 'Tạo giao dịch căn từ mốc đầu (giữ chỗ). Giá lấy từ phiếu tính giá hoặc giá căn trong DB', body: CreateTxnInput })
  create(@Auth() p: Principal, @Body() body: unknown) {
    return this.tx(p, (tx) => createTransaction(tx, p.tenantId, body, actorOf(p), { access: accessOf(p), approver: approver(p), unlimited: unlimited(p) }));
  }

  @Get('re/transactions/:id') @RequirePermission('order:read')
  @ApiDoc({ summary: 'Chi tiết giao dịch: mốc, giấy tờ từng mốc, tiền, lịch sử' })
  get(@Auth() p: Principal, @Param('id') id: string) {
    return this.tx(p, (tx) => getTransaction(tx, uuid.parse(id), accessOf(p)));
  }

  @Patch('re/transactions/:id') @RequirePermission('unit:hold')
  @ApiDoc({ summary: 'Sửa người đồng sở hữu, ghi chú, trường tùy chỉnh; người duyệt đổi được người phụ trách, tiền booking, cọc', body: UpdateTxnInput })
  update(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    return this.tx(p, (tx) => updateTransaction(tx, p.tenantId, uuid.parse(id), body, actorOf(p), { access: accessOf(p), approver: approver(p) }));
  }

  @Post('re/transactions/:id/advance') @RequirePermission('unit:hold') @HttpCode(200)
  @ApiDoc({ summary: 'Chuyển mốc. Thiếu giấy tờ bắt buộc hoặc chưa thu đủ tiền thì chặn, người duyệt cho qua được kèm lý do', body: AdvanceTxnInput })
  advance(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    return this.tx(p, (tx) => advanceTransaction(tx, p.tenantId, uuid.parse(id), body, actorOf(p), { access: accessOf(p), approver: approver(p) }));
  }

  @Post('re/transactions/:id/documents') @RequirePermission('unit:hold')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_BYTES } }))
  @ApiDoc({ summary: 'Nộp giấy tờ cho một mục của một mốc (multipart: file, milestone, docKey, note)' })
  upload(@Auth() p: Principal, @Param('id') id: string, @UploadedFile() file: Upload | undefined, @Body() body: Record<string, string>) {
    if (!file?.buffer) throw invalid('Chưa chọn tệp');
    return this.tx(p, async (tx) => {
      await assertTxnDocumentSlot(tx, uuid.parse(id), body, accessOf(p));
      const att = await addAttachment(tx, p.tenantId, { entity: 'transaction', entityId: id, fileName: utf8Name(file), data: file.buffer }, actorOf(p), { store: stores.forWrite(), maxBytes: MAX_BYTES });
      await addTxnDocument(tx, p.tenantId, id, body, att.id, actorOf(p), accessOf(p));
      return getTransaction(tx, id, accessOf(p));
    });
  }

  @Delete('re/transactions/:id/documents/:docId') @RequirePermission('unit:hold')
  @ApiDoc({ summary: 'Gỡ giấy tờ (người nộp, hoặc người duyệt với mốc đã qua)' })
  removeDoc(@Auth() p: Principal, @Param('id') id: string, @Param('docId') docId: string) {
    return this.tx(p, async (tx) => {
      await removeTxnDocument(tx, p.tenantId, uuid.parse(id), uuid.parse(docId), actorOf(p), { access: accessOf(p), approver: approver(p) });
      return getTransaction(tx, id, accessOf(p));
    });
  }

  @Post('re/transactions/:id/payments') @RequirePermission('payment:record') @HttpCode(200)
  @ApiDoc({ summary: 'Ghi thu tiền của giao dịch (booking, cọc, đợt, phí chuyển nhượng)', body: TxnPaymentInput })
  pay(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    return this.tx(p, (tx) => recordTxnPayment(tx, p.tenantId, uuid.parse(id), body, actorOf(p), { access: accessOf(p) }));
  }

  @Post('re/transactions/:id/refunds') @RequirePermission('payment:refund') @HttpCode(200)
  @ApiDoc({ summary: 'Ghi hoàn tiền cho khách (sau huỷ có hoàn hoặc thu dư)', body: TxnRefundInput })
  refund(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    return this.tx(p, (tx) => refundTxnPayment(tx, p.tenantId, uuid.parse(id), body, actorOf(p), { access: accessOf(p) }));
  }

  @Post('re/transactions/:id/cancel') @RequirePermission('unit:hold') @HttpCode(200)
  @ApiDoc({ summary: 'Huỷ giao dịch theo chính sách (trả căn, hoàn booking trong hạn, mất cọc). Khác chính sách hoặc đã cọc thì thành đề nghị chờ quản lý duyệt', body: CancelTxnInput })
  cancel(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    return this.tx(p, (tx) => cancelTransaction(tx, p.tenantId, uuid.parse(id), body, actorOf(p), { access: accessOf(p), approver: approver(p) }));
  }

  @Post('re/transactions/:id/cancel/decide') @RequirePermission('unit:approve') @HttpCode(200)
  @ApiDoc({ summary: 'Duyệt hoặc từ chối đề nghị huỷ', body: DecideCancelInput })
  decideCancel(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    return this.tx(p, (tx) => decideTxnCancel(tx, p.tenantId, uuid.parse(id), body, actorOf(p), { access: accessOf(p) }));
  }

  @Post('re/transactions/:id/change-unit') @RequirePermission('unit:hold') @HttpCode(200)
  @ApiDoc({ summary: 'Đổi căn: giữ tiền đã đóng, tính lại giá. Giao dịch đã cọc cần người duyệt', body: ChangeUnitInput })
  changeUnit(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    return this.tx(p, (tx) => changeTxnUnit(tx, p.tenantId, uuid.parse(id), body, actorOf(p), { access: accessOf(p), approver: approver(p), unlimited: unlimited(p) }));
  }

  @Post('re/transactions/:id/transfer') @RequirePermission('unit:approve') @HttpCode(200)
  @ApiDoc({ summary: 'Chuyển nhượng: đổi người mua, giữ lịch sử, tiền đã đóng và giấy tờ', body: TransferTxnInput })
  transfer(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    return this.tx(p, (tx) => transferTransaction(tx, p.tenantId, uuid.parse(id), body, actorOf(p), { access: accessOf(p) }));
  }

  @Post('re/transactions/:id/contract') @RequirePermission('unit:hold') @HttpCode(200)
  @ApiDoc({ summary: 'Điền hợp đồng mẫu cho giao dịch, trả tệp Word hoặc PDF và lưu vào tệp của giao dịch', body: ContractQuery })
  async contract(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    const q = ContractQuery.parse(body);
    const r = await this.tx(p, async (tx) => {
      await getTransaction(tx, uuid.parse(id), accessOf(p));
      return generateContract(tx, p.tenantId, id, q.templateId, q.format, actorOf(p), { access: accessOf(p), readStore: (k) => stores.forRead(k), writeStore: stores.forWrite(), maxBytes: MAX_BYTES });
    });
    return new StreamableFile(r.data, { type: r.contentType, length: r.data.length, disposition: disposition(r.fileName) });
  }

  // ---- Cấu hình mốc theo dự án ----

  @Get('re/projects/:id/txn-config') @RequirePermission('order:read')
  @ApiDoc({ summary: 'Cấu hình giao dịch của dự án (mốc, giấy tờ, tiền booking, cọc, hạn hoàn booking, giờ xác nhận ráp căn)' })
  txnConfig(@Auth() p: Principal, @Param('id') id: string) {
    return this.tx(p, (tx) => getProjectTxnConfig(tx, uuid.parse(id)));
  }

  @Put('re/projects/:id/txn-config') @RequirePermission('product:manage')
  @ApiDoc({ summary: 'Lưu cấu hình riêng của dự án ({ useDefault: true } để dùng mặc định cửa hàng). Giao dịch đang chạy giữ mốc cũ' })
  saveTxnConfig(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    return this.tx(p, (tx) => saveProjectTxnConfig(tx, p.tenantId, uuid.parse(id), body, actorOf(p)));
  }

  // ---- Ráp căn ----

  @Get('re/unit-queue') @RequirePermission('order:read')
  @ApiDoc({ summary: 'Hàng chờ ráp căn (status=open|ended|all, mine=true). Tên khách chỉ hiện với người xếp hàng và người duyệt', query: QueueFilter })
  queue(@Auth() p: Principal, @Query() q: Record<string, string>) {
    return this.tx(p, (tx) => listUnitQueue(tx, q, accessOf(p), { seeAll: approver(p) }));
  }

  @Post('re/unit-queue') @RequirePermission('unit:hold')
  @ApiDoc({ summary: 'Vào hàng chờ ráp căn khi căn đang có người giữ hoặc giao dịch', body: JoinQueueInput })
  joinQueue(@Auth() p: Principal, @Body() body: unknown) {
    return this.tx(p, (tx) => joinUnitQueue(tx, p.tenantId, body, actorOf(p), { access: accessOf(p) }));
  }

  @Post('re/unit-queue/:id/cancel') @RequirePermission('unit:hold') @HttpCode(200)
  @ApiDoc({ summary: 'Rời hàng chờ (người xếp hàng) hoặc bỏ khỏi hàng chờ (người duyệt); đang tới lượt thì chuyển người kế tiếp' })
  leaveQueue(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    return this.tx(p, (tx) => cancelQueueEntry(tx, p.tenantId, uuid.parse(id), body, actorOf(p), { approver: approver(p) }));
  }

  @Put('re/products/:productId/queue-order') @RequirePermission('unit:approve')
  @ApiDoc({ summary: 'Sắp lại thứ tự người đang chờ của một căn', body: ReorderQueueInput })
  reorder(@Auth() p: Principal, @Param('productId') productId: string, @Body() body: unknown) {
    return this.tx(p, (tx) => reorderUnitQueue(tx, p.tenantId, uuid.parse(productId), body, actorOf(p)));
  }

  // ---- Hợp đồng mẫu ----

  @Get('re/contract-templates') @RequirePermission('order:read')
  @ApiDoc({ summary: 'Mẫu hợp đồng Word và danh sách biến dùng được' })
  async templates(@Auth() p: Principal, @Query('projectId') projectId?: string) {
    const list = await this.tx(p, (tx) => listContractTemplates(tx, { projectId: projectId ? uuid.parse(projectId) : undefined }));
    return { templates: list, variables: CONTRACT_VARIABLES };
  }

  @Get('re/contract-templates/sample') @RequirePermission('order:read')
  @ApiDoc({ summary: 'Tải tệp Word ví dụ cách đặt biến (không phải văn bản pháp lý)' })
  sample() {
    const buf = sampleContractTemplate();
    return new StreamableFile(buf, { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', length: buf.length, disposition: disposition('mau-vi-du-bien-hop-dong.docx') });
  }

  @Post('re/contract-templates') @RequirePermission('product:manage')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_BYTES } }))
  @ApiDoc({ summary: 'Tải mẫu Word .docx (multipart: file, name, projectId, milestone). Báo biến viết sai trước khi lưu' })
  addTemplate(@Auth() p: Principal, @UploadedFile() file: Upload | undefined, @Body() body: Record<string, string>) {
    if (!file?.buffer) throw invalid('Chưa chọn tệp Word');
    const meta = { name: body.name, projectId: body.projectId || null, milestone: body.milestone || null };
    return this.tx(p, (tx) => createContractTemplate(tx, p.tenantId, meta, { fileName: utf8Name(file), data: file.buffer }, actorOf(p), { store: stores.forWrite(), maxBytes: MAX_BYTES }));
  }

  @Put('re/contract-templates/:id') @RequirePermission('product:manage')
  @ApiDoc({ summary: 'Sửa tên, dự án, mốc dùng, bật tắt mẫu', body: ContractTemplateMeta })
  editTemplate(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    return this.tx(p, (tx) => updateContractTemplate(tx, p.tenantId, uuid.parse(id), body, actorOf(p)));
  }
}
