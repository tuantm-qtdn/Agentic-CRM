import ExcelJS from 'exceljs';
import type { Actor } from '@crm/contracts';
import { newId, sql, type Tx } from '@crm/db';
import { z } from 'zod';
import { audit, auditable } from './audit';
import { customRedactor, listCustomFields, resolveCustom, trustedWrite, type CustomFieldDef } from './custom-fields';
import { DomainError, invalid, notFound } from './errors';
import { cellToCustom, cellValue, importable, IMPORT_MAX_ROWS, intOf, norm, styleHeader, toBuffer } from './import-export';
import { json } from './json';
import { createProduct, getCommerceSettings, updateCommerceSettings, updateProduct } from './products';
import { contactScope, type DataAccess } from './scope';
import { addTimeline } from './contacts';
import { unitStates } from './unit-holds';
import { effectiveUnitStatus, isSystemUnitStatus, normalizeUnitStatuses, SYSTEM_UNIT_STATUS, UnitStatusDef, UNIT_PHASE_LABEL, type UnitPhase } from './unit-status';

/**
 * Gói bất động sản BĐS 2 (đặc tả B1): dự án là đối tượng riêng, có block hoặc phân khu, block có tầng.
 * Căn, lô vẫn là sản phẩm (giá, tồn 1, giữ chỗ, đơn) gắn dự án, block, tầng; thông tin căn là trường tùy chỉnh của gói.
 * Bảng hàng dạng lưới, trạng thái căn cấu hình được, nhập bảng hàng từ Excel của chủ đầu tư, phiên bản giá theo đợt mở bán.
 */

export const PROPERTY_TYPES = ['apartment', 'land', 'townhouse', 'shophouse', 'villa', 'mixed'] as const;
export const PROPERTY_TYPE_LABEL: Record<(typeof PROPERTY_TYPES)[number], string> = {
  apartment: 'Căn hộ', land: 'Đất nền', townhouse: 'Nhà phố', shophouse: 'Shophouse', villa: 'Biệt thự', mixed: 'Hỗn hợp',
};
export const PROJECT_STATUSES = ['upcoming', 'selling', 'closed'] as const;
export const PROJECT_STATUS_LABEL: Record<(typeof PROJECT_STATUSES)[number], string> = { upcoming: 'Sắp mở bán', selling: 'Đang bán', closed: 'Đã đóng' };

/** Các khoản cấu thành tổng giá (trường tùy chỉnh của gói): đổi giá theo % thì các khoản này đổi theo cùng tỉ lệ */
const PRICE_PART_KEYS = ['gia_truoc_vat', 'tien_vat', 'phi_bao_tri'] as const;

const nullableText = (max: number) => z.string().trim().max(max).nullish().transform((v) => v || null);
export const ProjectInput = z.object({
  code: z.string().trim().min(1, 'Nhập mã dự án').max(20).regex(/^[A-Za-z0-9_-]+$/, 'Mã dự án chỉ gồm chữ không dấu, số, gạch ngang, ví dụ SG'),
  name: z.string().trim().min(1, 'Nhập tên dự án').max(200),
  developer: nullableText(200),
  location: nullableText(300),
  propertyType: z.enum(PROPERTY_TYPES).default('apartment'),
  legalStatus: nullableText(500),
  progress: nullableText(500),
  handoverDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Ngày dạng YYYY-MM-DD').nullish().transform((v) => v || null),
  brokerFeePct: z.number().min(0, 'Phí môi giới từ 0 đến 100%').max(100, 'Phí môi giới từ 0 đến 100%').nullish().transform((v) => v ?? null),
  salesPolicy: nullableText(5000),
  description: nullableText(5000),
  status: z.enum(PROJECT_STATUSES).default('selling'),
  custom: z.record(z.string(), z.unknown()).optional(),
});
export const UpdateProjectInput = ProjectInput.partial();

const projectRow = (r: Record<string, any>) => ({
  id: r.id as string, code: r.code as string, name: r.name as string, developer: r.developer, location: r.location, property_type: r.property_type,
  legal_status: r.legal_status, progress: r.progress, handover_date: r.handover_date, broker_fee_pct: r.broker_fee_pct === null ? null : Number(r.broker_fee_pct),
  sales_policy: r.sales_policy, description: r.description, status: r.status, custom: r.custom ?? {}, created_at: r.created_at, updated_at: r.updated_at,
});

async function checkProjectUnique(tx: Tx, code: string | undefined, name: string | undefined, exceptId?: string) {
  if (code) {
    const d = await tx.selectFrom('re_projects').select(['id', 'name']).where(sql<boolean>`lower(code) = lower(${code})`).executeTakeFirst();
    if (d && d.id !== exceptId) throw new DomainError('conflict', `Mã dự án ${code} đã dùng cho "${d.name}"`);
  }
  if (name) {
    const d = await tx.selectFrom('re_projects').select('id').where(sql<boolean>`lower(name) = lower(${name})`).executeTakeFirst();
    if (d && d.id !== exceptId) throw new DomainError('conflict', `Đã có dự án "${name}"`);
  }
}

export async function createProject(tx: Tx, tenantId: string, raw: unknown, actor: Actor, opts: { access?: DataAccess } = {}) {
  const v = ProjectInput.parse(raw);
  await checkProjectUnique(tx, v.code, v.name);
  const custom = await resolveCustom(tx, 'project', v.custom, {}, { creating: true, checkRequired: !!opts.access && actor.type === 'user', access: opts.access, trusted: trustedWrite(actor, opts.access) });
  const row = await tx.insertInto('re_projects').values({
    tenant_id: tenantId, id: newId(), code: v.code.toUpperCase(), name: v.name, developer: v.developer, location: v.location, property_type: v.propertyType,
    legal_status: v.legalStatus, progress: v.progress, handover_date: v.handoverDate, broker_fee_pct: v.brokerFeePct, sales_policy: v.salesPolicy,
    description: v.description, status: v.status, custom: json(custom), created_by: actor.type === 'user' ? actor.id : null,
  }).returningAll().executeTakeFirstOrThrow();
  await audit(tx, tenantId, actor, 'project.create', 're_projects', row.id, null, auditable(row));
  return getProject(tx, row.id, opts.access);
}

export async function updateProject(tx: Tx, tenantId: string, id: string, raw: unknown, actor: Actor, opts: { access?: DataAccess } = {}) {
  const v = UpdateProjectInput.parse(raw);
  const before = await tx.selectFrom('re_projects').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
  if (!before) throw notFound('dự án');
  await checkProjectUnique(tx, v.code, v.name, id);
  const set: Record<string, unknown> = {};
  const map: [keyof typeof v, string][] = [['name', 'name'], ['developer', 'developer'], ['location', 'location'], ['propertyType', 'property_type'],
    ['legalStatus', 'legal_status'], ['progress', 'progress'], ['handoverDate', 'handover_date'], ['brokerFeePct', 'broker_fee_pct'], ['salesPolicy', 'sales_policy'],
    ['description', 'description'], ['status', 'status']];
  // partial() của zod vẫn chạy default/transform cho khoá vắng mặt: chỉ lấy khoá client thật sự gửi
  const sent = new Set(Object.keys((raw ?? {}) as object));
  for (const [k, col] of map) if (sent.has(k)) set[col] = v[k];
  if (sent.has('code') && v.code) set.code = v.code.toUpperCase();
  if (v.custom !== undefined) set.custom = json(await resolveCustom(tx, 'project', v.custom, (before.custom ?? {}) as Record<string, unknown>, { access: opts.access, recordId: id, trusted: trustedWrite(actor, opts.access) }));
  if (!Object.keys(set).length) return getProject(tx, id, opts.access);
  const row = await tx.updateTable('re_projects').set({ ...set, updated_at: new Date() }).where('id', '=', id).returningAll().executeTakeFirstOrThrow();
  await audit(tx, tenantId, actor, 'project.update', 're_projects', id, auditable(before), auditable(row));
  return getProject(tx, id, opts.access);
}

