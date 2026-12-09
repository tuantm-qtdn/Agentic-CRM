import type { Actor } from '@crm/contracts';
import { newId, sql, type Tx } from '@crm/db';
import { z } from 'zod';
import { audit, auditable } from './audit';
import { likeEsc } from './contacts';
import { checkCustomFilter, customRedactor, customWhere, CustomFilter, resolveCustom, trustedWrite } from './custom-fields';
import { DomainError, invalid, notFound } from './errors';
import { json } from './json';
import { paginate, type ListQuery, type Page } from './list';
import { industryPack, type IndustryPack } from './industry-packs';
import { removeVietnameseTones } from './phone';
import type { DataAccess } from './scope';
import { DEFAULT_UNIT_STATUSES, normalizeUnitStatuses, UnitStatusDef } from './unit-status';
import { DEFAULT_RE_TXN_SETTINGS, normalizeMilestones, ReTxnSettings, TxnMilestoneDef } from './re-txn-config';

// ===== Cấu hình bán hàng của cửa hàng (Q2, Q4) =====

export const UnitHoldSettings = z.object({
  enabled: z.boolean().default(false),
  /** Thời gian giữ mặc định (giờ) */
  defaultHoldHours: z.number().int().min(1).max(720).default(48),
  /** Số căn một nhân viên được giữ cùng lúc (chủ, quản lý không giới hạn) */
  maxHoldsPerSales: z.number().int().min(1).max(100).default(3),
  /** Hết hạn thì tự trả căn; tắt thì chỉ nhắc, căn vẫn giữ đến khi trả tay */
  autoReleaseOnExpire: z.boolean().default(true),
});

/** BĐS 3: ngưỡng duyệt chiết khấu thêm của sale trên phiếu tính giá (hai cấp) và hạn phiếu */
export const RePricingSettings = z.object({
  /** Chiết khấu thêm của sale (tính theo % giá căn) tới mức này thì không cần duyệt */
  freeExtraPct: z.number().min(0).max(20).default(0.5),
  /** Trên mức miễn duyệt tới mức này thì quản lý duyệt; cao hơn thì chỉ chủ duyệt */
  managerMaxExtraPct: z.number().min(0).max(50).default(2),
  /** Số ngày hiệu lực của phiếu tính giá */
  sheetValidDays: z.number().int().min(1).max(60).default(7),
}).refine((v) => v.managerMaxExtraPct >= v.freeExtraPct, { message: 'Ngưỡng quản lý duyệt phải từ ngưỡng miễn duyệt trở lên', path: ['managerMaxExtraPct'] });
export type RePricingSettings = z.infer<typeof RePricingSettings>;

export const CommerceSettings = z.object({
  /** Q4: mặc định không cho bán khi hết hàng; cửa hàng tự bật */
  allowNegativeStock: z.boolean().default(false),
  /** Q2: giá trong danh mục đã gồm VAT (mặc định, bán lẻ quen niêm yết giá cuối) */
  pricesIncludeVat: z.boolean().default(true),
  /** Tồn có thể bán từ mức này trở xuống thì báo "sắp hết" */
  lowStockThreshold: z.number().int().min(0).max(100_000).default(5),
  /** Số ngày hiệu lực mặc định của báo giá */
  quoteValidDays: z.number().int().min(1).max(365).default(15),
  /** A3: đơn còn nợ quá số ngày này (tính từ lúc xác nhận) thì agent tạo việc nhắc thu tiền */
  debtReminderDays: z.number().int().min(1).max(90).default(3),
  /** A3: báo giá đã gửi còn số ngày này là hết hạn thì agent tạo việc gọi lại khách */
  quoteFollowUpDays: z.number().int().min(1).max(30).default(2),
  /** Điều khoản in cuối báo giá */
  quoteTerms: z.string().max(4000).default('Báo giá có hiệu lực đến ngày ghi trên báo giá. Sau thời hạn này giá có thể thay đổi.'),
  /** Thông tin cửa hàng in trên báo giá, phiếu đơn */
  storeAddress: z.string().max(300).default(''),
  storePhone: z.string().max(30).default(''),
  taxCode: z.string().max(20).default(''),
  /** Số chữ số thập phân của số lượng theo đơn vị tính (khoá viết thường), ví dụ { md: 2, 'm²': 2 }; đơn vị khác dùng 0 */
  quantityDecimals: z.record(z.string().max(30), z.number().int().min(0).max(3)).default({}),
  /** Giữ chỗ hàng tồn 1 (căn, lô) cho một khách có hạn (Q2, gói bất động sản bật sẵn) */
  unitHold: UnitHoldSettings.default({ enabled: false, defaultHoldHours: 48, maxHoldsPerSales: 3, autoReleaseOnExpire: true }),
  /** BĐS 2: trạng thái căn cấu hình được (tên, màu, pha dùng được, bán được hay không) */
  unitStatuses: z.array(UnitStatusDef).max(30).default(DEFAULT_UNIT_STATUSES),
  rePricing: RePricingSettings.default({ freeExtraPct: 0.5, managerMaxExtraPct: 2, sheetValidDays: 7 }),
  /** BĐS 4: mốc giao dịch căn, giấy tờ theo mốc, tiền booking và cọc, ráp căn (mặc định của cửa hàng; dự án đặt riêng được) */
  reTxn: ReTxnSettings.default(DEFAULT_RE_TXN_SETTINGS),
});
export type CommerceSettings = z.infer<typeof CommerceSettings>;

export async function getCommerceSettings(tx: Tx): Promise<CommerceSettings> {
  const t = await tx.selectFrom('tenants').select('commerce_settings').executeTakeFirst();
  const r = CommerceSettings.safeParse(t?.commerce_settings ?? {});
  return r.success ? r.data : CommerceSettings.parse({});
}

