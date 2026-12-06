import { BadRequestException, Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Put, Query, StreamableFile, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { hasPermission, type Principal } from '@crm/auth';
import {
  AdjustStockInput, adjustStock, CategoryInput, CommerceSettingsPatch, CreateProductInput, createProduct, deleteCategory, getCommerceSettings, getProduct,
  importProducts, invalid, listCategories, ListQuery, listProducts, listStockMovements, pickProducts, productCounts, ProductFilter, productImportTemplate,
  ReceiveStockInput, receiveStock, saveCategory, updateCommerceSettings, UpdateProductInput, updateProduct,
} from '@crm/domain';
import { accessOf, actorOf, ApiDoc, Auth, PageOf, RequirePermission } from '@crm/nest-common';
import { z } from 'zod';
import { TenantController } from './base.js';
import { ImportResultSchema, listQueryWith, ProductRow } from './schemas.js';

type Upload = { originalname: string; buffer: Buffer; size: number };
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const uuid = z.string().uuid();
const BranchQuery = z.object({ branchId: uuid.optional() });
const PickerQuery = z.object({ q: z.string().trim().max(200).optional(), branchId: uuid.optional(), limit: z.coerce.number().int().min(1).max(200).optional() });

/** M5: sản phẩm, danh mục, tồn kho theo chi nhánh, cấu hình bán hàng. Giá vốn chỉ trả cho người có quyền quản lý sản phẩm. */
@Controller()
export class ProductsController extends TenantController {
  @Get('products') @RequirePermission('order:read')
  @ApiDoc({ summary: 'Danh sách sản phẩm (sắp xếp: name, sku, price_vnd, available, updated_at). status=active|inactive|all; stock=out|low|in; branchId: tồn của một chi nhánh', query: listQueryWith(ProductFilter.shape), response: PageOf(ProductRow) })
  list(@Auth() p: Principal, @Query() query: Record<string, string>) {
    return this.tx(p, (tx) => listProducts(tx, ListQuery.parse(query), ProductFilter.parse(query), { showCost: hasPermission(p, 'product:manage'), access: accessOf(p) }));
  }

  @Get('products/counts') @RequirePermission('order:read')
  @ApiDoc({ summary: 'Số sản phẩm đang bán, hết hàng, sắp hết, ngừng bán', query: BranchQuery })
  counts(@Auth() p: Principal, @Query() query: Record<string, string>) {
    return this.tx(p, (tx) => productCounts(tx, BranchQuery.parse(query).branchId));
  }

  @Get('products/picker') @RequirePermission('order:read')
  @ApiDoc({ summary: 'Tìm nhanh sản phẩm đang bán cho ô chọn (kèm tồn có thể bán; stock = null là không quản tồn)', query: PickerQuery })
  picker(@Auth() p: Principal, @Query() query: Record<string, string>) {
    const q = PickerQuery.parse(query);
    return this.tx(p, (tx) => pickProducts(tx, { query: q.q, branchId: q.branchId, limit: q.limit }));
  }

  @Get('products/import-template.xlsx') @RequirePermission('product:manage')
  @ApiDoc({ summary: 'Tải tệp mẫu nhập sản phẩm' })
  async template(@Auth() p: Principal) {
    return new StreamableFile(await this.tx(p, (tx) => productImportTemplate(tx, accessOf(p))), { type: XLSX, disposition: `attachment; filename="mau-nhap-san-pham.xlsx"` });
  }

  @Post('products/import') @RequirePermission('product:manage')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 5 * 1024 * 1024 } }))
  @ApiDoc({ summary: 'Nhập sản phẩm từ Excel theo mã SKU (multipart: file). dryRun=true chỉ kiểm tra, không ghi', query: z.object({ dryRun: z.enum(['true', 'false']).optional() }), response: ImportResultSchema })
  import(@Auth() p: Principal, @UploadedFile() file: Upload | undefined, @Query('dryRun') dryRun?: string) {
    if (!file?.buffer?.length) throw invalid('Chưa chọn tệp Excel');
    return this.tx(p, (tx) => importProducts(tx, p.tenantId, file.buffer, actorOf(p), { dryRun: dryRun !== 'false', branchId: p.branchId, access: accessOf(p) }));
  }

  @Post('products') @RequirePermission('product:manage')
  @ApiDoc({ summary: 'Thêm sản phẩm (openingStock: tồn đầu nhập vào kho chi nhánh của người tạo)', body: CreateProductInput })
  create(@Auth() p: Principal, @Body() body: unknown) {
    return this.tx(p, (tx) => createProduct(tx, p.tenantId, body, actorOf(p), { branchId: p.branchId, access: accessOf(p) }));
  }

  @Get('products/:id') @RequirePermission('order:read')
  @ApiDoc({ summary: 'Chi tiết sản phẩm, tồn theo từng chi nhánh' })
  get(@Auth() p: Principal, @Param('id') id: string) {
    return this.tx(p, (tx) => getProduct(tx, uuid.parse(id), { showCost: hasPermission(p, 'product:manage'), access: accessOf(p) }));
  }

  @Patch('products/:id') @RequirePermission('product:manage')
  @ApiDoc({ summary: 'Sửa sản phẩm (gửi trường muốn đổi). Tồn kho đổi qua nhập kho hoặc điều chỉnh', body: UpdateProductInput })
  update(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    return this.tx(p, (tx) => updateProduct(tx, p.tenantId, uuid.parse(id), body, actorOf(p), { access: accessOf(p) }));
  }

  @Get('products/:id/movements') @RequirePermission('order:read')
  @ApiDoc({ summary: 'Lịch sử nhập xuất của sản phẩm, mới nhất trước', query: listQueryWith(BranchQuery.shape) })
  movements(@Auth() p: Principal, @Param('id') id: string, @Query() query: Record<string, string>) {
    return this.tx(p, (tx) => listStockMovements(tx, uuid.parse(id), ListQuery.parse(query), BranchQuery.parse(query)));
  }

  @Post('stock/receive') @RequirePermission('product:manage') @HttpCode(200)
  @ApiDoc({ summary: 'Nhập kho vào một chi nhánh (bỏ trống chi nhánh = kho mặc định)', body: ReceiveStockInput })
  receive(@Auth() p: Principal, @Body() body: unknown) {
    return this.tx(p, (tx) => receiveStock(tx, p.tenantId, body, actorOf(p)));
  }

  @Post('stock/adjust') @RequirePermission('product:manage') @HttpCode(200)
  @ApiDoc({ summary: 'Điều chỉnh tồn về số đếm thực tế (bắt buộc lý do)', body: AdjustStockInput })
  adjust(@Auth() p: Principal, @Body() body: unknown) {
    return this.tx(p, (tx) => adjustStock(tx, p.tenantId, body, actorOf(p)));
  }

  // ---- Danh mục ----
  @Get('product-categories') @RequirePermission('order:read')
  @ApiDoc({ summary: 'Danh mục sản phẩm (all=true: gồm cả danh mục đã ẩn)', query: z.object({ all: z.enum(['true', 'false']).optional() }) })
  categories(@Auth() p: Principal, @Query('all') all?: string) {
    return this.tx(p, (tx) => listCategories(tx, all === 'true'));
  }

  @Post('product-categories') @RequirePermission('product:manage')
  @ApiDoc({ summary: 'Thêm danh mục', body: CategoryInput })
  createCategory(@Auth() p: Principal, @Body() body: unknown) {
    return this.tx(p, (tx) => saveCategory(tx, p.tenantId, null, body, actorOf(p)));
  }

  @Put('product-categories/:id') @RequirePermission('product:manage')
  @ApiDoc({ summary: 'Sửa, ẩn hoặc hiện danh mục', body: CategoryInput })
  updateCategory(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    return this.tx(p, (tx) => saveCategory(tx, p.tenantId, uuid.parse(id), body, actorOf(p)));
  }

  @Delete('product-categories/:id') @RequirePermission('product:manage')
  @ApiDoc({ summary: 'Xóa danh mục không còn sản phẩm' })
  removeCategory(@Auth() p: Principal, @Param('id') id: string) {
    return this.tx(p, (tx) => deleteCategory(tx, p.tenantId, uuid.parse(id), actorOf(p)));
  }

  // ---- Cấu hình bán hàng ----
  @Get('commerce/settings') @RequirePermission('order:read')
  @ApiDoc({ summary: 'Cấu hình đơn hàng, kho của cửa hàng' })
  settings(@Auth() p: Principal) { return this.tx(p, (tx) => getCommerceSettings(tx)); }

  @Patch('commerce/settings') @RequirePermission('settings:manage')
  @ApiDoc({ summary: 'Sửa cấu hình đơn hàng, kho (gửi phần muốn đổi)', body: CommerceSettingsPatch })
  patchSettings(@Auth() p: Principal, @Body() body: unknown) {
    if (!body || typeof body !== 'object') throw new BadRequestException('Thiếu dữ liệu');
    return this.tx(p, (tx) => updateCommerceSettings(tx, p.tenantId, body, actorOf(p)));
  }
}