/** Xoá dự án chỉ khi chưa có căn nào; có căn thì chuyển trạng thái "Đã đóng". */
export async function deleteProject(tx: Tx, tenantId: string, id: string, actor: Actor) {
  const before = await tx.selectFrom('re_projects').selectAll().where('id', '=', id).executeTakeFirst();
  if (!before) throw notFound('dự án');
  const n = await tx.selectFrom('products').select(sql<number>`count(*)::int`.as('n')).where('project_id', '=', id).executeTakeFirstOrThrow();
  if (n.n > 0) throw new DomainError('conflict', `Dự án còn ${n.n} căn; hãy chuyển trạng thái dự án sang "Đã đóng" thay vì xoá`);
  await tx.deleteFrom('re_blocks').where('project_id', '=', id).execute();
  await tx.deleteFrom('re_price_items').where('version_id', 'in', tx.selectFrom('re_price_versions').select('id').where('project_id', '=', id)).execute();
  await tx.deleteFrom('re_price_versions').where('project_id', '=', id).execute();
  await tx.deleteFrom('re_projects').where('id', '=', id).execute();
  await audit(tx, tenantId, actor, 'project.delete', 're_projects', id, auditable(before), null);
  return { ok: true };
}

/** Đếm căn theo pha (còn, đang giữ, đã cọc, đã bán) và giá trị còn lại theo dự án, trong SQL giống listProducts */
const phaseSql = sql<UnitPhase>`case when coalesce(lv.on_hand, 0) <= 0 then 'sold' when coalesce(lv.on_hand, 0) - coalesce(lv.reserved, 0) <= 0 then 'deposited'
  when exists (select 1 from unit_holds h where h.tenant_id = p.tenant_id and h.product_id = p.id and h.status = 'active') then 'held' else 'open' end`;
function levels(tx: Tx) {
  return tx.selectFrom('stock_levels').select(['product_id', sql<number>`sum(on_hand)::int`.as('on_hand'), sql<number>`sum(reserved)::int`.as('reserved')]).groupBy('product_id').as('lv');
}

export const ProjectFilter = z.object({ status: z.enum([...PROJECT_STATUSES, 'all']).optional(), q: z.string().trim().max(100).optional() });

/** Danh sách dự án kèm số căn theo pha và giá trị hàng còn bán được (căn còn, không bị khoá). */
export async function listProjects(tx: Tx, raw: unknown = {}) {
  const f = ProjectFilter.parse(raw ?? {});
  let q = tx.selectFrom('re_projects').selectAll().orderBy('name');
  if (f.status && f.status !== 'all') q = q.where('status', '=', f.status);
  if (f.q) q = q.where((eb) => eb.or([eb('name', 'ilike', `%${f.q}%`), eb('code', 'ilike', `%${f.q}%`)]));
  const rows = await q.execute();
  const statuses = (await getCommerceSettings(tx)).unitStatuses;
  const blocked = statuses.filter((s) => s.phases.includes('open') && !s.sellable).map((s) => s.key);
  const stats = rows.length ? await tx.selectFrom('products as p').leftJoin(levels(tx), 'lv.product_id', 'p.id')
    .select(['p.project_id', phaseSql.as('phase'), sql<number>`count(*)::int`.as('n'),
      sql<string>`coalesce(sum(p.price_vnd) filter (where p.unit_status is null or not (p.unit_status = any(${blocked}::text[]))), 0)`.as('value')])
    .where('p.project_id', 'in', rows.map((r) => r.id)).where('p.active', '=', true).groupBy(['p.project_id', sql`2`]).execute() : [];
  const blocks = rows.length ? await tx.selectFrom('re_blocks').select(['project_id', sql<number>`count(*)::int`.as('n')]).where('project_id', 'in', rows.map((r) => r.id)).groupBy('project_id').execute() : [];
  return rows.map((r) => {
    const mine = stats.filter((x) => x.project_id === r.id);
    const by = Object.fromEntries((['open', 'held', 'deposited', 'sold'] as UnitPhase[]).map((ph) => [ph, mine.find((x) => x.phase === ph)?.n ?? 0])) as Record<UnitPhase, number>;
    return {
      ...projectRow(r), units: mine.reduce((a, x) => a + x.n, 0), byPhase: by,
      availableValueVnd: Number(mine.find((x) => x.phase === 'open')?.value ?? 0), blocks: blocks.find((b) => b.project_id === r.id)?.n ?? 0,
    };
  });
}

export async function getProject(tx: Tx, id: string, access?: DataAccess) {
  const r = await tx.selectFrom('re_projects').selectAll().where('id', '=', id).executeTakeFirst();
  if (!r) throw notFound('dự án');
  const blocks = await listBlocks(tx, id);
  return (await customRedactor(tx, 'project', access))({ ...projectRow(r), blocks });
}

// ---------- Block, phân khu ----------

export const BlockInput = z.object({
  name: z.string().trim().min(1, 'Nhập tên block').max(40),
  kind: z.enum(['block', 'zone']).default('block'),
  floors: z.number().int().min(1, 'Số tầng từ 1 đến 200').max(200, 'Số tầng từ 1 đến 200').nullish().transform((v) => v ?? null),
  position: z.number().int().min(0).max(1000).optional(),
  note: nullableText(300),
});

export async function listBlocks(tx: Tx, projectId: string) {
  const rows = await tx.selectFrom('re_blocks as b')
    .select((eb) => ['b.id', 'b.name', 'b.kind', 'b.floors', 'b.position', 'b.note',
      eb.selectFrom('products as p').select(sql<number>`count(*)::int`.as('n')).whereRef('p.block_id', '=', 'b.id').as('units')])
    .where('b.project_id', '=', projectId).orderBy('b.position').orderBy('b.name').execute();
  return rows.map((b) => ({ ...b, units: Number(b.units ?? 0) }));
}

export async function saveBlock(tx: Tx, tenantId: string, projectId: string, id: string | null, raw: unknown, actor: Actor) {
  const v = BlockInput.parse(raw);
  if (!(await tx.selectFrom('re_projects').select('id').where('id', '=', projectId).executeTakeFirst())) throw notFound('dự án');
  const dup = await tx.selectFrom('re_blocks').select('id').where('project_id', '=', projectId).where(sql<boolean>`lower(name) = lower(${v.name})`).executeTakeFirst();
  if (dup && dup.id !== id) throw new DomainError('conflict', `Dự án đã có block "${v.name}"`);
  if (id) {
    const before = await tx.selectFrom('re_blocks').selectAll().where('id', '=', id).where('project_id', '=', projectId).executeTakeFirst();
    if (!before) throw notFound('block');
    const row = await tx.updateTable('re_blocks').set({ name: v.name, kind: v.kind, floors: v.floors, note: v.note, ...(v.position !== undefined ? { position: v.position } : {}) })
      .where('id', '=', id).returningAll().executeTakeFirstOrThrow();
    await audit(tx, tenantId, actor, 'project.block_update', 're_blocks', id, auditable(before), auditable(row));
    return row;
  }
  const max = await tx.selectFrom('re_blocks').select((eb) => eb.fn.max('position').as('m')).where('project_id', '=', projectId).executeTakeFirst();
  const row = await tx.insertInto('re_blocks').values({
    tenant_id: tenantId, id: newId(), project_id: projectId, name: v.name, kind: v.kind, floors: v.floors, note: v.note, position: v.position ?? Number(max?.m ?? -1) + 1,
  }).returningAll().executeTakeFirstOrThrow();
  await audit(tx, tenantId, actor, 'project.block_create', 're_blocks', row.id, null, auditable(row));
  return row;
}