export const CommerceSettingsPatch = z.object({
  allowNegativeStock: z.boolean().optional(),
  pricesIncludeVat: z.boolean().optional(),
  lowStockThreshold: z.number().int().min(0).max(100_000).optional(),
  quoteValidDays: z.number().int().min(1).max(365).optional(),
  debtReminderDays: z.number().int().min(1).max(90).optional(),
  quoteFollowUpDays: z.number().int().min(1).max(30).optional(),
  quoteTerms: z.string().trim().max(4000).optional(),
  storeAddress: z.string().trim().max(300).optional(),
  storePhone: z.string().trim().max(30).optional(),
  taxCode: z.string().trim().max(20).optional(),
  quantityDecimals: z.record(z.string().trim().min(1).max(30), z.number().int().min(0).max(3)).optional(),
  // Không dùng .partial() của schema có default: zod 4 điền default cho khoá vắng, ghi đè giá trị đang có
  unitHold: z.object({ enabled: z.boolean(), defaultHoldHours: z.number().int().min(1).max(720), maxHoldsPerSales: z.number().int().min(1).max(100), autoReleaseOnExpire: z.boolean() }).partial().optional(),
  unitStatuses: z.array(UnitStatusDef).min(1).max(30).optional(),
  rePricing: z.object({ freeExtraPct: z.number().min(0).max(20), managerMaxExtraPct: z.number().min(0).max(50), sheetValidDays: z.number().int().min(1).max(60) }).partial().optional(),
  reTxn: z.object({
    milestones: z.array(TxnMilestoneDef).min(2).max(12), bookingVnd: z.number().int().min(0).max(100_000_000_000), depositPct: z.number().min(0).max(100),
    depositVnd: z.number().int().min(0).max(100_000_000_000).nullable(), bookingRefundDays: z.number().int().min(0).max(90), queueConfirmHours: z.number().int().min(1).max(72),
  }).partial().optional(),
});
export async function updateCommerceSettings(tx: Tx, tenantId: string, raw: unknown, actor: Actor) {
  const patch = CommerceSettingsPatch.parse(raw);
  if (patch.quantityDecimals) patch.quantityDecimals = normalizeUnitDecimals(patch.quantityDecimals);
  if (patch.unitStatuses) patch.unitStatuses = normalizeUnitStatuses(patch.unitStatuses);
  if (patch.reTxn?.milestones) patch.reTxn.milestones = normalizeMilestones(patch.reTxn.milestones);
  const cur = await getCommerceSettings(tx);
  const next = CommerceSettings.parse({ ...cur, ...Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)), unitHold: { ...cur.unitHold, ...patch.unitHold }, rePricing: { ...cur.rePricing, ...patch.rePricing }, reTxn: { ...cur.reTxn, ...patch.reTxn } });
  await tx.updateTable('tenants').set({ commerce_settings: json(next) }).where('id', '=', tenantId).execute();
  await audit(tx, tenantId, actor, 'commerce.settings', 'tenant', tenantId, cur, next);
  return next;
}

// ===== Số lượng lẻ theo đơn vị tính =====

const unitKey = (u: string | null | undefined) => (u ?? '').trim().toLowerCase();

/** Chuẩn hoá khoá đơn vị (viết thường, bỏ khoảng trắng), bỏ các đơn vị 0 chữ số vì đó là mặc định */
export function normalizeUnitDecimals(m: Record<string, number>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(m)) if (unitKey(k) && v > 0) out[unitKey(k)] = v;
  return out;
}

export function quantityDecimalsFor(settings: Pick<CommerceSettings, 'quantityDecimals'>, unit: string | null | undefined): number {
  return settings.quantityDecimals[unitKey(unit)] ?? 0;
}

/**
 * Kiểm tra số lượng theo đơn vị tính: đơn vị không cấu hình thì phải là số nguyên;
 * sản phẩm theo dõi tồn kho luôn là số nguyên (tồn kho đếm theo cái).
 */
export function checkQuantity(settings: Pick<CommerceSettings, 'quantityDecimals'>, p: { name: string; unit: string | null; track_stock?: boolean }, quantity: number) {
  const d = p.track_stock ? 0 : quantityDecimalsFor(settings, p.unit);
  if (!(quantity > 0)) throw invalid(`Số lượng "${p.name}" phải lớn hơn 0`);
  const scaled = quantity * 10 ** d;
  if (Math.abs(scaled - Math.round(scaled)) > 1e-6) {
    throw invalid(d === 0
      ? `Số lượng "${p.name}" (${p.unit ?? 'đơn vị'}) phải là số nguyên`
      : `Số lượng "${p.name}" chỉ được tối đa ${d} chữ số thập phân (${p.unit})`);
  }
  return Math.round(scaled) / 10 ** d;
}

// ===== Danh mục sản phẩm =====

export async function listCategories(tx: Tx, includeInactive = false) {
  let qb = tx.selectFrom('product_categories as c')
    .select((eb) => ['c.id', 'c.name', 'c.position', 'c.active',
      eb.selectFrom('products as p').select((e) => e.fn.countAll<string>().as('n')).whereRef('p.category_id', '=', 'c.id').as('product_count')])
    .orderBy('c.position').orderBy('c.name');
  if (!includeInactive) qb = qb.where('c.active', '=', true);
  return (await qb.execute()).map((r) => ({ ...r, product_count: Number(r.product_count ?? 0) }));
}

