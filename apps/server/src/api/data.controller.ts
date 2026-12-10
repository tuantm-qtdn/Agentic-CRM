import { Body, Controller, Delete, ForbiddenException, Get, Header, Inject, Param, Patch, Post, Query, StreamableFile, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { hasPermission, type Permission, type Principal } from '@crm/auth';
import type { Db } from '@crm/db';
import {
  addAttachment, AttachmentEntities, AuditFilter, hiddenCustomKeys, ContactFilter, contactImportTemplate, CustomEntities, deleteAttachment,
  entityInScope, exportContacts, refTitles, RefEntities, searchRefs, visibleCustomFields, getAttachment, importContacts, invalid, listAttachments, listAuditLogs, ListQuery,
  notFound, readAttachment, logAccess, ImportConsent,
  updateCustomValues, UpdateCustomValuesInput,
} from '@crm/domain';
import { accessOf, actorOf, ApiDoc, Auth, DB, PageOf, RequirePermission } from '@crm/nest-common';
import { z } from 'zod';
import { TenantController } from './base.js';
import { fileStores } from '../files.js';
import { AttachmentRow, AuditRow, CustomFieldRow, ImportResultSchema, listQueryWith, Ok } from './schemas.js';

type Upload = { originalname: string; buffer: Buffer; size: number };

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const MB = 1024 * 1024;
const ATTACHMENT_MAX_BYTES = Number(process.env.ATTACHMENT_MAX_MB ?? 10) * MB;
const stores = fileStores();

/** Quyền đọc/ghi tệp đính kèm theo quyền trên đối tượng cha. */
const ENTITY_PERM: Record<string, [Permission, Permission]> = {
  contact: ['contact:read', 'contact:write'], company: ['contact:read', 'contact:write'], lead: ['lead:read', 'lead:write'],
  deal: ['deal:read', 'deal:write'], order: ['order:read', 'order:write'], task: ['task:read', 'task:write'],
  conversation: ['conversation:read', 'conversation:reply'],
  product: ['order:read', 'product:manage'], ticket: ['ticket:read', 'ticket:write'], appointment: ['task:read', 'task:write'],
  project: ['order:read', 'product:manage'],
  // BĐS 4: giấy tờ giao dịch căn, mẫu hợp đồng
  transaction: ['order:read', 'unit:hold'], contract_template: ['order:read', 'product:manage'],
};

/** Tên tệp trong Content-Disposition: bản ASCII + bản UTF-8 (RFC 5987) cho tên tiếng Việt. */
const disposition = (kind: 'attachment' | 'inline', name: string) =>
  `${kind}; filename="${name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').replace(/[^\x20-\x7e]|["\\]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(name)}`;

const stamp = () => new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 16).replace(/[-:T]/g, '');

const AttachmentQuery = z.object({ entity: z.enum(AttachmentEntities), entityId: z.string().uuid() });

/** K3: công cụ dữ liệu dùng chung: nhập/xuất Excel, lịch sử thay đổi, trường tùy biến, tệp đính kèm. */
@Controller()
export class DataController extends TenantController {
  constructor(@Inject(DB) db: Db) { super(db); }

  // ---- Excel khách hàng ----
  @Get('contacts/export.xlsx') @RequirePermission('contact:export')
  @ApiDoc({ summary: 'Xuất Excel danh sách khách đang lọc (tối đa 50.000 dòng)', query: listQueryWith(ContactFilter.shape) })
  async exportContacts(@Auth() p: Principal, @Query() query: Record<string, string>) {
    const q = ListQuery.parse({ ...query, page: 1 });
    const f = ContactFilter.parse(query);
    const r = await this.tx(p, async (tx) => {
      const out = await exportContacts(tx, q, f, accessOf(p), p.userId);
      // Nhật ký truy cập dữ liệu cá nhân (L11): ai xuất, bộ lọc nào, bao nhiêu dòng
      if (p.kind === 'user') await logAccess(tx, p.tenantId, p.userId, 'export', null, { rows: out.rows, filter: { ...f, q: q.q } });
      return out;
    });
    return new StreamableFile(r.buffer, { type: XLSX, disposition: disposition('attachment', `khach-hang-${stamp()}.xlsx`) });
  }

  @Get('contacts/import-template.xlsx') @RequirePermission('contact:import')
  @ApiDoc({ summary: 'Tải tệp mẫu nhập khách (có cột trường tùy biến và hướng dẫn)' })
  async importTemplate(@Auth() p: Principal) {
    const buf = await this.tx(p, (tx) => contactImportTemplate(tx, accessOf(p)));
    return new StreamableFile(buf, { type: XLSX, disposition: disposition('attachment', 'mau-nhap-khach-hang.xlsx') });
  }