export async function deleteBlock(tx: Tx, tenantId: string, projectId: string, id: string, actor: Actor) {
  const before = await tx.selectFrom('re_blocks').selectAll().where('id', '=', id).where('project_id', '=', projectId).executeTakeFirst();
  if (!before) throw notFound('block');
  const n = await tx.selectFrom('products').select(sql<number>`count(*)::int`.as('n')).where('block_id', '=', id).executeTakeFirstOrThrow();
  if (n.n > 0) throw new DomainError('conflict', `Block ${before.name} còn ${n.n} căn; chuyển căn sang block khác trước khi xoá`);
  await tx.deleteFrom('re_blocks').where('id', '=', id).execute();
  await audit(tx, tenantId, actor, 'project.block_delete', 're_blocks', id, auditable(before), null);
  return { ok: true };
}

// ---------- Gắn hàng loạt căn có sẵn vào dự án (L8: cửa hàng cũ lên gói v3) ----------

export const AssignUnitsInput = z.object({
  productIds: z.array(z.string().uuid()).min(1, 'Chọn ít nhất một căn').max(2000),
  blockId: z.string().uuid().nullish(),
  /** Lấy tầng từ mã căn khi căn chưa có tầng (vd A-1203 → tầng 12) */
  floorFromSku: z.boolean().optional(),
});

/** Đoán tầng từ phần đuôi mã căn: 4 chữ số → 2 số đầu, 3 chữ số → số đầu ("1203" → "12", "905" → "9"). */
export function floorFromSku(sku: string): string | null {
  const tail = sku.split(/[-_/\s.]/).pop() ?? sku;
  const m = tail.match(/^(\d{3,4})[A-Za-z]?$/);
  if (!m) return null;
  const d = m[1]!;
  return String(Number(d.slice(0, d.length - 2)));
}

/** Căn (hàng theo dõi tồn) chưa thuộc dự án nào, để chọn gắn vào dự án */
export async function listUnassignedUnits(tx: Tx) {
  return tx.selectFrom('products').select(['id', 'sku', 'name', 'floor', 'price_vnd'])
    .where('project_id', 'is', null).where('track_stock', '=', true).where('active', '=', true).orderBy('sku').limit(2000).execute()
    .then((r) => r.map((x) => ({ ...x, price_vnd: Number(x.price_vnd) })));
}

export async function assignUnitsToProject(tx: Tx, tenantId: string, projectId: string, raw: unknown, actor: Actor) {
  const v = AssignUnitsInput.parse(raw);
  const project = await tx.selectFrom('re_projects').select(['id', 'name']).where('id', '=', projectId).executeTakeFirst();
  if (!project) throw notFound('dự án');
  if (v.blockId && !(await tx.selectFrom('re_blocks').select('id').where('id', '=', v.blockId).where('project_id', '=', projectId).executeTakeFirst())) throw notFound('block');
  const rows = await tx.selectFrom('products').select(['id', 'sku', 'floor', 'project_id']).where('id', 'in', v.productIds).forUpdate().execute();
  if (rows.length !== new Set(v.productIds).size) throw notFound('căn');
  const other = rows.find((r) => r.project_id && r.project_id !== projectId);
  if (other) throw new DomainError('conflict', `Căn ${other.sku} đang thuộc dự án khác`);
  let floors = 0;
  for (const r of rows) {
    const floor = r.floor ?? (v.floorFromSku ? floorFromSku(r.sku) : null);
    if (floor && !r.floor) floors++;
    await tx.updateTable('products').set({ project_id: projectId, ...(v.blockId ? { block_id: v.blockId } : {}), floor, updated_at: new Date() }).where('id', '=', r.id).execute();
  }
  await audit(tx, tenantId, actor, 'project.assign_units', 're_projects', projectId, null, { count: rows.length, blockId: v.blockId ?? null });
  return { assigned: rows.length, floorsSet: floors };
}

// ---------- Trạng thái căn cấu hình được ----------

export async function listUnitStatuses(tx: Tx) {
  return (await getCommerceSettings(tx)).unitStatuses.map((s) => ({ ...s, system: isSystemUnitStatus(s.key) }));
}

/** Lưu danh sách trạng thái căn. Không bỏ được trạng thái đang có căn dùng, không đổi pha làm căn đang dùng mất hiệu lực. */
export async function saveUnitStatuses(tx: Tx, tenantId: string, raw: unknown, actor: Actor) {
  const list = normalizeUnitStatuses(z.array(UnitStatusDef).min(1).max(30).parse(raw));
  const used = await tx.selectFrom('products').select(['unit_status', sql<number>`count(*)::int`.as('n')]).where('unit_status', 'is not', null).groupBy('unit_status').execute();
  for (const u of used) {
    if (!list.some((s) => s.key === u.unit_status)) {
      const cur = (await getCommerceSettings(tx)).unitStatuses.find((s) => s.key === u.unit_status);
      throw invalid(`Trạng thái "${cur?.label ?? u.unit_status}" đang dùng cho ${u.n} căn; đổi trạng thái các căn đó trước khi bỏ`);
    }
  }
  await updateCommerceSettings(tx, tenantId, { unitStatuses: list }, actor);
  return listUnitStatuses(tx);
}

export const SetUnitStatusInput = z.object({ status: z.string().regex(/^[a-z][a-z0-9_]{0,29}$/).nullable() });

/**
 * Đặt trạng thái căn bằng tay. Trạng thái phải dùng được ở pha hiện tại của căn (ví dụ căn đã cọc chỉ chuyển được
 * sang Đã ký HĐMB). Người quản lý sản phẩm đặt mọi trạng thái; người đang giữ chỗ đặt được trạng thái của pha giữ chỗ (Booking).
 * null: bỏ trạng thái tay, về trạng thái tự động.
 */
export async function setUnitStatus(tx: Tx, tenantId: string, productId: string, raw: unknown, actor: Actor, opts: { manage: boolean; access?: DataAccess }) {
  const { status } = SetUnitStatusInput.parse(raw);
  const p = await tx.selectFrom('products').select(['id', 'name', 'unit_status', 'track_stock']).where('id', '=', productId).forUpdate().executeTakeFirst();
  if (!p) throw notFound('căn');
  if (!p.track_stock) throw invalid(`${p.name} không theo dõi tồn kho, không có trạng thái căn`);
  const info = (await unitStates(tx, [productId], opts.access, { seeAll: opts.manage })).get(productId)!;
  const list = (await getCommerceSettings(tx)).unitStatuses;
  const target = status ? list.find((s) => s.key === status) : undefined;
  if (status && !target) throw invalid('Không có trạng thái này trong cấu hình trạng thái căn');
  if (target && !target.phases.includes(info.phase)) {
    const ok = list.filter((s) => s.phases.includes(info.phase)).map((s) => s.label).join(', ');
    throw invalid(`${p.name} đang ở pha "${UNIT_PHASE_LABEL[info.phase]}", chỉ chuyển được sang: ${ok}`);
  }
  if (!opts.manage) {
    const holder = info.phase === 'held' && actor.type === 'user' && info.hold?.heldBy === actor.id;
    const heldOnly = (s?: UnitStatusDef) => !s || (s.phases.length === 1 && s.phases[0] === 'held');
    if (!holder || !heldOnly(target) || !heldOnly(list.find((s) => s.key === p.unit_status))) {
      throw new DomainError('forbidden', 'Chỉ người quản lý sản phẩm đổi được trạng thái căn; người đang giữ chỗ chỉ đổi được trạng thái giữ chỗ (ví dụ Booking)');
    }
  }
  // Trạng thái mặc định của pha thì lưu là trống (tự động)
  const next = target && target.key !== SYSTEM_UNIT_STATUS[info.phase] ? target.key : null;
  if (next === p.unit_status) return (await unitStates(tx, [productId], opts.access, { seeAll: opts.manage })).get(productId)!;
  await tx.updateTable('products').set({ unit_status: next, updated_at: new Date() }).where('id', '=', productId).execute();
  const before = effectiveUnitStatus(list, info.phase, p.unit_status);
  const after = effectiveUnitStatus(list, info.phase, next);
  await audit(tx, tenantId, actor, 'unit.status', 'product', productId, { status: before.key, label: before.label }, { status: after.key, label: after.label });
  return (await unitStates(tx, [productId], opts.access, { seeAll: opts.manage })).get(productId)!;
}

