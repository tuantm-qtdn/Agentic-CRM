import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Put, Query, StreamableFile, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { hasPermission, type Principal } from '@crm/auth';
import {
  AdjustPricesInput, adjustPrices, AssignUnitsInput, assignUnitsToProject, BlockInput, listUnassignedUnits, boardImportTemplate, createProject, deleteBlock, deleteProject, getPriceVersion, getProject, importBoard, invalid,
  listPriceVersions, listProjects, listUnitStatuses, ProjectFilter, ProjectInput, projectBoard, saveBlock, saveUnitStatuses, SetUnitStatusInput, setUnitStatus, ShareUnitInput, shareUnit,
  UnitStatusDef, UpdateProjectInput, updateProject,
} from '@crm/domain';
import { accessOf, actorOf, ApiDoc, Auth, RequirePermission } from '@crm/nest-common';
import { z } from 'zod';
import { TenantController } from './base.js';

type Upload = { originalname: string; buffer: Buffer; size: number };
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const uuid = z.string().uuid();
/** Chủ và quản lý thấy khách của mọi căn đang giữ */
const seeAll = (p: Principal) => p.role === 'owner' || p.role === 'manager';
const ImportFields = z.object({
  dryRun: z.enum(['true', 'false']).optional(),
  mapping: z.string().max(20_000).optional(),
  headerRow: z.coerce.number().int().min(1).max(50).optional(),
  priceVersionName: z.string().max(100).optional(),
});

/** Gói bất động sản BĐS 2: dự án, block, bảng hàng dạng lưới, trạng thái căn, phiên bản giá, nhập bảng hàng. */
@Controller()
export class ReProjectsController extends TenantController {
  @Get('re/projects') @RequirePermission('order:read')
  @ApiDoc({ summary: 'Danh sách dự án kèm số căn theo pha (còn, giữ chỗ, đã cọc, đã bán) và giá trị hàng còn bán', query: ProjectFilter })
  list(@Auth() p: Principal, @Query() query: Record<string, string>) {
    return this.tx(p, (tx) => listProjects(tx, query));
  }

  @Post('re/projects') @RequirePermission('product:manage')
  @ApiDoc({ summary: 'Thêm dự án', body: ProjectInput })
  create(@Auth() p: Principal, @Body() body: unknown) {
    return this.tx(p, (tx) => createProject(tx, p.tenantId, body, actorOf(p), { access: accessOf(p) }));
  }

  @Get('re/unit-statuses') @RequirePermission('order:read')
  @ApiDoc({ summary: 'Trạng thái căn cấu hình được (tên, màu, pha dùng được, bán được hay không)' })
  statuses(@Auth() p: Principal) {
    return this.tx(p, (tx) => listUnitStatuses(tx));
  }

  @Put('re/unit-statuses') @RequirePermission('product:manage')
  @ApiDoc({ summary: 'Lưu danh sách trạng thái căn (trạng thái mặc định của từng pha luôn có)', body: z.array(UnitStatusDef) })
  saveStatuses(@Auth() p: Principal, @Body() body: unknown) {
    return this.tx(p, (tx) => saveUnitStatuses(tx, p.tenantId, body, actorOf(p)));
  }

  @Get('re/import-template.xlsx') @RequirePermission('product:manage')
  @ApiDoc({ summary: 'Tải tệp mẫu bảng hàng (cột hệ thống và trường căn của cửa hàng)' })
  async template(@Auth() p: Principal) {
    return new StreamableFile(await this.tx(p, (tx) => boardImportTemplate(tx, accessOf(p))), { type: XLSX, disposition: `attachment; filename="mau-bang-hang.xlsx"` });
  }

  @Get('re/projects/:id') @RequirePermission('order:read')
  @ApiDoc({ summary: 'Chi tiết dự án kèm block' })
  get(@Auth() p: Principal, @Param('id') id: string) {
    return this.tx(p, (tx) => getProject(tx, uuid.parse(id), accessOf(p)));
  }

  @Patch('re/projects/:id') @RequirePermission('product:manage')
  @ApiDoc({ summary: 'Sửa dự án', body: UpdateProjectInput })
  update(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    return this.tx(p, (tx) => updateProject(tx, p.tenantId, uuid.parse(id), body, actorOf(p), { access: accessOf(p) }));
  }

  @Delete('re/projects/:id') @RequirePermission('product:manage')
  @ApiDoc({ summary: 'Xoá dự án chưa có căn nào' })
  remove(@Auth() p: Principal, @Param('id') id: string) {
    return this.tx(p, (tx) => deleteProject(tx, p.tenantId, uuid.parse(id), actorOf(p)));
  }

  @Get('re/projects/:id/board') @RequirePermission('order:read')
  @ApiDoc({ summary: 'Bảng hàng dạng lưới: mỗi block một lưới (hàng là tầng, cột là trục căn), trạng thái và giá từ DB' })
  board(@Auth() p: Principal, @Param('id') id: string) {
    return this.tx(p, (tx) => projectBoard(tx, uuid.parse(id), accessOf(p), { seeAll: seeAll(p) }));
  }

  @Post('re/projects/:id/blocks') @RequirePermission('product:manage')
  @ApiDoc({ summary: 'Thêm block hoặc phân khu', body: BlockInput })
  addBlock(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    return this.tx(p, (tx) => saveBlock(tx, p.tenantId, uuid.parse(id), null, body, actorOf(p)));
  }