export const CategoryInput = z.object({
  name: z.string().trim().min(1, 'Nhập tên danh mục').max(80),
  position: z.number().int().min(0).max(10_000).optional(),
  active: z.boolean().optional(),
});
export async function saveCategory(tx: Tx, tenantId: string, id: string | null, raw: unknown, actor: Actor) {
  const input = CategoryInput.parse(raw);
  const dup = await tx.selectFrom('product_categories').select('id').where(sql<boolean>`lower(name) = lower(${input.name})`).executeTakeFirst();
  if (dup && dup.id !== id) throw new DomainError('conflict', `Đã có danh mục "${input.name}"`);
  if (id) {
    const before = await tx.selectFrom('product_categories').selectAll().where('id', '=', id).executeTakeFirst();
    if (!before) throw notFound('danh mục');
    const row = await tx.updateTable('product_categories').set({ name: input.name, ...(input.position !== undefined ? { position: input.position } : {}), ...(input.active !== undefined ? { active: input.active } : {}) })
      .where('id', '=', id).returningAll().executeTakeFirstOrThrow();
    await audit(tx, tenantId, actor, 'product_category.update', 'product_category', id, auditable(before), auditable(row));
    return row;
  }
  const max = await tx.selectFrom('product_categories').select((eb) => eb.fn.max('position').as('m')).executeTakeFirst();
  const row = await tx.insertInto('product_categories').values({ tenant_id: tenantId, id: newId(), name: input.name, position: input.position ?? Number(max?.m ?? -1) + 1, active: input.active ?? true })
    .returningAll().executeTakeFirstOrThrow();
  await audit(tx, tenantId, actor, 'product_category.create', 'product_category', row.id, null, auditable(row));
  return row;
}

/** Xóa danh mục chỉ khi không còn sản phẩm nào; còn sản phẩm thì ẩn danh mục. */
export async function deleteCategory(tx: Tx, tenantId: string, id: string, actor: Actor) {
  const before = await tx.selectFrom('product_categories').selectAll().where('id', '=', id).executeTakeFirst();
  if (!before) throw notFound('danh mục');
  const used = await tx.selectFrom('products').select('id').where('category_id', '=', id).executeTakeFirst();
  if (used) throw new DomainError('conflict', 'Danh mục còn sản phẩm; hãy chuyển sản phẩm sang danh mục khác hoặc ẩn danh mục');
  await tx.deleteFrom('product_categories').where('id', '=', id).execute();
  await audit(tx, tenantId, actor, 'product_category.delete', 'product_category', id, auditable(before), null);
  return { ok: true };
}

// ===== Sản phẩm =====

export const VAT_RATES = [0, 5, 8, 10] as const;
const vat = z.number().int().refine((v) => (VAT_RATES as readonly number[]).includes(v), 'Thuế VAT chỉ được 0, 5, 8 hoặc 10%');
const money = z.number().int('Số tiền phải là số nguyên đồng').min(0).max(1_000_000_000_000);