// ---------- Bảng hàng dạng lưới ----------

/** Sắp tầng: phần số trước (12 < 12A < 13), tầng chữ (G, PH) theo chữ. */
export function floorSortKey(f: string | null): [number, string] {
  if (!f) return [-1, ''];
  const m = f.match(/\d+/);
  return [m ? Number(m[0]) : 10_000, f.toUpperCase()];
}
const cmpFloor = (a: string | null, b: string | null) => { const x = floorSortKey(a), y = floorSortKey(b); return x[0] - y[0] || x[1].localeCompare(y[1]); };
const cmpNatural = (a: string, b: string) => a.localeCompare(b, 'vi', { numeric: true, sensitivity: 'base' });

/**
 * Trục căn (cột của lưới): phần mã căn sau số tầng, để căn 01 các tầng thẳng hàng. Ví dụ SG-A-1203 tầng 12 → "03",
 * A-12.05 → "05". Không tách được thì dùng cả mã căn.
 */
export function unitStack(sku: string, floor: string | null): string {
  const tail = sku.split(/[-_/\s]/).pop() ?? sku;
  if (floor) {
    const digits = floor.match(/\d+/)?.[0];
    const cands = [...new Set([floor, digits, digits?.padStart(2, '0')].filter(Boolean) as string[])].sort((a, b) => b.length - a.length);
    const up = tail.toUpperCase();
    // Ưu tiên số tầng ở đầu phần đuôi mã (0303 → tầng 03, trục 03); chỉ khi không khớp đầu mới tìm từ cuối.
    for (const f of cands) {
      if (up.startsWith(f.toUpperCase()) && f.length < tail.length) return tail.slice(f.length).replace(/^[.\-_]/, '') || tail;
    }
    for (const f of cands) {
      const i = up.lastIndexOf(f.toUpperCase());
      if (i >= 0 && i + f.length < tail.length) return tail.slice(i + f.length).replace(/^[.\-_]/, '') || tail;
    }
  }
  return tail;
}

/**
 * Bảng hàng của một dự án: mỗi block một lưới (hàng là tầng, cao xuống thấp; cột là trục căn), trạng thái theo cấu hình.
 * Giá lấy từ DB. Trường tùy chỉnh đã che theo quyền người xem. Lọc (loại căn, hướng, khoảng giá) làm ở giao diện.
 */
export async function projectBoard(tx: Tx, projectId: string, access?: DataAccess, opts: { seeAll?: boolean } = {}) {
  const project = await getProject(tx, projectId, access);
  const rows = await tx.selectFrom('products').select(['id', 'sku', 'name', 'price_vnd', 'block_id', 'floor', 'custom', 'active', 'track_stock'])
    .where('project_id', '=', projectId).where('active', '=', true).execute();
  const redact = await customRedactor(tx, 'product', access);
  const states = await unitStates(tx, rows.filter((r) => r.track_stock).map((r) => r.id), access, opts);
  const statuses = (await getCommerceSettings(tx)).unitStatuses;
  const lastPrice = rows.length ? await tx.selectFrom('re_price_items as i').innerJoin('re_price_versions as v', 'v.id', 'i.version_id')
    .select(['i.product_id', 'v.name', 'v.created_at', 'i.applied', 'i.old_price_vnd'])
    .where('i.product_id', 'in', rows.map((r) => r.id)).orderBy('v.created_at', 'desc').execute() : [];
  const units = rows.map((r) => {
    const s = states.get(r.id);
    const pv = lastPrice.find((x) => x.product_id === r.id);
    return {
      id: r.id, sku: r.sku, name: r.name, price_vnd: Number(r.price_vnd), block_id: r.block_id, floor: r.floor, custom: (redact({ custom: r.custom }) as { custom: unknown }).custom,
      phase: s?.phase ?? 'open', status: s?.status ?? { key: 'available', label: 'Còn', color: '#52c41a', sellable: true, manual: false },
      hold: s?.hold ?? null, stack: unitStack(r.sku, r.floor),
      priceVersion: pv ? { name: pv.name, at: pv.created_at, kept: !pv.applied } : null,
    };
  });
  const grid = (blockId: string | null, name: string, kind: string, floors: number | null) => {
    const mine = units.filter((u) => u.block_id === blockId);
    const stacks = [...new Set(mine.map((u) => u.stack))].sort(cmpNatural);
    const floorSet = [...new Set(mine.map((u) => u.floor))];
    // Block khai báo số tầng mà chưa đủ căn: vẫn hiện hàng tầng trống để thấy cả toà
    if (floors && kind === 'block') for (let f = 1; f <= floors; f++) if (!floorSet.some((x) => x !== null && floorSortKey(x)[0] === f && /^\d+$/.test(x))) floorSet.push(String(f));
    const rowsOut = floorSet.sort(cmpFloor).reverse().map((floor) => ({
      floor, cells: stacks.map((st) => mine.filter((u) => u.floor === floor && u.stack === st).map((u) => u.id)),
    }));
    return { id: blockId, name, kind, floors, stacks, rows: rowsOut, units: mine.length };
  };
  const blocks = project.blocks.map((b) => grid(b.id, b.name, b.kind, b.floors));
  if (units.some((u) => !u.block_id)) blocks.push(grid(null, 'Chưa gán block', 'block', null));
  const byStatus: Record<string, number> = {};
  for (const u of units) byStatus[u.status.key] = (byStatus[u.status.key] ?? 0) + 1;
  const sellable = units.filter((u) => u.phase === 'open' && u.status.sellable);
  return {
    project, statuses, blocks, units: Object.fromEntries(units.map((u) => [u.id, u])),
    summary: { total: units.length, byStatus, availableCount: sellable.length, availableValueVnd: sellable.reduce((a, u) => a + u.price_vnd, 0) },
  };
}

// ---------- Phiên bản giá ----------

type PriceChange = { productId: string; priceVnd: number; custom?: Record<string, unknown> };

/**
 * Tạo phiên bản giá và áp ngay: căn còn trong giỏ hoặc đang giữ chỗ đổi sang giá mới; căn đã cọc, đã bán giữ giá lúc cọc
 * (ghi lại là "giữ giá"). Đơn đã tạo luôn giữ giá trên đơn.
 */
export async function applyPriceVersion(tx: Tx, tenantId: string, projectId: string, v: { name: string; note?: string | null; changes: PriceChange[] }, actor: Actor, opts: { access?: DataAccess } = {}) {
  const changes = v.changes.filter((c, i, a) => a.findIndex((x) => x.productId === c.productId) === i);
  if (!changes.length) throw invalid('Không có căn nào đổi giá');
  const products = new Map((await tx.selectFrom('products').select(['id', 'name', 'price_vnd', 'project_id', 'custom']).where('id', 'in', changes.map((c) => c.productId)).forUpdate().execute()).map((p) => [p.id, p]));
  const states = await unitStates(tx, changes.map((c) => c.productId));
  const id = newId();
  const items: { tenant_id: string; version_id: string; product_id: string; old_price_vnd: number; new_price_vnd: number; applied: boolean; skip_reason: string | null }[] = [];
  for (const c of changes) {
    const p = products.get(c.productId);
    if (!p || p.project_id !== projectId) throw invalid('Có căn không thuộc dự án này');
    const old = Number(p.price_vnd);
    if (old === c.priceVnd && !c.custom) continue;
    const phase = states.get(p.id)?.phase ?? 'open';
    const kept = phase === 'deposited' || phase === 'sold';
    items.push({ tenant_id: tenantId, version_id: id, product_id: p.id, old_price_vnd: old, new_price_vnd: c.priceVnd, applied: !kept, skip_reason: kept ? (phase === 'sold' ? 'Đã bán, giữ giá lúc cọc' : 'Đã cọc, giữ giá lúc cọc') : null });
    if (!kept) {
      const input: Record<string, unknown> = { priceVnd: c.priceVnd };
      if (c.custom && Object.keys(c.custom).length) input.custom = c.custom;
      await updateProduct(tx, tenantId, p.id, input, actor, { access: opts.access });
    }
  }
  if (!items.length) throw invalid('Giá mới trùng giá hiện tại, không có gì thay đổi');
  const applied = items.filter((i) => i.applied).length;
  await tx.insertInto('re_price_versions').values({
    tenant_id: tenantId, id, project_id: projectId, name: v.name, note: v.note ?? null, changed: applied, skipped: items.length - applied, created_by: actor.type === 'user' ? actor.id : null,
  }).execute();
  await tx.insertInto('re_price_items').values(items).execute();
  await audit(tx, tenantId, actor, 'project.price_version', 're_price_versions', id, null, { projectId, name: v.name, changed: applied, skipped: items.length - applied });
  return { id, name: v.name, changed: applied, skipped: items.length - applied };
}

