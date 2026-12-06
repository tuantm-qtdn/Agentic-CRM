import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { hasPermission, type Principal } from '@crm/auth';
import {
  CompanyFilter, countPendingDuplicates, deleteCompany, deleteSegment, DuplicateFilter, getCompany, listCompanies, listDuplicates, listMerges, ListQuery, listSegments,
  mergeContacts, MergeInput, autoMergeDuplicates, saveCompany, SaveCompanyInput, saveSegment, SaveSegmentInput, scanDuplicates, undoMerge, dismissDuplicate, contactInScope, notFound,
} from '@crm/domain';
import { accessOf, actorOf, ApiDoc, Auth, PageOf, RequirePermission } from '@crm/nest-common';
import { z } from 'zod';
import { TenantController } from './base.js';
import { listQueryWith, Ok } from './schemas.js';

const ts = z.string().describe('ISO 8601');
const uuid = z.string().uuid();
const CompanyRow = z.object({
  id: uuid, name: z.string(), tax_code: z.string().nullable(), phone: z.string().nullable(), email: z.string().nullable(), address: z.string().nullable(),
  industry: z.string().nullable(), owner_id: uuid.nullable(), owner_name: z.string().nullable(), contact_count: z.number(), created_at: ts, updated_at: ts,
  custom: z.record(z.string(), z.unknown()),
});
const SegmentRow = z.object({ id: uuid, name: z.string(), filter: z.record(z.string(), z.unknown()), shared: z.boolean(), created_by: uuid, created_by_name: z.string().nullable(), created_at: ts, updated_at: ts });
const DuplicateRow = z.object({ id: uuid, reason: z.enum(['phone', 'email', 'name']), score: z.string(), status: z.string(), created_at: ts, a: z.record(z.string(), z.unknown()), b: z.record(z.string(), z.unknown()) });
const MergeRow = z.object({ id: uuid, kept_id: uuid, merged_id: uuid, merged_name: z.string().nullable(), merged_by_name: z.string().nullable(), merged_at: ts, undo_until: ts, undone_at: ts.nullable() });

/** M2: công ty (B2B), phân khúc lưu sẵn, gộp hồ sơ trùng. */
@Controller()
export class CustomersController extends TenantController {
  // ---- Công ty ----
  @Get('companies') @RequirePermission('contact:read')
  @ApiDoc({ summary: 'Danh sách công ty (tìm theo tên, mã số thuế; sắp xếp: name, created_at; cf: lọc trường tùy chỉnh dạng JSON)', query: listQueryWith(CompanyFilter.shape), response: PageOf(CompanyRow) })
  companies(@Auth() p: Principal, @Query() query: Record<string, string>) {
    return this.tx(p, (tx) => listCompanies(tx, ListQuery.parse(query), CompanyFilter.parse(query), accessOf(p)));
  }

  @Get('companies/:id') @RequirePermission('contact:read')
  @ApiDoc({ summary: 'Công ty: người liên hệ, tổng đơn, cơ hội đang mở' })
  company(@Auth() p: Principal, @Param('id') id: string) {
    return this.tx(p, (tx) => getCompany(tx, id, accessOf(p)));
  }

  @Post('companies') @RequirePermission('contact:write')
  @ApiDoc({ summary: 'Tạo công ty', body: SaveCompanyInput })
  createCompany(@Auth() p: Principal, @Body() body: unknown) {
    return this.tx(p, (tx) => saveCompany(tx, p.tenantId, null, SaveCompanyInput.parse(body), actorOf(p), { branchId: p.branchId, access: accessOf(p) }));
  }

  @Patch('companies/:id') @RequirePermission('contact:write')
  @ApiDoc({ summary: 'Sửa công ty', body: SaveCompanyInput })
  updateCompany(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    return this.tx(p, (tx) => saveCompany(tx, p.tenantId, id, SaveCompanyInput.parse(body), actorOf(p), { access: accessOf(p) }));
  }

  @Delete('companies/:id') @RequirePermission('contact:delete')
  @ApiDoc({ summary: 'Xóa công ty (người liên hệ giữ nguyên, bỏ liên kết)', response: Ok })
  async deleteCompany(@Auth() p: Principal, @Param('id') id: string) {
    await this.tx(p, (tx) => deleteCompany(tx, p.tenantId, id, actorOf(p)));
    return { ok: true as const };
  }

  // ---- Phân khúc ----
  @Get('segments') @RequirePermission('contact:read')
  @ApiDoc({ summary: 'Phân khúc dùng chung và của riêng mình', response: z.array(SegmentRow) })
  segments(@Auth() p: Principal) {
    return this.tx(p, (tx) => listSegments(tx, p.userId));
  }