const ProductFields = {
  sku: z.string().trim().min(1, 'Nhập mã SKU').max(60).regex(/^\S+$/, 'Mã SKU không có dấu cách'),
  name: z.string().trim().min(1, 'Nhập tên sản phẩm').max(200),
  priceVnd: money,
  costVnd: money.nullable(),
  unit: z.string().trim().min(1).max(20),
  vatRate: vat,
  categoryId: z.string().uuid().nullable(),
  imageUrl: z.string().trim().url('Ảnh phải là đường dẫn http(s)').max(1000).regex(/^https?:\/\//, 'Ảnh phải là đường dẫn http(s)').nullable(),
  description: z.string().trim().max(5000).nullable(),
  trackStock: z.boolean(),
  active: z.boolean(),
  /** BĐS 2: căn thuộc dự án, block (phân khu), tầng (dãy) */
  projectId: z.string().uuid().nullable(),
  blockId: z.string().uuid().nullable(),
  floor: z.string().trim().max(10, 'Tầng tối đa 10 ký tự').nullable(),
};
export const CreateProductInput = z.object({
  ...ProductFields,
  costVnd: ProductFields.costVnd.optional(),
  unit: ProductFields.unit.optional(),
  vatRate: ProductFields.vatRate.optional(),
  categoryId: ProductFields.categoryId.optional(),
  imageUrl: ProductFields.imageUrl.optional(),
  description: ProductFields.description.optional(),
  trackStock: ProductFields.trackStock.optional(),
  active: ProductFields.active.optional(),
  projectId: ProductFields.projectId.optional(),
  blockId: ProductFields.blockId.optional(),
  floor: ProductFields.floor.optional(),
  /** Tồn đầu khi tạo, nhập vào kho của chi nhánh người tạo */
  openingStock: z.number().int().min(0).max(10_000_000).optional(),
  /** Trường tùy chỉnh (căn, lô: block, tầng, diện tích...) */
  custom: z.record(z.string(), z.unknown()).optional(),
});
export const UpdateProductInput = z.object(ProductFields).partial().extend({ custom: z.record(z.string(), z.unknown()).optional() });

async function checkSku(tx: Tx, sku: string, exceptId?: string) {
  const dup = await tx.selectFrom('products').select(['id', 'name']).where(sql<boolean>`lower(sku) = lower(${sku})`).executeTakeFirst();
  if (dup && dup.id !== exceptId) throw new DomainError('conflict', `Mã SKU ${sku} đã dùng cho "${dup.name}"`);
}
/** Block phải thuộc dự án; chọn block mà chưa chọn dự án thì lấy dự án của block. */
async function placement(tx: Tx, projectId: string | null | undefined, blockId: string | null | undefined): Promise<{ projectId: string | null; blockId: string | null }> {
  if (blockId) {
    const b = await tx.selectFrom('re_blocks').select(['id', 'project_id']).where('id', '=', blockId).executeTakeFirst();
    if (!b) throw notFound('block');
    if (projectId && projectId !== b.project_id) throw invalid('Block không thuộc dự án đã chọn');
    return { projectId: b.project_id, blockId: b.id };
  }
  if (projectId && !(await tx.selectFrom('re_projects').select('id').where('id', '=', projectId).executeTakeFirst())) throw notFound('dự án');
  return { projectId: projectId ?? null, blockId: null };
}
async function checkCategory(tx: Tx, id: string | null | undefined) {
  if (!id) return;
  const c = await tx.selectFrom('product_categories').select('id').where('id', '=', id).executeTakeFirst();
  if (!c) throw notFound('danh mục');
}

/** Kho mặc định: chi nhánh đầu tiên của cửa hàng (mỗi cửa hàng luôn có ít nhất một chi nhánh). */
export async function defaultBranchId(tx: Tx): Promise<string> {
  const b = await tx.selectFrom('branches').select('id').orderBy('created_at').orderBy('id').executeTakeFirst();
  if (b) return b.id;
  // Cửa hàng cũ chưa có chi nhánh: tạo "Cửa hàng chính" làm kho mặc định
  const t = await tx.selectFrom('tenants').select('id').executeTakeFirstOrThrow();
  const id = newId();
  await tx.insertInto('branches').values({ tenant_id: t.id, id, name: 'Cửa hàng chính' }).execute();
  return id;
}
async function resolveBranch(tx: Tx, branchId?: string | null) {
  if (!branchId) return defaultBranchId(tx);
  const b = await tx.selectFrom('branches').select('id').where('id', '=', branchId).executeTakeFirst();
  if (!b) throw notFound('chi nhánh');
  return b.id;
}

export async function createProduct(tx: Tx, tenantId: string, raw: unknown, actor: Actor, opts: { branchId?: string | null; access?: DataAccess } = {}) {
  const input = CreateProductInput.parse(raw);
  await checkSku(tx, input.sku);
  await checkCategory(tx, input.categoryId);
  const place = await placement(tx, input.projectId, input.blockId);
  const custom = await resolveCustom(tx, 'product', input.custom, {}, { creating: true, checkRequired: !!opts.access && actor.type === 'user', access: opts.access, trusted: trustedWrite(actor, opts.access) });
  const id = newId();
  const row = await tx.insertInto('products').values({
    tenant_id: tenantId, id, sku: input.sku, name: input.name, price_vnd: input.priceVnd, cost_vnd: input.costVnd ?? null, unit: input.unit ?? 'cái',
    vat_rate: input.vatRate ?? 0, category_id: input.categoryId ?? null, image_url: input.imageUrl ?? null, description: input.description ?? null,
    track_stock: input.trackStock ?? true, active: input.active ?? true, stock: 0, custom: json(custom),
    project_id: place.projectId, block_id: place.blockId, floor: input.floor || null,
  }).returningAll().executeTakeFirstOrThrow();
  await audit(tx, tenantId, actor, 'product.create', 'product', id, null, auditable(row));
  if (input.openingStock && row.track_stock) {
    await receiveStock(tx, tenantId, { productId: id, branchId: opts.branchId ?? null, quantity: input.openingStock, reason: 'Tồn đầu khi tạo sản phẩm' }, actor, 'opening');
  }
  return getProduct(tx, id, { showCost: true, access: opts.access });
}

export async function updateProduct(tx: Tx, tenantId: string, id: string, raw: unknown, actor: Actor, opts: { access?: DataAccess } = {}) {
  const input = UpdateProductInput.parse(raw);
  const before = await tx.selectFrom('products').selectAll().where('id', '=', id).executeTakeFirst();
  if (!before) throw notFound('sản phẩm');
  if (input.sku !== undefined) await checkSku(tx, input.sku, id);
  if (input.categoryId !== undefined) await checkCategory(tx, input.categoryId);
  if (input.trackStock === false && before.track_stock) {
    const held = await tx.selectFrom('stock_levels').select((eb) => eb.fn.sum<string>('reserved').as('r')).where('product_id', '=', id).executeTakeFirst();
    if (Number(held?.r ?? 0) > 0) throw new DomainError('conflict', 'Sản phẩm đang được giữ cho đơn, chưa thể chuyển sang không quản tồn');
  }
  const set: Record<string, unknown> = {};
  const map: [keyof typeof input, string][] = [['sku', 'sku'], ['name', 'name'], ['priceVnd', 'price_vnd'], ['costVnd', 'cost_vnd'], ['unit', 'unit'], ['vatRate', 'vat_rate'],
    ['categoryId', 'category_id'], ['imageUrl', 'image_url'], ['description', 'description'], ['trackStock', 'track_stock'], ['active', 'active']];
  for (const [k, col] of map) if (input[k] !== undefined) set[col] = input[k];
  if (input.projectId !== undefined || input.blockId !== undefined) {
    // Đổi dự án mà không nói block thì bỏ block cũ (block thuộc dự án cũ)
    const blockId = input.blockId !== undefined ? input.blockId : input.projectId !== undefined && input.projectId !== before.project_id ? null : before.block_id;
    const place = await placement(tx, input.projectId !== undefined ? input.projectId : before.project_id, blockId);
    set.project_id = place.projectId; set.block_id = place.blockId;
  }
  if (input.floor !== undefined) set.floor = input.floor || null;
  if (input.custom !== undefined) set.custom = json(await resolveCustom(tx, 'product', input.custom, (before.custom ?? {}) as Record<string, unknown>, { access: opts.access, recordId: id, trusted: trustedWrite(actor, opts.access) }));
  if (!Object.keys(set).length) return getProduct(tx, id, { showCost: true, access: opts.access });
  const row = await tx.updateTable('products').set({ ...set, updated_at: sql`now()` }).where('id', '=', id).returningAll().executeTakeFirstOrThrow();
  await audit(tx, tenantId, actor, 'product.update', 'product', id, auditable(before), auditable(row));
  return getProduct(tx, id, { showCost: true, access: opts.access });
}

export const ProductFilter = z.object({
  categoryId: z.string().uuid().optional(),
  /** active (mặc định): đang bán; inactive: ngừng bán; all */
  status: z.enum(['active', 'inactive', 'all']).optional(),
  /** out: hết hàng; low: sắp hết; in: còn hàng (theo tồn có thể bán) */
  stock: z.enum(['out', 'low', 'in']).optional(),
  branchId: z.string().uuid().optional(),
  /** Trang căn (BĐS): available còn trống, held đang giữ chỗ, deposited đã cọc, sold đã bán */
  unitState: z.enum(['available', 'held', 'deposited', 'sold']).optional(),
  /** BĐS 2: căn của một dự án, một block */
  projectId: z.string().uuid().optional(),
  blockId: z.string().uuid().optional(),
  /** Lọc theo trường tùy chỉnh (JSON): {"huong":"Đông Nam","so_phong_ngu":["2","3"]} */
  cf: CustomFilter,
});

export type ProductView = NonNullable<IndustryPack['productView']>;
/** Cách hiện trang sản phẩm theo gói ngành của cửa hàng (null: trang hàng hóa thường) */
export async function productView(tx: Tx): Promise<ProductView | null> {
  const t = await tx.selectFrom('tenants').select('industry').executeTakeFirst();
  return industryPack(t?.industry).productView ?? null;
}
/** Thuộc tính căn theo cấu hình gói ngành: dự án, block, tầng, trường tùy chỉnh, tên danh mục hoặc phần tách từ mô tả */
export function unitAttributes(view: ProductView, r: { category_name?: string | null; description?: string | null; project_name?: string | null; block_name?: string | null; floor?: string | null; custom?: unknown }) {
  const custom = (r.custom ?? {}) as Record<string, unknown>;
  return Object.fromEntries(view.attributes.map((a) => {
    // Căn chưa gán dự án (dữ liệu cũ) thì lấy tên danh mục như trước
    if (a.from === 'project') return [a.key, r.project_name ?? r.category_name ?? null];
    if (a.from === 'block') return [a.key, r.block_name ?? null];
    if (a.from === 'floor') return [a.key, r.floor ?? null];
    if (a.from === 'custom') {
      const v = a.field ? custom[a.field] : undefined;
      if (v === undefined || v === null || v === '') return [a.key, null];
      return [a.key, Array.isArray(v) ? v.join(', ') : typeof v === 'number' ? `${new Intl.NumberFormat('vi-VN').format(v)}${a.suffix ?? ''}` : `${String(v)}${a.suffix ?? ''}`];
    }
    if (a.from === 'category') return [a.key, r.category_name ?? null];
    const m = a.pattern && r.description ? r.description.match(new RegExp(a.pattern, 'iu')) : null;
    return [a.key, m ? (m[1] ?? m[0]).trim() : null];
  }));
}
/** Trạng thái căn tính trong SQL (giống unitStates): hết tồn là đã bán, tồn bị đơn giữ là đã cọc, có giữ chỗ là đang giữ */
const unitStateSql = sql<string>`case when coalesce(lv.on_hand, 0) <= 0 then 'sold' when coalesce(lv.on_hand, 0) - coalesce(lv.reserved, 0) <= 0 then 'deposited'
  when exists (select 1 from unit_holds h where h.tenant_id = products.tenant_id and h.product_id = products.id and h.status = 'active') then 'held' else 'available' end`;

/** Tồn gộp theo sản phẩm (một chi nhánh hoặc cả cửa hàng). */
function levelsSub(tx: Tx, branchId?: string) {
  let q = tx.selectFrom('stock_levels').select(['product_id', sql<number>`sum(on_hand)::int`.as('on_hand'), sql<number>`sum(reserved)::int`.as('reserved')]).groupBy('product_id');
  if (branchId) q = q.where('branch_id', '=', branchId);
  return q.as('lv');
}

export async function listProducts(tx: Tx, query: ListQuery, f: z.infer<typeof ProductFilter>, opts: { showCost?: boolean; access?: DataAccess } = {}): Promise<Page<Record<string, unknown>>> {
  const s = await getCommerceSettings(tx);
  const available = sql<number>`coalesce(lv.on_hand, 0) - coalesce(lv.reserved, 0)`;
  let qb = tx.selectFrom('products').leftJoin('product_categories as c', 'c.id', 'products.category_id').leftJoin(levelsSub(tx, f.branchId), 'lv.product_id', 'products.id')
    .leftJoin('re_projects as pj', 'pj.id', 'products.project_id').leftJoin('re_blocks as bl', 'bl.id', 'products.block_id')
    .select(['products.id', 'products.sku', 'products.name', 'products.unit', 'products.price_vnd', 'products.vat_rate', 'products.track_stock', 'products.active', 'products.image_url',
      'products.category_id', 'c.name as category_name', 'products.updated_at', 'products.description', 'products.custom',
      'products.project_id', 'pj.name as project_name', 'products.block_id', 'bl.name as block_name', 'products.floor', 'products.unit_status',
      sql<number>`coalesce(lv.on_hand, 0)`.as('on_hand'), sql<number>`coalesce(lv.reserved, 0)`.as('reserved'), available.as('available')]);
  if (opts.showCost) qb = qb.select('products.cost_vnd');
  const status = f.status ?? 'active';
  if (status !== 'all') qb = qb.where('products.active', '=', status === 'active');
  if (f.categoryId) qb = qb.where('products.category_id', '=', f.categoryId);
  if (f.projectId) qb = qb.where('products.project_id', '=', f.projectId);
  if (f.blockId) qb = qb.where('products.block_id', '=', f.blockId);
  if (f.stock) {
    qb = qb.where('products.track_stock', '=', true);
    if (f.stock === 'out') qb = qb.where(available, '<=', 0);
    if (f.stock === 'low') qb = qb.where(available, '>', 0).where(available, '<=', s.lowStockThreshold);
    if (f.stock === 'in') qb = qb.where(available, '>', 0);
  }
  if (f.unitState) qb = qb.where('products.track_stock', '=', true).where(unitStateSql, '=', f.unitState);
  if (f.cf) qb = qb.where(customWhere('products', await checkCustomFilter(tx, 'product', f.cf, opts.access)));
  if (query.q) qb = qb.where(productSearch(query.q));
  const view = await productView(tx);
  const redact = await customRedactor(tx, 'product', opts.access);
  const page = await paginate<Record<string, unknown>>(qb, query, {
    name: 'products.name', sku: 'products.sku', price_vnd: 'products.price_vnd', available: 'available', updated_at: 'products.updated_at',
  }, { defaultSort: 'name:asc', tiebreak: 'products.id' });
  return { ...page, items: page.items.map((r) => ({ ...redact(r), stock_state: stockState(r, s), ...(view ? { attrs: unitAttributes(view, r as never) } : {}) })) };
}

function stockState(r: Record<string, any>, s: CommerceSettings): 'untracked' | 'out' | 'low' | 'in' {
  if (!r.track_stock) return 'untracked';
  const a = Number(r.available ?? 0);
  return a <= 0 ? 'out' : a <= s.lowStockThreshold ? 'low' : 'in';
}

function productSearch(q: string) {
  const plain = `%${likeEsc(removeVietnameseTones(q).toLowerCase())}%`;
  return (eb: any) => eb.or([eb('products.name_plain', 'like', plain), eb(sql`lower(products.sku)`, 'like', `%${likeEsc(q.toLowerCase())}%`)]);
}

/** Số đếm cho các nút lọc nhanh của trang Sản phẩm, kèm danh sách kho (chi nhánh). */
export async function productCounts(tx: Tx, branchId?: string) {
  const s = await getCommerceSettings(tx);
  const available = sql<number>`coalesce(lv.on_hand, 0) - coalesce(lv.reserved, 0)`;
  const r = await tx.selectFrom('products').leftJoin(levelsSub(tx, branchId), 'lv.product_id', 'products.id').where('products.active', '=', true)
    .select([
      sql<number>`count(*)::int`.as('active'),
      sql<number>`count(*) FILTER (WHERE products.track_stock AND ${available} <= 0)::int`.as('out'),
      sql<number>`count(*) FILTER (WHERE products.track_stock AND ${available} > 0 AND ${available} <= ${s.lowStockThreshold})::int`.as('low'),
    ]).executeTakeFirst();
  const inactive = await tx.selectFrom('products').select(sql<number>`count(*)::int`.as('n')).where('active', '=', false).executeTakeFirst();
  // Kho = chi nhánh: trả kèm danh sách để lọc tồn theo chi nhánh
  const branches = await tx.selectFrom('branches').select(['id', 'name']).orderBy('created_at').orderBy('id').execute();
  // Trang căn: đếm theo trạng thái căn thay cho sắp hết, hết hàng
  const view = await productView(tx);
  const units = view ? Object.fromEntries((await tx.selectFrom('products').leftJoin(levelsSub(tx, branchId), 'lv.product_id', 'products.id')
    .where('products.active', '=', true).where('products.track_stock', '=', true)
    .select([unitStateSql.as('state'), sql<number>`count(*)::int`.as('n')]).groupBy(sql`1`).execute()).map((x) => [x.state, x.n])) as Record<string, number> : undefined;
  return { active: r?.active ?? 0, out: r?.out ?? 0, low: r?.low ?? 0, inactive: inactive?.n ?? 0, lowStockThreshold: s.lowStockThreshold, branches, view, units };
}

export async function getProduct(tx: Tx, id: string, opts: { showCost?: boolean; access?: DataAccess } = {}) {
  const p = await tx.selectFrom('products').leftJoin('product_categories as c', 'c.id', 'products.category_id')
    .leftJoin('re_projects as pj', 'pj.id', 'products.project_id').leftJoin('re_blocks as bl', 'bl.id', 'products.block_id')
    .selectAll('products').select(['c.name as category_name', 'pj.name as project_name', 'bl.name as block_name'])
    .where('products.id', '=', id).executeTakeFirst();
  if (!p) throw notFound('sản phẩm');
  const s = await getCommerceSettings(tx);
  const levels = await tx.selectFrom('branches as b').leftJoin('stock_levels as l', (j) => j.onRef('l.branch_id', '=', 'b.id').on('l.product_id', '=', id))
    .select(['b.id as branch_id', 'b.name as branch_name', sql<number>`coalesce(l.on_hand, 0)`.as('on_hand'), sql<number>`coalesce(l.reserved, 0)`.as('reserved')])
    .orderBy('b.created_at').orderBy('b.id').execute();
  const onHand = levels.reduce((a, l) => a + Number(l.on_hand), 0);
  const reserved = levels.reduce((a, l) => a + Number(l.reserved), 0);
  const { cost_vnd, name_plain: _np, tenant_id: _t, ...rest } = p;
  const base = { ...(await customRedactor(tx, 'product', opts.access))(rest), ...(opts.showCost ? { cost_vnd } : {}), price_vnd: Number(p.price_vnd), on_hand: onHand, reserved, available: onHand - reserved };
  return { ...base, stock_state: stockState(base, s), levels: levels.map((l) => ({ ...l, available: Number(l.on_hand) - Number(l.reserved) })) };
}

/** Lịch sử nhập xuất của một sản phẩm, mới nhất trước. */
export async function listStockMovements(tx: Tx, productId: string, query: ListQuery, f: { branchId?: string } = {}) {
  let qb = tx.selectFrom('stock_movements as m').innerJoin('branches as b', 'b.id', 'm.branch_id')
    .leftJoin('users as u', (j) => j.on('m.actor_type', '=', 'user').on(sql`u.id::text`, '=', sql.ref('m.actor_id')))
    .leftJoin('orders as o', 'o.id', 'm.order_id')
    .select(['m.id', 'm.kind', 'm.on_hand_delta', 'm.reserved_delta', 'm.on_hand_after', 'm.unit_cost_vnd', 'm.reason', 'm.order_id', 'o.code as order_code',
      'm.actor_type', 'u.full_name as actor_name', 'm.created_at', 'm.branch_id', 'b.name as branch_name'])
    .where('m.product_id', '=', productId);
  if (f.branchId) qb = qb.where('m.branch_id', '=', f.branchId);
  return paginate(qb, query, { created_at: 'm.created_at' }, { defaultSort: 'created_at:desc', tiebreak: 'm.id' });
}

// ===== Tồn kho =====

/** Khóa dòng tồn (tạo nếu chưa có) để hai thao tác cùng lúc không làm sai số. */
async function lockLevel(tx: Tx, tenantId: string, productId: string, branchId: string) {
  await tx.insertInto('stock_levels').values({ tenant_id: tenantId, product_id: productId, branch_id: branchId, on_hand: 0, reserved: 0 })
    .onConflict((oc) => oc.columns(['tenant_id', 'product_id', 'branch_id']).doNothing()).execute();
  return tx.selectFrom('stock_levels').selectAll().where('product_id', '=', productId).where('branch_id', '=', branchId).forUpdate().executeTakeFirstOrThrow();
}

/** Ghi thay đổi tồn: cập nhật dòng tồn, số tổng ở products.stock, và một dòng lịch sử. */
async function applyMovement(tx: Tx, tenantId: string, m: {
  productId: string; branchId: string; kind: 'opening' | 'receive' | 'adjust' | 'reserve' | 'release' | 'ship' | 'return';
  onHandDelta: number; reservedDelta: number; unitCostVnd?: number | null; reason?: string | null; orderId?: string | null;
}, actor: Actor) {
  const lv = await lockLevel(tx, tenantId, m.productId, m.branchId);
  const onHand = Number(lv.on_hand) + m.onHandDelta;
  const reserved = Number(lv.reserved) + m.reservedDelta;
  if (reserved < 0) throw new DomainError('conflict', 'Số lượng nhả ra vượt số đang giữ');
  await tx.updateTable('stock_levels').set({ on_hand: onHand, reserved, updated_at: sql`now()` })
    .where('product_id', '=', m.productId).where('branch_id', '=', m.branchId).execute();
  if (m.onHandDelta) await tx.updateTable('products').set({ stock: sql`stock + ${m.onHandDelta}`, updated_at: sql`now()` }).where('id', '=', m.productId).execute();
  await tx.insertInto('stock_movements').values({
    tenant_id: tenantId, id: newId(), product_id: m.productId, branch_id: m.branchId, kind: m.kind, on_hand_delta: m.onHandDelta, reserved_delta: m.reservedDelta,
    on_hand_after: onHand, unit_cost_vnd: m.unitCostVnd ?? null, reason: m.reason ?? null, order_id: m.orderId ?? null, actor_type: actor.type, actor_id: actor.id ?? null,
  }).execute();
  return { onHand, reserved, available: onHand - reserved };
}

async function trackedProduct(tx: Tx, productId: string) {
  const p = await tx.selectFrom('products').select(['id', 'name', 'track_stock']).where('id', '=', productId).executeTakeFirst();
  if (!p) throw notFound('sản phẩm');
  if (!p.track_stock) throw invalid(`"${p.name}" là sản phẩm không quản tồn`);
  return p;
}

export const ReceiveStockInput = z.object({
  productId: z.string().uuid(),
  branchId: z.string().uuid().nullable().optional(),
  quantity: z.number().int().min(1, 'Số lượng nhập phải lớn hơn 0').max(10_000_000),
  unitCostVnd: money.nullable().optional(),
  reason: z.string().trim().max(500).nullable().optional(),
});
/** Nhập kho: cộng tồn thực của một chi nhánh. */
export async function receiveStock(tx: Tx, tenantId: string, raw: unknown, actor: Actor, kind: 'receive' | 'opening' = 'receive') {
  const input = ReceiveStockInput.parse(raw);
  await trackedProduct(tx, input.productId);
  const branchId = await resolveBranch(tx, input.branchId);
  const r = await applyMovement(tx, tenantId, { productId: input.productId, branchId, kind, onHandDelta: input.quantity, reservedDelta: 0, unitCostVnd: input.unitCostVnd, reason: input.reason || 'Nhập kho' }, actor);
  await audit(tx, tenantId, actor, 'stock.receive', 'product', input.productId, null, { branchId, quantity: input.quantity, unitCostVnd: input.unitCostVnd ?? null, onHand: r.onHand });
  return r;
}

export const AdjustStockInput = z.object({
  productId: z.string().uuid(),
  branchId: z.string().uuid().nullable().optional(),
  /** Số đếm thực tế sau kiểm kho */
  countedQuantity: z.number().int().min(0).max(10_000_000),
  reason: z.string().trim().min(3, 'Ghi lý do điều chỉnh (ví dụ: kiểm kho, hàng hỏng)').max(500),
});
/** Điều chỉnh tồn về số đếm thực tế, bắt buộc có lý do. */
export async function adjustStock(tx: Tx, tenantId: string, raw: unknown, actor: Actor) {
  const input = AdjustStockInput.parse(raw);
  await trackedProduct(tx, input.productId);
  const branchId = await resolveBranch(tx, input.branchId);
  const lv = await lockLevel(tx, tenantId, input.productId, branchId);
  const delta = input.countedQuantity - Number(lv.on_hand);
  if (delta === 0) return { onHand: Number(lv.on_hand), reserved: Number(lv.reserved), available: Number(lv.on_hand) - Number(lv.reserved), unchanged: true };
  const r = await applyMovement(tx, tenantId, { productId: input.productId, branchId, kind: 'adjust', onHandDelta: delta, reservedDelta: 0, reason: input.reason }, actor);
  await audit(tx, tenantId, actor, 'stock.adjust', 'product', input.productId, { branchId, onHand: Number(lv.on_hand) }, { branchId, onHand: r.onHand, reason: input.reason });
  return { ...r, unchanged: false };
}

/** Tìm nhanh cho ô chọn sản phẩm và agent: chỉ hàng đang bán, kèm tồn có thể bán. */
export async function pickProducts(tx: Tx, q: { query?: string; branchId?: string | null; limit?: number }) {
  const s = await getCommerceSettings(tx);
  let qb = tx.selectFrom('products').leftJoin(levelsSub(tx, q.branchId ?? undefined), 'lv.product_id', 'products.id').where('products.active', '=', true)
    .select(['products.id', 'products.sku', 'products.name', 'products.unit', 'products.price_vnd', 'products.vat_rate', 'products.track_stock', 'products.image_url',
      sql<number>`coalesce(lv.on_hand, 0) - coalesce(lv.reserved, 0)`.as('available')])
    .orderBy('products.name').limit(Math.min(q.limit ?? 50, 200));
  if (q.query) qb = qb.where(productSearch(q.query));
  return (await qb.execute()).map((r) => ({
    id: r.id, sku: r.sku, name: r.name, unit: r.unit, priceVnd: Number(r.price_vnd), vatRate: r.vat_rate, trackStock: r.track_stock, imageUrl: r.image_url,
    // `stock` giữ tên cũ cho màn hình và agent đã dùng: số có thể bán
    stock: r.track_stock ? Number(r.available) : null, available: r.track_stock ? Number(r.available) : null,
    canSell: !r.track_stock || s.allowNegativeStock || Number(r.available) > 0,
  }));
}

/**
 * Tồn theo đơn hàng (L04): giữ khi xác nhận, nhả khi về nháp hoặc hủy, xuất khi giao, nhập lại khi hủy lúc đang giao.
 * Chỉ dòng có quản tồn; thiếu hàng khi giữ thì báo đủ các sản phẩm thiếu (trừ khi cửa hàng cho bán âm).
 */
export async function stockForOrder(tx: Tx, tenantId: string, p: {
  orderId: string | null; orderCode: string; branchId: string; kind: 'reserve' | 'release' | 'ship' | 'return';
  lines: { productId: string; name: string; quantity: number; trackStock: boolean }[];
  /** Lý do ghi lịch sử kho (mặc định "Đơn <mã>"); BĐS 4 dùng "Giao dịch <mã>" */
  reason?: string;
}, actor: Actor) {
  const lines = new Map<string, { name: string; quantity: number }>();
  for (const l of p.lines) {
    if (!l.trackStock) continue;
    const cur = lines.get(l.productId);
    lines.set(l.productId, { name: l.name, quantity: (cur?.quantity ?? 0) + l.quantity });
  }
  if (!lines.size) return;
  // Khóa theo thứ tự product_id để hai đơn cùng lúc không khóa chéo nhau
  const ids = [...lines.keys()].sort();
  if (p.kind === 'reserve') {
    const s = await getCommerceSettings(tx);
    const short: string[] = [];
    for (const id of ids) {
      const lv = await lockLevel(tx, tenantId, id, p.branchId);
      const available = Number(lv.on_hand) - Number(lv.reserved);
      const need = lines.get(id)!;
      if (!s.allowNegativeStock && available < need.quantity) short.push(`${need.name} (cần ${need.quantity}, còn ${Math.max(available, 0)})`);
    }
    if (short.length) throw new DomainError('conflict', `Kho không đủ hàng: ${short.join('; ')}`);
  }
  const reason = p.reason ?? `Đơn ${p.orderCode}`;
  for (const id of ids) {
    const q = lines.get(id)!.quantity;
    const delta = p.kind === 'reserve' ? { on: 0, res: q } : p.kind === 'release' ? { on: 0, res: -q } : p.kind === 'ship' ? { on: -q, res: -q } : { on: q, res: 0 };
    await applyMovement(tx, tenantId, { productId: id, branchId: p.branchId, kind: p.kind, onHandDelta: delta.on, reservedDelta: delta.res, reason, orderId: p.orderId }, actor);
  }
}