export const AdjustPricesInput = z.object({
  name: z.string().trim().min(1, 'Đặt tên đợt giá, ví dụ "Mở bán đợt 2"').max(100),
  note: nullableText(500),
  percent: z.number().min(-50, 'Điều chỉnh từ -50% đến 50%').max(50, 'Điều chỉnh từ -50% đến 50%').refine((x) => x !== 0, 'Nhập % điều chỉnh khác 0'),
  blockId: z.string().uuid().nullish(),
  /** Làm tròn giá mới tới (đồng), mặc định 1 triệu */
  roundTo: z.number().int().min(1).max(100_000_000).default(1_000_000),
});

/** Đổi giá hàng loạt theo % (cả dự án hoặc một block): giá mới tính từ giá trong DB, các khoản cấu thành đổi cùng tỉ lệ. */
export async function adjustPrices(tx: Tx, tenantId: string, projectId: string, raw: unknown, actor: Actor, opts: { access?: DataAccess } = {}) {
  const v = AdjustPricesInput.parse(raw);
  if (!(await tx.selectFrom('re_projects').select('id').where('id', '=', projectId).executeTakeFirst())) throw notFound('dự án');
  let q = tx.selectFrom('products').select(['id', 'price_vnd', 'custom']).where('project_id', '=', projectId).where('active', '=', true);
  if (v.blockId) q = q.where('block_id', '=', v.blockId);
  const rows = await q.execute();
  if (!rows.length) throw invalid('Không có căn nào để đổi giá');
  const k = 1 + v.percent / 100;
  const round = (x: number) => Math.max(0, Math.round(x / v.roundTo) * v.roundTo);
  const changes = rows.map((r) => {
    const c = (r.custom ?? {}) as Record<string, unknown>;
    const parts = Object.fromEntries(PRICE_PART_KEYS.filter((key) => typeof c[key] === 'number').map((key) => [key, Math.round((c[key] as number) * k)]));
    return { productId: r.id, priceVnd: round(Number(r.price_vnd) * k), ...(Object.keys(parts).length ? { custom: parts } : {}) };
  });
  return applyPriceVersion(tx, tenantId, projectId, { name: v.name, note: v.note, changes }, actor, opts);
}

export async function listPriceVersions(tx: Tx, projectId: string) {
  return tx.selectFrom('re_price_versions as v').leftJoin('users as u', 'u.id', 'v.created_by')
    .select(['v.id', 'v.name', 'v.note', 'v.changed', 'v.skipped', 'v.created_at', 'u.full_name as created_by_name'])
    .where('v.project_id', '=', projectId).orderBy('v.created_at', 'desc').execute();
}

export async function getPriceVersion(tx: Tx, projectId: string, id: string) {
  const v = await tx.selectFrom('re_price_versions').selectAll().where('id', '=', id).where('project_id', '=', projectId).executeTakeFirst();
  if (!v) throw notFound('phiên bản giá');
  const items = await tx.selectFrom('re_price_items as i').innerJoin('products as p', 'p.id', 'i.product_id')
    .select(['i.product_id', 'p.sku', 'p.name', 'i.old_price_vnd', 'i.new_price_vnd', 'i.applied', 'i.skip_reason'])
    .where('i.version_id', '=', id).orderBy('p.sku').execute();
  return { ...v, items: items.map((i) => ({ ...i, old_price_vnd: i.old_price_vnd === null ? null : Number(i.old_price_vnd), new_price_vnd: Number(i.new_price_vnd) })) };
}

// ---------- Nhập bảng hàng từ Excel của chủ đầu tư ----------

/** Cột hệ thống của bảng hàng và các tên cột hay gặp trong file chủ đầu tư (so không dấu, không phân biệt hoa thường) */
/** Tên cột chủ đầu tư hay dùng cho các trường căn chuẩn của gói BĐS (chỉ dùng khi cửa hàng có trường đó) */
const BOARD_FIELD_SYNONYMS: Record<string, string[]> = {
  dt_thong_thuy: ['dt tt', 'dttt', 'dt thong thuy', 'dien tich thong thuy', 'dien tich tt', 'dt su dung', 'dien tich su dung', 'dt thong thuy m2', 'dien tich thong thuy m2'],
  dt_tim_tuong: ['dt tim tuong', 'dien tich tim tuong', 'dt tim', 'dt xd', 'dt tim tuong m2', 'dien tich tim tuong m2'],
  huong_ban_cong: ['huong bc', 'huong ban cong', 'hbc', 'huong', 'huong view'],
  huong_cua: ['huong cua', 'huong cua chinh', 'huong cc', 'hc'],
  loai_can: ['loai can', 'loai can ho', 'loai', 'kieu can'],
  gia_truoc_vat: ['gia truoc vat', 'gia chua vat', 'gia ban chua vat', 'gia ban truoc vat', 'gia chua gom vat', 'gia ban chua gom vat'],
  tien_vat: ['vat', 'tien vat', 'thue vat', 'thue gtgt', 'gtgt'],
  phi_bao_tri: ['phi bao tri', 'kpbt', 'pbt', 'kinh phi bao tri', 'phi bt', '2 pbt'],
  don_gia_m2: ['don gia', 'don gia m2', 'don gia tt', 'don gia thong thuy', 'gia m2'],
  so_phong_ngu: ['so pn', 'pn', 'phong ngu', 'so phong ngu', 'so phong'],
  so_wc: ['wc', 'so wc', 'phong tam', 'so phong tam', 'so vs', 'vs'],
  view: ['view', 'tam nhin', 'huong nhin'],
  mat_tien: ['mat tien', 'mt', 'mat tien m'],
  dt_dat: ['dt dat', 'dien tich dat', 'dien tich lo', 'dt lo'],
};

/** Khớp tên cột: nguyên văn; bỏ phần trong ngoặc ("Giá bán (gồm VAT)"); bỏ đơn vị ở cuối ("DT TT (m2)", "Giá (VNĐ)") */
function headerKeys(h: string): string[] {
  const a = norm(h);
  const b = norm(h.replace(/\([^)]*\)|\[[^\]]*\]/g, ' '));
  const strip = (x: string) => x.replace(/\b(vnd|vnđ|dong|d|m2|m²|ty|trieu)$/, '').trim();
  return [...new Set([a, norm(h.replace(/[()[\]]/g, ' ')), b, strip(a), strip(b)].filter(Boolean))];
}

const PHASE_SHORT: Record<UnitPhase, string> = { open: 'đang mở bán', held: 'đang được giữ chỗ', deposited: 'đã cọc', sold: 'đã bán' };