  @Post('segments') @RequirePermission('contact:read')
  @ApiDoc({ summary: 'Lưu bộ lọc thành phân khúc (chia sẻ cả cửa hàng cần segment:manage)', body: SaveSegmentInput })
  createSegment(@Auth() p: Principal, @Body() body: unknown) {
    return this.tx(p, (tx) => saveSegment(tx, p.tenantId, null, SaveSegmentInput.parse(body), actorOf(p), hasPermission(p, 'segment:manage')));
  }

  @Put('segments/:id') @RequirePermission('contact:read')
  @ApiDoc({ summary: 'Sửa phân khúc', body: SaveSegmentInput })
  updateSegment(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    return this.tx(p, (tx) => saveSegment(tx, p.tenantId, id, SaveSegmentInput.parse(body), actorOf(p), hasPermission(p, 'segment:manage')));
  }

  @Delete('segments/:id') @RequirePermission('contact:read')
  @ApiDoc({ summary: 'Xóa phân khúc', response: Ok })
  async deleteSegment(@Auth() p: Principal, @Param('id') id: string) {
    await this.tx(p, (tx) => deleteSegment(tx, p.tenantId, id, actorOf(p), hasPermission(p, 'segment:manage')));
    return { ok: true as const };
  }

  // ---- Gộp trùng ----
  @Get('duplicates') @RequirePermission('contact:merge')
  @ApiDoc({ summary: 'Cặp hồ sơ nghi trùng (pending, merged, dismissed)', query: listQueryWith(DuplicateFilter.shape), response: PageOf(DuplicateRow) })
  duplicates(@Auth() p: Principal, @Query() query: Record<string, string>) {
    return this.tx(p, (tx) => listDuplicates(tx, ListQuery.parse(query), DuplicateFilter.parse(query)));
  }

  @Get('duplicates/count') @RequirePermission('contact:merge')
  @ApiDoc({ summary: 'Số cặp trùng đang chờ xử lý', response: z.object({ pending: z.number() }) })
  async duplicateCount(@Auth() p: Principal) {
    return { pending: await this.tx(p, (tx) => countPendingDuplicates(tx)) };
  }

  @Post('duplicates/scan') @RequirePermission('contact:merge') @HttpCode(200)
  @ApiDoc({ summary: 'Quét ngay cặp trùng của cửa hàng (bình thường chạy hằng đêm); bật tự gộp thì gộp luôn cặp trùng chắc chắn', response: z.object({ found: z.number(), merged: z.number() }) })
  scan(@Auth() p: Principal) {
    return this.tx(p, async (tx) => ({ found: await scanDuplicates(tx), merged: await autoMergeDuplicates(tx, p.tenantId) }));
  }

  @Post('duplicates/:id/dismiss') @RequirePermission('contact:merge') @HttpCode(200)
  @ApiDoc({ summary: 'Đánh dấu không trùng', response: Ok })
  async dismiss(@Auth() p: Principal, @Param('id') id: string) {
    await this.tx(p, (tx) => dismissDuplicate(tx, p.tenantId, id, actorOf(p)));
    return { ok: true as const };
  }

  @Post('merges') @RequirePermission('contact:merge')
  @ApiDoc({ summary: 'Gộp hai hồ sơ khách (hoàn tác được trong 7 ngày)', body: MergeInput })
  merge(@Auth() p: Principal, @Body() body: unknown) {
    return this.tx(p, (tx) => mergeContacts(tx, p.tenantId, MergeInput.parse(body), actorOf(p), accessOf(p)));
  }

  @Post('merges/:id/undo') @RequirePermission('contact:merge') @HttpCode(200)
  @ApiDoc({ summary: 'Hoàn tác một lần gộp', response: z.object({ keptId: uuid, restoredId: uuid }) })
  undo(@Auth() p: Principal, @Param('id') id: string) {
    return this.tx(p, (tx) => undoMerge(tx, p.tenantId, id, actorOf(p), accessOf(p)));
  }

  @Get('contacts/:id/merges') @RequirePermission('contact:read')
  @ApiDoc({ summary: 'Các lần gộp vào hồ sơ này', response: z.array(MergeRow) })
  merges(@Auth() p: Principal, @Param('id') id: string) {
    return this.tx(p, async (tx) => {
      if (!(await contactInScope(tx, id, accessOf(p)))) throw notFound('khách hàng');
      return listMerges(tx, id);
    });
  }
}