  @Put('re/projects/:id/blocks/:blockId') @RequirePermission('product:manage')
  @ApiDoc({ summary: 'Sửa block', body: BlockInput })
  editBlock(@Auth() p: Principal, @Param('id') id: string, @Param('blockId') blockId: string, @Body() body: unknown) {
    return this.tx(p, (tx) => saveBlock(tx, p.tenantId, uuid.parse(id), uuid.parse(blockId), body, actorOf(p)));
  }

  @Delete('re/projects/:id/blocks/:blockId') @RequirePermission('product:manage')
  @ApiDoc({ summary: 'Xoá block chưa có căn' })
  removeBlock(@Auth() p: Principal, @Param('id') id: string, @Param('blockId') blockId: string) {
    return this.tx(p, (tx) => deleteBlock(tx, p.tenantId, uuid.parse(id), uuid.parse(blockId), actorOf(p)));
  }

  @Get('re/projects/:id/price-versions') @RequirePermission('order:read')
  @ApiDoc({ summary: 'Các phiên bản giá (đợt mở bán) của dự án, mới nhất trước' })
  versions(@Auth() p: Principal, @Param('id') id: string) {
    return this.tx(p, (tx) => listPriceVersions(tx, uuid.parse(id)));
  }

  @Get('re/projects/:id/price-versions/:versionId') @RequirePermission('order:read')
  @ApiDoc({ summary: 'Chi tiết phiên bản giá: giá cũ, giá mới từng căn, căn giữ giá lúc cọc' })
  version(@Auth() p: Principal, @Param('id') id: string, @Param('versionId') versionId: string) {
    return this.tx(p, (tx) => getPriceVersion(tx, uuid.parse(id), uuid.parse(versionId)));
  }

  @Post('re/projects/:id/price-versions') @RequirePermission('product:manage')
  @ApiDoc({ summary: 'Tạo phiên bản giá bằng cách đổi giá theo % (cả dự án hoặc một block); căn đã cọc giữ giá', body: AdjustPricesInput })
  adjust(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    return this.tx(p, (tx) => adjustPrices(tx, p.tenantId, uuid.parse(id), body, actorOf(p), { access: accessOf(p) }));
  }

  @Post('re/projects/:id/import') @RequirePermission('product:manage') @HttpCode(200)
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 10 * 1024 * 1024 } }))
  @ApiDoc({ summary: 'Nhập bảng hàng Excel của chủ đầu tư (multipart: file, mapping JSON, headerRow, priceVersionName). dryRun=true: xem trước, không ghi', query: z.object({ dryRun: z.enum(['true', 'false']).optional() }) })
  import(@Auth() p: Principal, @Param('id') id: string, @UploadedFile() file: Upload | undefined, @Body() body: Record<string, string>, @Query('dryRun') dryRun?: string) {
    if (!file?.buffer?.length) throw invalid('Chưa chọn tệp Excel');
    const f = ImportFields.parse(body ?? {});
    let mapping: Record<string, string> | undefined;
    if (f.mapping) { try { mapping = JSON.parse(f.mapping); } catch { throw invalid('Khớp cột không hợp lệ'); } }
    return this.tx(p, (tx) => importBoard(tx, p.tenantId, uuid.parse(id), file.buffer, actorOf(p), {
      dryRun: (dryRun ?? f.dryRun) !== 'false', mapping, headerRow: f.headerRow, priceVersionName: f.priceVersionName || undefined, access: accessOf(p), branchId: p.branchId,
    }));
  }

  @Post('products/:id/unit-status') @RequirePermission('unit:hold') @HttpCode(200)
  @ApiDoc({ summary: 'Đặt trạng thái căn bằng tay (null: về tự động). Người đang giữ chỗ chỉ đặt được trạng thái giữ chỗ như Booking', body: SetUnitStatusInput })
  unitStatus(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    return this.tx(p, (tx) => setUnitStatus(tx, p.tenantId, uuid.parse(id), body, actorOf(p), { manage: hasPermission(p, 'product:manage'), access: accessOf(p) }));
  }

  @Get('re/unassigned-units') @RequirePermission('product:manage')
  @ApiDoc({ summary: 'Căn (hàng theo dõi tồn) chưa thuộc dự án nào' })
  unassigned(@Auth() p: Principal) {
    return this.tx(p, (tx) => listUnassignedUnits(tx));
  }

  @Post('re/projects/:id/assign-units') @RequirePermission('product:manage') @HttpCode(200)
  @ApiDoc({ summary: 'Gắn hàng loạt căn có sẵn vào dự án (tuỳ chọn block, lấy tầng từ mã căn)', body: AssignUnitsInput })
  assign(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    return this.tx(p, (tx) => assignUnitsToProject(tx, p.tenantId, uuid.parse(id), body, actorOf(p)));
  }

  @Post('re/units/:id/share') @RequirePermission('order:read') @HttpCode(200)
  @ApiDoc({ summary: 'Soạn tin gửi khách về một căn (giá từ DB); có contactId thì ghi vào lịch sử khách', body: ShareUnitInput })
  share(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    return this.tx(p, (tx) => shareUnit(tx, p.tenantId, uuid.parse(id), body, actorOf(p), { access: accessOf(p) }));
  }
}