const BOARD_TARGETS: { key: string; label: string; synonyms: string[] }[] = [
  { key: 'sku', label: 'Mã căn', synonyms: ['ma can', 'can', 'ma can ho', 'ma lo', 'lo', 'can so', 'so can', 'unit', 'unit code', 'ma sp', 'ma san pham', 'ma can ho', 'ma bds', 'ma', 'sku', 'can ho', 'so can ho', 'ky hieu can', 'ky hieu'] },
  { key: 'block', label: 'Block / phân khu', synonyms: ['block', 'toa', 'thap', 'tower', 'phan khu', 'khu', 'zone', 'toa nha'] },
  { key: 'floor', label: 'Tầng / dãy', synonyms: ['tang', 'floor', 'day', 'tang so'] },
  { key: 'name', label: 'Tên căn', synonyms: ['ten can', 'ten', 'mo ta can'] },
  { key: 'price', label: 'Tổng giá (₫)', synonyms: ['tong gia', 'gia ban', 'tong gia tri', 'gia', 'tong gia ban', 'gia tong', 'tong gia gom vat', 'tong gia da gom vat kpbt', 'tong gia tri hop dong',
    'gia ban gom vat', 'gia ban bao gom vat', 'gia ban da gom vat', 'tong gia ban gom vat', 'gia ban co vat', 'tong gia tri gom vat', 'gia tri hop dong', 'tong tien', 'thanh tien'] },
  { key: 'status', label: 'Trạng thái', synonyms: ['trang thai', 'tinh trang', 'status'] },
];

export interface BoardImportRow {
  row: number; action: 'create' | 'update' | 'error'; sku?: string; message?: string; price?: { from: number | null; to: number; kept?: string };
  /** Thay đổi ngoài giá của căn đã có (tầng, block, tên), để xem trước */
  changes?: string[];
  /** Ghi chú cho dòng vẫn nhập được (vd bỏ qua cột trạng thái) */
  note?: string;
}
export interface BoardImportResult {
  dryRun: boolean; headerRow: number; total: number; created: number; updated: number; errors: number;
  columns: { index: number; header: string; target: string | null }[];
  targets: { key: string; label: string }[];
  newBlocks: string[]; priceChanges: number; priceKept: number; version: { id: string; name: string } | null;
  rows: BoardImportRow[];
}

export const BoardImportOptions = z.object({
  dryRun: z.boolean(),
  /** Khớp cột do người dùng chọn: { "3": "sku", "5": "custom.dt_thong_thuy", "7": "" } (số cột từ 1). Trống = tự khớp theo tên cột */
  mapping: z.record(z.string().regex(/^\d{1,3}$/), z.string().max(60)).optional(),
  /** Dòng tiêu đề (từ 1). Trống = tự tìm trong 10 dòng đầu */
  headerRow: z.number().int().min(1).max(50).optional(),
  priceVersionName: z.string().trim().max(100).optional(),
});

const vnDate = () => new Date(Date.now() + 7 * 3_600_000).toISOString().replace(/^(\d{4})-(\d\d)-(\d\d).*$/, '$3/$2/$1');

/**
 * Nhập bảng hàng: khớp cột (tự khớp theo tên cột, người dùng sửa được), xem trước (dryRun) với lỗi từng dòng, rồi ghi.
 * Mã căn đã có trong dự án thì cập nhật, chưa có thì tạo căn mới (tồn 1). Block chưa có thì tạo.
 * Giá khác giá hiện tại thì gom vào một phiên bản giá mới; căn đã cọc, đã bán giữ giá lúc cọc.
 */