  @Post('contacts/import') @RequirePermission('contact:import')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 5 * MB } }))
  @ApiDoc({ summary: 'Nhập khách từ Excel (multipart: file; consentChannels, consentEvidence nếu khách đã đồng ý nhận tin; leadSource để tạo lead cho từng khách). dryRun=true chỉ kiểm tra, không ghi', query: z.object({ dryRun: z.enum(['true', 'false']).optional() }), response: ImportResultSchema })
  importContacts(@Auth() p: Principal, @UploadedFile() file: Upload | undefined, @Query('dryRun') dryRun?: string, @Body() body?: Record<string, string>) {
    if (!file?.buffer?.length) throw invalid('Chưa chọn tệp Excel');
    if (body?.leadSource && !hasPermission(p, 'lead:write')) throw new ForbiddenException('Không có quyền tạo lead');
    // Trạng thái đồng ý cho cả tệp: không gửi = "Chưa rõ" (không nhắn quảng cáo được)
    const consent = body?.consentChannels ? ImportConsent.parse({ channels: body.consentChannels.split(',').filter(Boolean), evidenceNote: body.consentEvidence ?? '' }) : undefined;
    return this.tx(p, (tx) => importContacts(tx, p.tenantId, file.buffer, actorOf(p), { dryRun: dryRun !== 'false', access: accessOf(p), branchId: p.branchId, consent, leadSource: body?.leadSource ? z.string().trim().min(1).max(30).parse(body.leadSource) : undefined }));
  }

  // ---- Lịch sử thay đổi của một khách ----
  @Get('contacts/:id/history') @RequirePermission('contact:read')
  @ApiDoc({ summary: 'Lịch sử thay đổi hồ sơ khách (từ nhật ký thao tác)', query: listQueryWith({}), response: PageOf(AuditRow) })
  history(@Auth() p: Principal, @Param('id') id: string, @Query() query: Record<string, string>) {
    return this.tx(p, async (tx) => {
      if (!(await entityInScope(tx, 'contact', id, accessOf(p)))) throw notFound('khách hàng');
      return listAuditLogs(tx, ListQuery.parse(query), AuditFilter.parse({ entityId: id }), { hideKeys: await hiddenCustomKeys(tx, accessOf(p)) });
    });
  }

  // ---- Trường tùy biến (đọc: mọi người dùng, để hiện ô nhập) ----
  @Get('custom-fields')
  @ApiDoc({ summary: 'Trường tùy chỉnh người dùng được xem (không gồm trường đã ẩn), kèm cờ editable theo vai trò', query: z.object({ entity: z.enum(CustomEntities).optional() }), response: z.array(CustomFieldRow) })
  customFields(@Auth() p: Principal, @Query('entity') entity?: string) {
    const e = entity ? z.enum(CustomEntities).parse(entity) : undefined;
    return this.tx(p, (tx) => visibleCustomFields(tx, e, accessOf(p)));
  }

  @Patch('custom-fields/values/:entity/:id')
  @ApiDoc({ summary: 'Sửa giá trị trường tùy chỉnh của một bản ghi. Không có quyền sửa đối tượng thì chỉ sửa được trường giao đích danh cho vai trò của mình', body: UpdateCustomValuesInput })
  updateCustomValues(@Auth() p: Principal, @Param('entity') entity: string, @Param('id') id: string, @Body() body: unknown) {
    const e = z.enum(CustomEntities).parse(entity);
    const [read, write] = ENTITY_PERM[e]!;
    if (!hasPermission(p, read)) throw new ForbiddenException('Không có quyền xem loại bản ghi này');
    const access = accessOf(p);
    if (!access) throw new ForbiddenException('Chỉ nhân viên được sửa trường tùy chỉnh ở đây');
    return this.tx(p, (tx) => updateCustomValues(tx, p.tenantId, e, z.string().uuid().parse(id), body, actorOf(p), access, { entityWrite: hasPermission(p, write) }));
  }

  @Get('custom-fields/refs')
  @ApiDoc({ summary: 'Tìm bản ghi để chọn ở ô liên kết (tối đa 20), hoặc lấy tên theo ids', query: z.object({ entity: z.enum([...RefEntities, 'user']), q: z.string().optional(), ids: z.string().optional() }),
    response: z.array(z.object({ id: z.string(), title: z.string(), sub: z.string().nullable().optional() })) })
  async customRefs(@Auth() p: Principal, @Query() query: Record<string, string>) {
    const q = z.object({ entity: z.enum([...RefEntities, 'user']), q: z.string().trim().max(100).optional(), ids: z.string().max(4000).optional() }).parse(query);
    if (q.entity === 'user') {
      // Ô chọn nhân viên: mọi người đăng nhập đều xem được tên đồng nghiệp đang hoạt động
      return this.tx(p, async (tx) => {
        let uq = tx.selectFrom('users').select(['id', 'full_name as title', 'role as sub']).orderBy('full_name').limit(50);
        if (q.ids) uq = uq.where('id', 'in', q.ids.split(',').filter((x) => /^[0-9a-f-]{36}$/i.test(x)).slice(0, 100).concat(['00000000-0000-0000-0000-000000000000']));
        else uq = uq.where('active', '=', true).where('status', '!=', 'invited');
        if (q.q) uq = uq.where('full_name', 'ilike', `%${q.q.replace(/[%_]/g, '')}%`);
        return uq.execute();
      });
    }
    const perm: Record<string, Permission> = { contact: 'contact:read', company: 'contact:read', lead: 'lead:read', deal: 'deal:read', order: 'order:read', product: 'order:read', ticket: 'ticket:read' };
    if (!hasPermission(p, perm[q.entity as keyof typeof perm]!)) throw new ForbiddenException('Không có quyền xem loại bản ghi này');
    return this.tx(p, async (tx) => {
      if (q.ids) { const m = await refTitles(tx, q.entity as (typeof RefEntities)[number], q.ids.split(',').slice(0, 100)); return [...m].map(([id, title]) => ({ id, title })); }
      return searchRefs(tx, q.entity as (typeof RefEntities)[number], q.q ?? '', accessOf(p));
    });
  }

  // ---- Tệp đính kèm ----
  private async checkEntity(p: Principal, entity: string, entityId: string, write: boolean) {
    const perm = ENTITY_PERM[entity]?.[write ? 1 : 0];
    if (!perm || !hasPermission(p, perm)) throw new ForbiddenException('Không có quyền với tệp của đối tượng này');
    const ok = await this.tx(p, (tx) => entityInScope(tx, entity, entityId, accessOf(p)));
    if (!ok) throw notFound('bản ghi');
  }

  @Get('attachments')
  @ApiDoc({ summary: 'Danh sách tệp đính kèm của một bản ghi', query: AttachmentQuery, response: z.array(AttachmentRow) })
  async attachments(@Auth() p: Principal, @Query() query: Record<string, string>) {
    const q = AttachmentQuery.parse(query);
    await this.checkEntity(p, q.entity, q.entityId, false);
    return this.tx(p, (tx) => listAttachments(tx, q.entity, q.entityId));
  }

  @Post('attachments')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: ATTACHMENT_MAX_BYTES } }))
  @ApiDoc({ summary: 'Tải tệp lên (multipart: file, entity, entityId)' })
  async upload(@Auth() p: Principal, @UploadedFile() file: Upload | undefined, @Body() body: unknown) {
    const q = AttachmentQuery.parse(body);
    if (!file?.buffer) throw invalid('Chưa chọn tệp');
    await this.checkEntity(p, q.entity, q.entityId, true);
    // Multer giải mã tên tệp theo latin1; đổi lại UTF-8 để giữ tên tiếng Việt.
    const fileName = Buffer.from(file.originalname, 'latin1').toString('utf8');
    return this.tx(p, (tx) => addAttachment(tx, p.tenantId, { ...q, fileName, data: file.buffer }, actorOf(p), { store: stores.forWrite(), maxBytes: ATTACHMENT_MAX_BYTES }));
  }

  @Get('attachments/:id/download') @Header('X-Content-Type-Options', 'nosniff')
  @ApiDoc({ summary: 'Tải nội dung tệp' })
  async download(@Auth() p: Principal, @Param('id') id: string, @Query('inline') inline?: string) {
    const meta = await this.tx(p, (tx) => getAttachment(tx, id));
    await this.checkEntity(p, meta.entity, meta.entity_id, false);
    const { data } = await this.tx(p, async (tx) => {
      if (p.kind === 'user' && meta.entity === 'contact') await logAccess(tx, p.tenantId, p.userId, 'download', meta.entity_id, { attachmentId: id, fileName: meta.file_name });
      return readAttachment(tx, id, stores.forRead(meta.storage));
    });
    // Chỉ hiển thị trực tiếp ảnh và PDF; loại khác luôn tải về.
    const canInline = inline === '1' && /^(image\/(png|jpeg|webp|gif)|application\/pdf)$/.test(meta.content_type);
    return new StreamableFile(data, { type: meta.content_type, length: data.length, disposition: disposition(canInline ? 'inline' : 'attachment', meta.file_name) });
  }

  @Delete('attachments/:id')
  @ApiDoc({ summary: 'Xóa tệp đính kèm', response: Ok })
  async remove(@Auth() p: Principal, @Param('id') id: string) {
    const meta = await this.tx(p, (tx) => getAttachment(tx, id));
    await this.checkEntity(p, meta.entity, meta.entity_id, true);
    await this.tx(p, (tx) => deleteAttachment(tx, p.tenantId, id, actorOf(p)));
    return { ok: true as const };
  }
}