export async function importBoard(tx: Tx, tenantId: string, projectId: string, file: Buffer, actor: Actor, rawOpts: z.input<typeof BoardImportOptions> & { access?: DataAccess; branchId?: string | null }): Promise<BoardImportResult> {
  const opts = BoardImportOptions.parse(rawOpts);
  const project = await tx.selectFrom('re_projects').select(['id', 'name', 'code']).where('id', '=', projectId).executeTakeFirst();
  if (!project) throw notFound('dự án');
  const wb = new ExcelJS.Workbook();
  try { await wb.xlsx.load(file as any); } catch { throw invalid('Không đọc được tệp; hãy dùng tệp .xlsx (Excel)'); }
  const ws = wb.worksheets.find((w) => w.rowCount > 1) ?? wb.worksheets[0];
  if (!ws || ws.rowCount < 2) throw invalid('Tệp không có dữ liệu');
  if (ws.rowCount > IMPORT_MAX_ROWS + 50) throw invalid(`Tệp có ${ws.rowCount} dòng, tối đa ${IMPORT_MAX_ROWS} dòng mỗi lần`);

  const defs = importable(await listCustomFields(tx, 'product'), rawOpts.access);
  const targets = [...BOARD_TARGETS.map((t) => ({ key: t.key, label: t.label })), ...defs.map((d) => ({ key: `custom.${d.key}`, label: d.label }))];
  const auto = new Map<string, string>();
  for (const t of BOARD_TARGETS) for (const s of [norm(t.label), ...t.synonyms]) if (!auto.has(s)) auto.set(s, t.key);
  for (const d of defs) { auto.set(norm(d.label), `custom.${d.key}`); auto.set(norm(d.key.replace(/_/g, ' ')), `custom.${d.key}`); }
  for (const d of defs) for (const syn of BOARD_FIELD_SYNONYMS[d.key] ?? []) if (!auto.has(syn)) auto.set(syn, `custom.${d.key}`);
  const autoTarget = (h: string) => { for (const k of headerKeys(h)) { const t = auto.get(k); if (t) return t; } return undefined; };
  const header = (r: number) => { const out: { index: number; header: string }[] = []; ws.getRow(r).eachCell((c, i) => { const h = String(cellValue(c.value) ?? '').trim(); if (h) out.push({ index: i, header: h }); }); return out; };
  // File chủ đầu tư hay có dòng tiêu đề lớn phía trên: lấy dòng có nhiều cột khớp nhất trong 10 dòng đầu
  let headerRow = opts.headerRow ?? 1;
  if (!opts.headerRow) {
    let best = -1;
    for (let r = 1; r <= Math.min(10, ws.rowCount); r++) {
      const hit = header(r).filter((h) => autoTarget(h.header)).length;
      if (hit > best) { best = hit; headerRow = r; }
    }
  }
  const columns = header(headerRow).map((h) => {
    const m = opts.mapping?.[String(h.index)];
    const target = m !== undefined ? (m && targets.some((t) => t.key === m) ? m : null) : autoTarget(h.header) ?? null;
    return { ...h, target };
  });
  // Một cột hệ thống chỉ khớp một lần (lấy cột đầu tiên)
  const taken = new Set<string>();
  for (const c of columns) { if (c.target && taken.has(c.target)) c.target = null; else if (c.target) taken.add(c.target); }
  const base: Omit<BoardImportResult, 'rows' | 'total' | 'created' | 'updated' | 'errors' | 'newBlocks' | 'priceChanges' | 'priceKept' | 'version'> = { dryRun: opts.dryRun, headerRow, columns, targets };
  if (!taken.has('sku')) {
    return { ...base, total: 0, created: 0, updated: 0, errors: 1, newBlocks: [], priceChanges: 0, priceKept: 0, version: null,
      rows: [{ row: headerRow, action: 'error', message: 'Chưa có cột Mã căn. Chọn cột nào là mã căn ở bảng khớp cột rồi kiểm tra lại' }] };
  }

  const blocks = new Map((await tx.selectFrom('re_blocks').select(['id', 'name']).where('project_id', '=', projectId).execute()).map((b) => [norm(b.name), b.id as string]));
  const existing = new Map((await tx.selectFrom('products').select(['id', 'sku', 'name', 'project_id', 'price_vnd', 'floor', 'block_id', 'unit_status']).execute()).map((p) => [p.sku.toLowerCase(), p as typeof p & { block_id: string | null; unit_status: string | null }]));
  const blockNames = new Map((await tx.selectFrom('re_blocks').select(['id', 'name']).where('project_id', '=', projectId).execute()).map((b) => [b.id as string, b.name]));
  const states = await unitStates(tx, [...existing.values()].filter((p) => p.project_id === projectId).map((p) => p.id));
  const statuses = (await getCommerceSettings(tx)).unitStatuses;
  const users = await tx.selectFrom('users').select(['id', 'email', 'full_name']).execute();
  const defByKey = new Map(defs.map((d) => [`custom.${d.key}`, d]));
  const newBlocks: string[] = [];
  const priceChanges: PriceChange[] = [];
  const result: BoardImportResult = { ...base, total: 0, created: 0, updated: 0, errors: 0, newBlocks, priceChanges: 0, priceKept: 0, version: null, rows: [] };
  const seen = new Set<string>();
  const one = blocks.size === 1 ? [...blocks.values()][0]! : null;

  for (let r = headerRow + 1; r <= ws.rowCount; r++) {
    const row = ws.getRow(r);
    const raw: Record<string, unknown> = {};
    for (const c of columns) if (c.target) raw[c.target] = cellValue(row.getCell(c.index).value);
    if (Object.values(raw).every((v) => v === null || v === undefined || String(v).trim() === '')) continue;
    result.total++;
    const str = (k: string) => { const v = raw[k]; return v === null || v === undefined ? '' : String(v).trim(); };
    const out: BoardImportRow = { row: r, action: 'error', sku: str('sku') || undefined };
    try {
      const sku = str('sku').replace(/\s+/g, '');
      if (!sku) throw invalid('Thiếu mã căn');
      if (sku.length > 60) throw invalid('Mã căn dài quá 60 ký tự');
      if (seen.has(sku.toLowerCase())) throw invalid(`Mã căn ${sku} lặp lại trong tệp`);
      seen.add(sku.toLowerCase());
      out.sku = sku;
      const cur = existing.get(sku.toLowerCase());
      if (cur && cur.project_id && cur.project_id !== projectId) throw invalid(`Mã căn ${sku} đã thuộc dự án khác`);
      // Block: theo tên; chưa có thì tạo khi ghi. Dự án chỉ có một block thì không cần cột block.
      const blockName = str('block');
      let blockId: string | null | undefined;
      if (blockName) {
        blockId = blocks.get(norm(blockName));
        if (!blockId) {
          if (blockName.length > 40) throw invalid('Tên block dài quá 40 ký tự');
          if (!newBlocks.includes(blockName)) newBlocks.push(blockName);
          if (!opts.dryRun) {
            const b = await saveBlock(tx, tenantId, projectId, null, { name: blockName, kind: 'block' }, actor);
            blockId = b.id; blocks.set(norm(blockName), b.id);
          } else blockId = null;
        }
      } else if (!cur) {
        if (!one && blocks.size) throw invalid('Thiếu block (dự án có nhiều block)');
        blockId = one;
      }
      const floorRaw = str('floor');
      const floor = floorRaw ? floorRaw.replace(/^(tầng|tang|floor)\s*/i, '') : undefined;
      if (floor && floor.length > 10) throw invalid('Tầng tối đa 10 ký tự');
      const custom: Record<string, unknown> = {};
      for (const [k, d] of defByKey) if (raw[k] !== undefined && raw[k] !== null && String(raw[k]).trim() !== '') custom[d.key] = cellToCustom(d, raw[k], users);
      let price = intOf(raw.price, 'Tổng giá');
      // Không có cột tổng giá: tính từ giá trước VAT + VAT (10%) + phí bảo trì (2%)
      if (price === undefined && typeof custom.gia_truoc_vat === 'number') {
        const g = custom.gia_truoc_vat;
        price = Math.round(g + (typeof custom.tien_vat === 'number' ? custom.tien_vat : g * 0.1) + (typeof custom.phi_bao_tri === 'number' ? custom.phi_bao_tri : g * 0.02));
      }
      let status: UnitStatusDef | undefined;
      const notes: string[] = [];
      if (str('status')) {
        status = statuses.find((s) => norm(s.label) === norm(str('status')) || s.key === norm(str('status')).replace(/ /g, '_'));
        // Chữ chủ đầu tư hay ghi cho căn đã giao dịch ("Đã bán", "Đã cọc", "Đã ký HĐ") mà cấu hình không có: coi như trạng thái tự động
        const soldLike = !status && /\b(da ban|ban roi|da coc|dat coc|da ky|hdmb|giu cho|booking|da giao dich)\b/.test(norm(str('status')));
        if (!status && !soldLike) throw invalid(`Trạng thái "${str('status')}" không có trong cấu hình trạng thái căn (${statuses.map((s) => s.label).join(', ')})`);
        if (soldLike || !status!.phases.includes('open')) {
          const label = status?.label ?? str('status');
          const openLabels = statuses.filter((s) => s.phases.includes('open')).map((s) => s.label).join(', ');
          const locked = statuses.find((s) => s.key === 'locked' && s.phases.includes('open'));
          // Căn đã có: bỏ qua cột trạng thái (giữ chỗ, cọc, bán do hệ thống tự cập nhật), vẫn nhập các cột khác
          if (cur) { notes.push(`Bỏ qua trạng thái "${label}": trạng thái này tự cập nhật theo giữ chỗ, đơn cọc`); status = undefined; }
          else throw invalid(`Căn mới không nhập được trạng thái "${label}" (tự cập nhật theo giữ chỗ, đơn cọc). ${locked ? `Căn sàn khác đã bán thì ghi "${locked.label}"` : `Khi nhập chỉ dùng: ${openLabels}`}`);
        }
      }
      const name = str('name') || `${project.name} ${sku}`;
      if (cur) {
        out.action = 'update';
        const phase = states.get(cur.id)?.phase ?? 'open';
        if (status && phase !== 'open') { notes.push(`Bỏ qua trạng thái "${status.label}": căn ${PHASE_SHORT[phase]}`); status = undefined; }
        // Trạng thái trùng hiện tại (vd căn đang Còn tự động mà tệp ghi "Còn") thì coi là không đổi
        if (status && (status.key === SYSTEM_UNIT_STATUS.open ? null : status.key) === (cur.unit_status ?? null)) status = undefined;
        const changes: string[] = [];
        if (floor !== undefined && (cur.floor ?? '') !== floor) changes.push(`Tầng ${cur.floor ?? '(trống)'} → ${floor}`);
        if (blockName && (blockId === null || (blockId && blockId !== cur.block_id))) changes.push(`Block ${cur.block_id ? blockNames.get(cur.block_id) ?? '?' : '(trống)'} → ${blockName}`);
        if (str('name') && name !== cur.name) changes.push(`Tên → ${name}`);
        if (cur.project_id !== projectId) changes.push(`Gắn vào dự án ${project.name}`);
        if (status) changes.push(`Trạng thái → ${status.label}`);
        if (changes.length) out.changes = changes;
        const oldPrice = Number(cur.price_vnd);
        const priceChanged = price !== undefined && price !== oldPrice;
        if (priceChanged) {
          const kept = phase === 'deposited' || phase === 'sold';
          out.price = { from: oldPrice, to: price!, ...(kept ? { kept: 'Đã cọc, giữ giá lúc cọc' } : {}) };
          if (kept) result.priceKept++; else result.priceChanges++;
          // Các khoản cấu thành giá đi theo phiên bản giá, không ghi thẳng (căn đã cọc giữ nguyên)
          const parts = Object.fromEntries(PRICE_PART_KEYS.filter((k) => k in custom).map((k) => [k, custom[k]]));
          for (const k of PRICE_PART_KEYS) delete custom[k];
          priceChanges.push({ productId: cur.id, priceVnd: price!, ...(Object.keys(parts).length ? { custom: parts } : {}) });
        }
        if (!opts.dryRun) {
          const input: Record<string, unknown> = { projectId, ...(blockId !== undefined && blockId !== null ? { blockId } : {}), ...(floor !== undefined ? { floor } : {}), ...(str('name') ? { name } : {}) };
          if (Object.keys(custom).length) input.custom = custom;
          await updateProduct(tx, tenantId, cur.id, input, actor, { access: rawOpts.access });
          if (status) await tx.updateTable('products').set({ unit_status: status.key === SYSTEM_UNIT_STATUS.open ? null : status.key }).where('id', '=', cur.id).execute();
        }
        result.updated++;
      } else {
        if (price === undefined) throw invalid('Thiếu tổng giá (hoặc giá trước VAT) cho căn mới');
        out.action = 'create';
        out.price = { from: null, to: price };
        if (!opts.dryRun) {
          const p = await createProduct(tx, tenantId, {
            sku, name: name.slice(0, 200), priceVnd: price, unit: 'căn', trackStock: true, active: true, openingStock: 1, projectId, blockId: blockId ?? undefined, floor: floor ?? null,
            ...(Object.keys(custom).length ? { custom } : {}),
          }, actor, { access: rawOpts.access, branchId: rawOpts.branchId });
          if (status && status.key !== SYSTEM_UNIT_STATUS.open) await tx.updateTable('products').set({ unit_status: status.key }).where('id', '=', p.id).execute();
          existing.set(sku.toLowerCase(), { id: p.id, sku, name, project_id: projectId, price_vnd: price, floor: floor ?? null, block_id: blockId ?? null, unit_status: status && status.key !== SYSTEM_UNIT_STATUS.open ? status.key : null });
        }
        result.created++;
      }
      if (notes.length) out.note = notes.join('; ');
    } catch (e) {
      if (e instanceof z.ZodError) { out.message = e.issues.map((i) => i.message).join('; '); }
      else if (e instanceof DomainError) out.message = e.message;
      else throw e;
      out.action = 'error';
      result.errors++;
    }
    result.rows.push(out);
  }
  if (!result.total) throw invalid('Tệp không có dòng dữ liệu nào dưới dòng tiêu đề');
  if (!opts.dryRun && priceChanges.length) {
    const name = opts.priceVersionName || `Nhập bảng hàng ${vnDate()}`;
    result.version = await applyPriceVersion(tx, tenantId, projectId, { name, note: 'Từ tệp nhập bảng hàng', changes: priceChanges }, actor, { access: rawOpts.access }).catch((e) => {
      if (e instanceof DomainError) return null; throw e;
    });
  }
  if (!opts.dryRun) await audit(tx, tenantId, actor, 'project.import_board', 're_projects', projectId, null, { created: result.created, updated: result.updated, errors: result.errors, version: result.version?.id ?? null });
  return result;
}

/** Tệp mẫu bảng hàng: cột hệ thống và các trường tùy chỉnh căn của cửa hàng, kèm hai dòng ví dụ. */
export async function boardImportTemplate(tx: Tx, access?: DataAccess) {
  const defs: CustomFieldDef[] = importable(await listCustomFields(tx, 'product'), access);
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Bảng hàng');
  const cols = [
    { header: 'Mã căn', width: 14 }, { header: 'Block', width: 10 }, { header: 'Tầng', width: 8 }, { header: 'Tổng giá', width: 16 }, { header: 'Trạng thái', width: 16 },
    ...defs.map((d) => ({ header: d.label, width: Math.max(12, d.label.length + 2) })),
  ];
  ws.columns = cols;
  styleHeader(ws);
  const sample = (sku: string, block: string, floor: number, price: number, st: string) => [sku, block, floor, price, st, ...defs.map((d) => ({
    loai_can: '2PN', so_phong_ngu: 2, so_wc: 2, dt_tim_tuong: 72.5, dt_thong_thuy: 68, huong_cua: 'Tây Bắc', huong_ban_cong: 'Đông Nam', view: 'Nội khu',
    gia_truoc_vat: Math.round(price / 1.12), tien_vat: Math.round(price / 1.12 * 0.1), phi_bao_tri: Math.round(price / 1.12 * 0.02),
  } as Record<string, unknown>)[d.key] ?? null)];
  ws.addRow(sample('A-1201', 'A', 12, 3_650_000_000, 'Còn'));
  ws.addRow(sample('A-1202', 'A', 12, 3_720_000_000, 'Chưa mở bán'));
  return toBuffer(wb);
}

// ---------- Gửi thông tin căn cho khách ----------

export const ShareUnitInput = z.object({ contactId: z.string().uuid().nullish() });

/**
 * Soạn tin gửi khách về một căn (giá, diện tích, hướng lấy từ DB, không lấy từ sale hay AI). Có chọn khách thì ghi vào
 * lịch sử khách. Gửi qua Zalo, SMS do người dùng dán tin (kênh ngoài đang giả lập).
 */
export async function shareUnit(tx: Tx, tenantId: string, productId: string, raw: unknown, actor: Actor, opts: { access?: DataAccess } = {}) {
  const { contactId } = ShareUnitInput.parse(raw ?? {});
  const p = await tx.selectFrom('products').leftJoin('re_projects as pj', 'pj.id', 'products.project_id').leftJoin('re_blocks as b', 'b.id', 'products.block_id')
    .select(['products.id', 'products.sku', 'products.name', 'products.price_vnd', 'products.floor', 'products.custom', 'pj.name as project_name', 'b.name as block_name'])
    .where('products.id', '=', productId).executeTakeFirst();
  if (!p) throw notFound('căn');
  const info = (await unitStates(tx, [productId], opts.access)).get(productId);
  if (info && !(info.phase === 'open' && info.status.sellable)) {
    // Căn đang giữ chỗ (kể cả Booking) vẫn gửi được cho chính khách đang giữ
    const ownHold = info.phase === 'held' && contactId
      && await tx.selectFrom('unit_holds').select('id').where('product_id', '=', productId).where('contact_id', '=', contactId).where('status', '=', 'active').executeTakeFirst();
    if (!ownHold) throw invalid(`Căn ${p.sku} đang "${info.status.label}", chỉ gửi được cho khách đang giữ căn này`);
  }
  const c = ((await customRedactor(tx, 'product', undefined))({ custom: p.custom }) as { custom: Record<string, unknown> }).custom ?? {};
  const fmt = (n: unknown) => (typeof n === 'number' ? new Intl.NumberFormat('vi-VN').format(n) : null);
  const ty = (n: number) => `${new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 2 }).format(n / 1_000_000_000)} tỷ`;
  const lines = [
    `Căn ${p.sku}${p.project_name ? ` · Dự án ${p.project_name}` : ''}`,
    [p.block_name ? `Block ${p.block_name}` : '', p.floor ? `tầng ${p.floor}` : '', typeof c.loai_can === 'string' ? c.loai_can : ''].filter(Boolean).join(', '),
    [fmt(c.dt_thong_thuy) ? `DT thông thủy ${fmt(c.dt_thong_thuy)} m²` : '', fmt(c.dt_tim_tuong) ? `tim tường ${fmt(c.dt_tim_tuong)} m²` : ''].filter(Boolean).join(', '),
    [typeof c.huong_ban_cong === 'string' ? `Ban công hướng ${c.huong_ban_cong}` : '', Array.isArray(c.view) && c.view.length ? `view ${c.view.join(', ')}` : ''].filter(Boolean).join(', '),
    `Tổng giá: ${ty(Number(p.price_vnd))} (${fmt(Number(p.price_vnd))} ₫)${typeof c.gia_truoc_vat === 'number' ? `, gồm VAT và phí bảo trì` : ''}`,
    'Giá theo bảng giá hiện hành, có thể thay đổi theo đợt mở bán. Anh/chị cần giữ chỗ hay xem nhà mẫu, em sắp xếp ngay ạ.',
  ].filter((x) => x && x.trim());
  const text = lines.join('\n');
  if (contactId) {
    const ct = await tx.selectFrom('contacts').select('id').where('id', '=', contactId).where('deleted_at', 'is', null).where(contactScope(opts.access)).executeTakeFirst();
    if (!ct) throw notFound('khách hàng');
    await addTimeline(tx, tenantId, contactId, 'unit.shared', `Gửi thông tin căn ${p.sku}, giá ${ty(Number(p.price_vnd))}`, actor, productId);
  }
  return { text };
}
