import { createEvent, Topics, type Actor } from '@crm/contracts';
import { newId, sql, type Tx } from '@crm/db';
import { enqueue } from '@crm/kafka';
import { audit } from './audit';
import { createContact } from './contacts';
import { createDeal, moveDealStage, setDealItems } from './deals';
import { assertStageFields, listCustomFields, resolveCustom, type CustomEntity } from './custom-fields';
import { DomainError, invalid } from './errors';
import { industryPack, SAMPLE_NAMES, SAMPLES, type SampleFile } from './industry-packs';
import { json } from './json';
import { captureLead, convertLeadToDeal, setLeadStatus } from './leads';
import { cancelOrder, completeOrder, confirmOrder, createOrder, shipOrder } from './orders';
import { receiveBankTransaction, recordPayment } from './payments';
import { createInvoiceDraft, issueInvoice, updateInvoiceBuyer, type InvoiceIssuer } from './invoices';
import { createProduct, receiveStock, updateProduct } from './products';
import { createProject, saveBlock } from './re-projects';
import { createPriceSheet, listDiscounts, seedSamplePricing } from './re-pricing';
import { ensureTaskTypes } from './tasks';
import { createQuote, rejectQuote } from './quotes';
import { removeVietnameseTones } from './phone';
import { holdUnit, unitStates } from './unit-holds';

/** S06: cửa hàng đã có hơn mốc này khách thật thì không cho nạp mẫu (cấu hình hệ thống, Q5). */
export const SAMPLE_MAX_REAL_CONTACTS = Number(process.env.SAMPLE_MAX_REAL_CONTACTS ?? 50);

/** Bảng có bản ghi gốc của bộ mẫu. Khi xóa, mọi dòng trỏ tới các bản ghi này (theo cột *_id) cũng bị xóa (S03). */
const PARENTS = {
  contacts: 'contact_id', leads: 'lead_id', deals: 'deal_id', orders: 'order_id', quotes: 'quote_id', conversations: 'conversation_id', products: 'product_id', tasks: 'task_id',
} as const;
type Parent = keyof typeof PARENTS;
/** Kiểu thực thể trong cặp cột (entity, entity_id), (ref_type, ref_id), (subject_type, subject_id). */
const ENTITY_OF: Record<string, Parent> = {
  contact: 'contacts', lead: 'leads', deal: 'deals', order: 'orders', quote: 'quotes', conversation: 'conversations', product: 'products', task: 'tasks',
};
/** Không xóa nhật ký (thao tác, truy cập dữ liệu) và hạ tầng sự kiện. */
const KEEP = new Set(['audit_logs', 'data_access_logs', 'data_subject_requests', 'outbox', 'processed_events', 'sample_batches', 'sample_records', 'tenants']);
/** Cột trỏ tới nhân viên: khi xóa nhân viên mẫu thì bỏ trống (hoặc về chủ cửa hàng nếu cột bắt buộc). */
const USER_COLS = ['owner_id', 'assignee_id', 'user_id', 'created_by', 'sender_id', 'closed_by', 'decided_by', 'leader_id', 'assignee_user_id', 'last_user_id', 'handover_to', 'invited_by', 'recorded_by', 'uploaded_by', 'published_by', 'resolved_by', 'merged_by'];

// ---------- Trạng thái ----------

/** Bộ mẫu đang có (nếu có), số bản ghi theo loại, có nạp được không (S04, S06). */
export async function sampleStatus(tx: Tx, tenantId: string) {
  const batch = await tx.selectFrom('sample_batches').selectAll().where('tenant_id', '=', tenantId).where('cleared_at', 'is', null).executeTakeFirst();
  const counts = batch ? Object.fromEntries((await tx.selectFrom('sample_records').select(['table_name', sql<number>`count(*)::int`.as('n')])
    .where('tenant_id', '=', tenantId).where('batch_id', '=', batch.id).groupBy('table_name').execute()).map((r) => [r.table_name, r.n])) : {};
  const realContacts = Number((await sql<{ n: number }>`select count(*)::int as n from contacts c where c.tenant_id = ${tenantId} and c.deleted_at is null
    and not exists (select 1 from sample_records s where s.tenant_id = c.tenant_id and s.table_name = 'contacts' and s.record_id = c.id)`.execute(tx)).rows[0]?.n ?? 0);
  const tooMany = realContacts > SAMPLE_MAX_REAL_CONTACTS;
  return {
    active: batch ? { id: batch.id, industry: batch.industry, createdAt: batch.created_at, counts } : null,
    realContacts, maxRealContacts: SAMPLE_MAX_REAL_CONTACTS,
    canLoad: !batch && !tooMany,
    reason: batch ? 'Cửa hàng đang có dữ liệu mẫu' : tooMany ? `Cửa hàng đã có hơn ${SAMPLE_MAX_REAL_CONTACTS} khách thật` : null,
  };
}

/** Mã các bản ghi mẫu của một bảng (để gắn nhãn "Mẫu" trên danh sách). */
export async function sampleIds(tx: Tx, tenantId: string, table: string, ids: string[]): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const rows = await tx.selectFrom('sample_records').select('record_id').where('tenant_id', '=', tenantId).where('table_name', '=', table).where('record_id', 'in', ids).execute();
  return new Set(rows.map((r) => r.record_id));
}

/** Khách có phải khách mẫu không: dùng để chặn mọi lệnh gửi ra ngoài (S02). */
export async function isSampleContact(tx: Tx, tenantId: string, contactId: string | null | undefined) {
  if (!contactId) return false;
  return !!(await tx.selectFrom('sample_records').select('record_id').where('tenant_id', '=', tenantId).where('table_name', '=', 'contacts').where('record_id', '=', contactId).executeTakeFirst());
}

// ---------- Nạp ----------

/** Ngẫu nhiên có hạt giống cố định: mỗi lần nạp ra cùng một bộ. */
function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  return { next, int: (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1)), pick: <T>(xs: readonly T[]) => xs[Math.floor(next() * xs.length)]! };
}

/** Giờ địa phương của cửa hàng (+07:00) cho `day` ngày so với hôm nay, lúc `time`. */
function at(day: number, time = '09:00', base = new Date()) {
  const vn = new Date(base.getTime() + 7 * 3600_000);
  const [h, m] = time.split(':').map(Number);
  return new Date(Date.UTC(vn.getUTCFullYear(), vn.getUTCMonth(), vn.getUTCDate() + day, h! - 7, m!));
}

const GENDER: Record<string, 'male' | 'female' | 'other'> = { f: 'female', m: 'male', female: 'female', male: 'male' };
const ROLES = new Set(['manager', 'sales', 'support', 'accountant']);

/**
 * Nạp bộ dữ liệu mẫu của ngành cửa hàng (S01–S06). Chỉ gọi khi chưa có bộ mẫu và cửa hàng chưa dùng thật nhiều.
 * Dùng chính các hàm nghiệp vụ (giá, tồn kho, tổng tiền tính từ DB như dữ liệu thật), rồi lùi ngày tạo theo `day` của tệp mẫu.
 * Ghi mọi bản ghi gốc vào sample_records để gắn nhãn và xóa sạch.
 */
export async function loadSampleData(tx: Tx, tenantId: string, actor: Actor) {
  const status = await sampleStatus(tx, tenantId);
  if (!status.canLoad) throw invalid(`Không nạp được dữ liệu mẫu: ${status.reason}`);
  const t = await tx.selectFrom('tenants').select(['industry']).where('id', '=', tenantId).executeTakeFirstOrThrow();
  const pack = industryPack(t.industry);
  const s: SampleFile = SAMPLES[pack.key];
  const r = rng(20261205 + pack.key.length);
  const batchId = newId();
  await tx.insertInto('sample_batches').values({ tenant_id: tenantId, id: batchId, industry: pack.key, created_by: actor.id }).execute();
  const records: { table_name: string; record_id: string }[] = [];
  const rec = (table: string, id: string) => { records.push({ table_name: table, record_id: id }); return id; };

  // Chi nhánh, nhân viên mẫu (không có tài khoản đăng nhập, email @example.vn)
  const branch: Record<string, string> = {};
  for (const b of s.branches) {
    branch[b.ref] = rec('branches', newId());
    await tx.insertInto('branches').values({ tenant_id: tenantId, id: branch[b.ref]!, name: b.name }).execute();
  }
  const firstBranch = Object.values(branch)[0] ?? null;
  const user: Record<string, string> = {};
  const usedEmails = new Set<string>();
  for (const u of s.users) {
    let email = `${removeVietnameseTones(u.fullName).toLowerCase().replace(/[^a-z]+/g, '.').replace(/^\.|\.$/g, '')}@example.vn`;
    while (usedEmails.has(email)) email = email.replace('@', '1@');
    usedEmails.add(email);
    user[u.ref] = rec('users', newId());
    await tx.insertInto('users').values({
      tenant_id: tenantId, id: user[u.ref]!, email, full_name: u.fullName, role: ROLES.has(u.role) ? u.role : 'sales',
      branch_id: u.branch ? branch[u.branch] ?? null : null, external_id: null, status: 'active',
    }).execute();
  }
  const uid = (ref?: string | null) => (ref ? user[ref] : undefined);

  // Sản phẩm: danh sách viết tay hoặc quy tắc sinh (bất động sản: mỗi căn là một sản phẩm tồn 1)
  const cats = new Map((await tx.selectFrom('product_categories').select(['id', 'name']).where('tenant_id', '=', tenantId).execute()).map((c) => [c.name, c.id]));
  const product: Record<string, { id: string; trackStock: boolean }> = {};
  const addProduct = async (p: { sku: string; name: string; category: string; unit: string; priceVnd: number; costVnd?: number | null; trackStock: boolean; description?: string; stock: Record<string, number> }) => {
    const row = await createProduct(tx, tenantId, {
      sku: p.sku, name: p.name, priceVnd: p.priceVnd, costVnd: p.costVnd ?? null, unit: p.unit, categoryId: cats.get(p.category) ?? null,
      trackStock: p.trackStock, description: p.description ?? null,
    }, actor, { branchId: firstBranch });
    product[p.sku] = { id: rec('products', row.id), trackStock: p.trackStock };
    if (p.trackStock) for (const [b, qty] of Object.entries(p.stock)) if (qty > 0 && branch[b]) await receiveStock(tx, tenantId, { productId: row.id, branchId: branch[b], quantity: qty, reason: 'Tồn đầu (dữ liệu mẫu)' }, actor, 'opening');
  };
  for (const p of s.products ?? []) {
    const extra = [p.durationMin ? `Thời lượng ${p.durationMin} phút` : '', p.sessions ? `Gói ${p.sessions} buổi` : ''].filter(Boolean).join('. ');
    await addProduct({ ...p, trackStock: p.trackStock ?? !!p.stock, description: extra || undefined, stock: p.stock ?? {} });
  }
  const unitSkus: string[] = [];
  // BĐS 2: căn gắn dự án, block, tầng; thông tin căn ghi vào trường căn chuẩn của gói (loại căn, diện tích, hướng, giá trước VAT...)
  const unitPlace: Record<string, { project: string; block: string; floor: number }> = {};
  const samplePlans: Record<string, { standardId: string; fastId: string }> = {};
  if (s.productsGenerator) {
    const g = s.productsGenerator;
    const productKeys = new Set((await listCustomFields(tx, 'product')).map((f) => f.key));
    const DIRS = new Set(['Đông', 'Tây', 'Nam', 'Bắc', 'Đông Nam', 'Đông Bắc', 'Tây Nam', 'Tây Bắc']);
    const VIEW: Record<string, { view: string[]; huong: string }> = { 'Hướng sông': { view: ['Sông'], huong: 'Đông' }, 'Nội khu': { view: ['Nội khu', 'Hồ bơi'], huong: 'Tây' } };
    for (const pj of g.projects) {
      const pname = pj.category.replace(/^Dự án\s+/i, '');
      const project = await createProject(tx, tenantId, {
        code: pj.code, name: pname, developer: pj.code === 'SG' ? 'Công ty CP Địa ốc Sky (mẫu)' : 'Công ty TNHH Riverside (mẫu)', location: pj.code === 'SG' ? 'TP Thủ Đức, TP HCM' : 'Quận 7, TP HCM',
        propertyType: 'apartment', legalStatus: 'Đã có giấy phép xây dựng, đủ điều kiện mở bán (mẫu)', progress: 'Đang thi công phần thân',
        handoverDate: `${new Date().getUTCFullYear() + 2}-06-30`, brokerFeePct: pj.code === 'SG' ? 3 : 2.5, status: 'selling',
        salesPolicy: 'Đặt cọc 50 triệu giữ căn. Thanh toán theo tiến độ hoặc thanh toán nhanh chiết khấu 5% (mẫu).',
      }, actor);
      rec('re_projects', project.id);
      samplePlans[project.id] = await seedSamplePricing(tx, tenantId, project.id, actor);
      const blockIds: Record<string, string> = {};
      for (const b of pj.blocks) blockIds[b] = (await saveBlock(tx, tenantId, project.id, null, { name: b, kind: 'block', floors: Math.max(...pj.floors) }, actor)).id;
      for (const block of pj.blocks) for (const floor of pj.floors) for (const u of pj.unitsPerFloor) {
        const sku = g.skuPattern.replace('{code}', pj.code).replace('{block}', block).replace('{floor2}', String(floor).padStart(2, '0')).replace('{no}', u.no);
        const price = Math.round(pj.pricePerM2Vnd * u.areaM2 * (1 + 0.005 * floor) * (g.directionFactor[u.direction] ?? 1) / 1_000_000) * 1_000_000;
        const name = g.namePattern.replace('{sku}', sku).replace('{type}', u.type).replace('{area}', String(u.areaM2)).replace('{areaM2}', String(u.areaM2))
          .replace('{direction}', u.direction).replace('{floor}', String(floor)).replace('{no}', u.no).replace('{code}', pj.code).replace('{project}', pj.category).replace('{block}', block);
        // Mỗi căn tồn 1, nằm ở văn phòng bán căn đó (theo đơn mẫu), còn lại ở văn phòng đầu
        const office = (s.orders ?? []).find((o) => o.items.some((i) => i.sku === sku))?.branch ?? Object.keys(branch)[0]!;
        unitSkus.push(sku);
        await addProduct({ sku, name, category: pj.category, unit: 'căn', priceVnd: price, trackStock: true, stock: { [office]: 1 },
          description: `${pj.category}, block ${block}, tầng ${floor}, ${u.type}, ${u.areaM2} m², hướng ${u.direction}` });
        const beforeVat = Math.round(price / 1.12 / 1000) * 1000;
        const pn = Number(u.type.match(/\d/)?.[0] ?? 1);
        const custom: Record<string, unknown> = {
          loai_can: u.type, so_phong_ngu: pn, so_wc: pn >= 2 ? 2 : 1, dt_thong_thuy: u.areaM2, dt_tim_tuong: Math.round(u.areaM2 * 1.08 * 10) / 10,
          huong_ban_cong: DIRS.has(u.direction) ? u.direction : VIEW[u.direction]?.huong, view: DIRS.has(u.direction) ? ['Nội khu'] : VIEW[u.direction]?.view,
          gia_truoc_vat: beforeVat, tien_vat: Math.round(beforeVat * 0.1), phi_bao_tri: price - beforeVat - Math.round(beforeVat * 0.1),
        };
        const known = Object.fromEntries(Object.entries(custom).filter(([k, v]) => productKeys.has(k) && v !== undefined));
        await updateProduct(tx, tenantId, product[sku]!.id, { projectId: project.id, blockId: blockIds[block], floor: String(floor), ...(Object.keys(known).length ? { custom: known } : {}) }, actor);
        unitPlace[sku] = { project: project.id, block, floor };
      }
    }
  }

  // Khách: viết tay ("có câu chuyện") rồi sinh thêm cho đủ contactCount, SĐT đầu 0100 (không thuộc nhà mạng nào)
  const contact: Record<string, string> = {};
  const contactCreated: { id: string; day: number }[] = [];
  const city = (b?: string) => s.branches.find((x) => x.ref === b)?.city ?? s.branches[0]?.city ?? 'hcm';
  const addContact = async (c: { fullName: string; gender?: string; phone?: string; email?: string; branch?: string; owner?: string | null; custom?: Record<string, unknown>; address?: string; tags?: string[] }, day: number) => {
    const row = await createContact(tx, tenantId, {
      fullName: c.fullName, phone: c.phone, email: c.email, gender: c.gender ? GENDER[c.gender] : undefined, custom: c.custom, address: c.address, tags: c.tags,
    }, actor, { branchId: c.branch ? branch[c.branch] ?? firstBranch : firstBranch, skipRequired: true, trustedCustom: true });
    if (c.owner && uid(c.owner)) await tx.updateTable('contacts').set({ owner_id: uid(c.owner)! }).where('id', '=', row.id).execute();
    contactCreated.push({ id: row.id, day });
    return rec('contacts', row.id);
  };
  for (const c of s.contacts) contact[c.ref] = await addContact({ ...c, tags: c.note ? ['Khách quen'] : undefined }, -r.int(30, 180));
  const share = (SAMPLE_NAMES.distribution.femaleShare as Record<string, number>)[pack.key] ?? 0.6;
  const generated: string[] = [];
  let phoneNo = 500;
  // Người phụ trách khách sinh thêm: xoay vòng nhân viên vai sale (theo vai trong file mẫu), ưu tiên cùng chi nhánh với khách
  const salesRefs = s.users.filter((u) => u.role === 'sales').map((u) => u.ref);
  const turn: Record<string, number> = {};
  const nextOwner = (b: string) => {
    const same = s.users.filter((u) => u.role === 'sales' && u.branch === b).map((u) => u.ref);
    const pool = same.length ? same : salesRefs;
    if (!pool.length) return null;
    const key = same.length ? b : '*';
    turn[key] = (turn[key] ?? 0) + 1;
    return pool[(turn[key]! - 1) % pool.length]!;
  };
  // Giá trị trường riêng: lấy từ các bản ghi viết tay của file mẫu (chữ), còn lại theo kiểu trường của gói ngành
  const pool = new Map<string, unknown[]>();
  for (const x of [...s.contacts, ...(s.leads ?? []), ...(s.deals ?? []), ...(s.orders ?? [])] as { custom?: Record<string, unknown> }[]) {
    for (const [k, v] of Object.entries(x.custom ?? {})) if (typeof v === 'string' && v.trim()) pool.set(k, [...(pool.get(k) ?? []), v]);
  }
  const isoDay = (d: Date) => new Date(d.getTime() + 7 * 3_600_000).toISOString().slice(0, 10);
  const fieldValue = (f: (typeof pack.customFields)[number], base: Date): unknown => {
    switch (f.type) {
      case 'select': return f.options?.length ? r.pick(f.options) : undefined;
      case 'multiselect': return f.options?.length ? [...new Set([r.pick(f.options), r.pick(f.options)])] : undefined;
      case 'boolean': return r.next() < 0.5;
      case 'number': return r.int(1, 10);
      case 'money': return r.int(50, 500) * 1_000_000;
      case 'percent': return r.int(5, 70);
      case 'user': case 'ref': case 'file': case 'formula': return undefined;
      // Ngày của khách (ngày sinh) lùi 18–60 năm; ngày của đơn, cơ hội là ngày sắp tới tính từ bản ghi
      case 'date': return isoDay(f.entity === 'contact' ? new Date(base.getTime() - r.int(18 * 365, 60 * 365) * 86_400_000) : new Date(base.getTime() + r.int(3, 60) * 86_400_000));
      default: { const vals = pool.get(f.key); return vals?.length ? r.pick(vals) : undefined; }
    }
  };
  /** Trường riêng cho khoảng nửa số bản ghi sinh thêm của một loại (gồm cả trường nhạy cảm) */
  const customFor = (entity: string, base: Date) => {
    const defs = pack.customFields.filter((f) => f.entity === entity);
    if (!defs.length || r.next() >= 0.5) return undefined;
    const out = Object.fromEntries(defs.map((f) => [f.key, fieldValue(f, base)]).filter(([, v]) => v !== undefined));
    return Object.keys(out).length ? out : undefined;
  };
  /** Ghi trường tùy chỉnh vào đúng cột custom của bản ghi mẫu (A6: không nhét vào ô chữ nữa) */
  const TABLE = { lead: 'leads', deal: 'deals', order: 'orders' } as const;
  const setCustom = async (entity: 'lead' | 'deal' | 'order', id: string, values: Record<string, unknown> | undefined) => {
    if (!values || !Object.keys(values).length) return;
    const cur = ((await (tx.selectFrom(TABLE[entity]) as any).select('custom').where('id', '=', id).executeTakeFirst())?.custom ?? {}) as Record<string, unknown>;
    const known = new Set((await listCustomFields(tx, entity as CustomEntity)).map((d) => d.key));
    const input = Object.fromEntries(Object.entries(values).filter(([k]) => known.has(k)));
    const custom = await resolveCustom(tx, entity, input, cur, { trusted: true, recordId: id });
    await (tx.updateTable(TABLE[entity]) as any).set({ custom: json(custom) }).where('id', '=', id).execute();
  };
  /** Giá trị mẫu cho trường bắt buộc theo giai đoạn còn trống (ví dụ CCCD người mua khi giao dịch mẫu đã ở Đặt cọc) */
  const sampleFor = (key: string, type: string): unknown => {
    if (/cccd|cmnd|can_cuoc/.test(key) && type === 'text') return `0791${String(r.int(10_000_000, 99_999_999))}`;
    const f = pack.customFields.find((x) => x.key === key);
    return f ? fieldValue(f, new Date()) : undefined;
  };
  const fillForStage = async (dealId: string, stageId: string, pipelineId: string) => {
    try { await assertStageFields(tx, 'deal', (await tx.selectFrom('deals').select('custom').where('id', '=', dealId).executeTakeFirstOrThrow()).custom, stageId, { pipelineId }); return; }
    catch (e) { if (!(e instanceof DomainError)) throw e; }
    const defs = (await listCustomFields(tx, 'deal')).filter((d) => d.requiredAt.length);
    await setCustom('deal', dealId, Object.fromEntries(defs.map((d) => [d.key, sampleFor(d.key, d.type)]).filter(([, v]) => v !== undefined)));
  };
  for (let i = s.contacts.length; i < s.contactCount; i++) {
    const female = r.next() < share;
    const pool = female ? SAMPLE_NAMES.female : SAMPLE_NAMES.male;
    const fullName = `${r.pick(SAMPLE_NAMES.familyNames)} ${r.pick(pool.middle)} ${r.pick(pool.given)}`;
    const b = r.pick(Object.keys(branch));
    const addr = (SAMPLE_NAMES.addresses as Record<string, { streets: readonly string[]; districts: readonly string[] }>)[city(b)] ?? SAMPLE_NAMES.addresses.hcm;
    const phone = `0100${String(phoneNo++).padStart(6, '0')}`;
    // Một nửa khách sinh thêm có email mẫu (tên miền example.vn, không gửi thật) để chạy thử chiến dịch email
    const email = i % 2 === 0 ? `${removeVietnameseTones(fullName).toLowerCase().replace(/[^a-z]+/g, '.').replace(/^\.|\.$/g, '')}.${i}@example.vn` : undefined;
    generated.push(await addContact({
      fullName, gender: female ? 'f' : 'm', phone, email, branch: b, owner: nextOwner(b), custom: customFor('contact', new Date()),
      address: `${r.int(1, 399)} ${r.pick(addr.streets)}, ${r.pick(addr.districts)}`,
    }, -r.int(1, 180)));
  }
  // Cặp trùng để thử gộp (M2): cùng SĐT, tên viết khác
  for (let i = 0; i < Math.min(SAMPLE_NAMES.distribution.duplicatePairs, generated.length); i++) {
    const src = await tx.selectFrom('contacts').select(['full_name', 'phone', 'owner_id']).where('id', '=', generated[i]!).executeTakeFirstOrThrow();
    const dup = await addContact({ fullName: removeVietnameseTones(src.full_name), phone: src.phone ?? undefined }, -r.int(1, 30));
    if (src.owner_id) await tx.updateTable('contacts').set({ owner_id: src.owner_id }).where('id', '=', dup).execute();
  }

  // Lead
  const lead: Record<string, string> = {};
  const leadContact: Record<string, string> = {};
  for (const l of s.leads ?? []) {
    const cid = l.contact ? contact[l.contact] : l.newContact ? await addContact({ ...l.newContact }, l.day) : undefined;
    if (!cid) continue;
    const res = await captureLead(tx, tenantId, { contactId: cid, source: l.source, need: l.need, estimatedValueVnd: l.estimatedValueVnd ?? undefined, ownerId: uid(l.owner) }, actor);
    lead[l.ref] = rec('leads', res.lead.id);
    leadContact[l.ref] = cid;
    // Nhu cầu theo ngành ghi vào đúng trường của lead (ngân sách, khu vực...), lọc và ghép căn được
    const leadUnit = l.unitSku && product[l.unitSku] ? product[l.unitSku]!.id : undefined;
    const leadRefs = leadUnit ? Object.fromEntries((await listCustomFields(tx, 'lead')).filter((f) => f.type === 'ref' && f.refEntity === 'product').map((f) => [f.key, leadUnit])) : {};
    await setCustom('lead', res.lead.id, { ...leadRefs, ...(l.custom ?? {}) });
    if (l.status === 'contacted' || l.status === 'working') await setLeadStatus(tx, tenantId, res.lead.id, { status: 'working' }, actor);
    const created = l.firstContactOverdue ? new Date(at(l.day, l.time).getTime() - 6 * 3600_000) : at(l.day, l.time);
    await tx.updateTable('leads').set({
      created_at: created,
      ...(l.firstContactOverdue ? { first_contact_due_at: new Date(created.getTime() + 3600_000), first_contacted_at: null } : {}),
    }).where('id', '=', res.lead.id).execute();
  }

  // Giữ chỗ căn (bất động sản): người giữ là nhân viên mẫu phụ trách
  const addHold = async (sku: string, contactId: string, hours: number, holder: string | undefined, dealId?: string) => {
    const h = await holdUnit(tx, tenantId, { productId: product[sku]!.id, contactId, dealId, hours, note: 'Dữ liệu mẫu' }, holder ? { type: 'user', id: holder } : actor, { unlimited: true });
    rec('unit_holds', h.id);
  };

  // Cơ hội: giá trị lấy từ sản phẩm (không ghi số tay khi có sản phẩm)
  const pipeline = await tx.selectFrom('pipelines').select('id').where('tenant_id', '=', tenantId).orderBy('position').executeTakeFirstOrThrow();
  const stages = await tx.selectFrom('pipeline_stages').select(['id', 'name', 'is_won', 'is_lost']).where('pipeline_id', '=', pipeline.id).execute();
  const lostReason = await tx.selectFrom('sales_reasons').select('id').where('tenant_id', '=', tenantId).where('kind', '=', 'deal_lost').where('needs_note', '=', false).orderBy('position').executeTakeFirst();
  const deal: Record<string, string> = {};
  for (const d of s.deals ?? []) {
    const cid = d.contact ? contact[d.contact] : d.fromLead ? leadContact[d.fromLead] : undefined;
    if (!cid) continue;
    const items = (d.items ?? []).concat(d.unitSku ? [{ sku: d.unitSku, quantity: 1 }] : []).filter((i) => product[i.sku]);
    let id: string;
    if (d.fromLead && lead[d.fromLead]) {
      id = (await convertLeadToDeal(tx, tenantId, lead[d.fromLead]!, { pipelineId: pipeline.id, title: d.title, amountVnd: items.length ? undefined : d.amountVnd ?? undefined }, actor)).deal.id;
    } else {
      id = (await createDeal(tx, tenantId, { title: d.title, contactId: cid, pipelineId: pipeline.id, amountVnd: items.length ? 0 : d.amountVnd ?? 0,
        expectedCloseDate: d.expectedCloseDay !== undefined ? at(d.expectedCloseDay).toISOString().slice(0, 10) : undefined }, actor, { ownerId: uid(d.owner) ?? null })).id;
    }
    deal[d.ref] = rec('deals', id);
    if (items.length) await setDealItems(tx, tenantId, id, { items: items.map((i) => ({ productId: product[i.sku]!.id, quantity: i.quantity, discountPct: i.discountPct ?? 0 })) }, actor, { unlimitedDiscount: true });
    // Trường của giao dịch mẫu: mã căn lấy từ căn đang giao dịch, trường liên kết tới sản phẩm trỏ vào căn đó
    const unit = d.unitSku && product[d.unitSku] ? product[d.unitSku]!.id : undefined;
    const dealDefs = await listCustomFields(tx, 'deal');
    await setCustom('deal', id, {
      ...(unit ? Object.fromEntries(dealDefs.filter((f) => f.type === 'ref' && f.refEntity === 'product').map((f) => [f.key, unit])) : {}),
      ...(d.unitSku && dealDefs.some((f) => f.key === 'ma_can') ? { ma_can: d.unitSku } : {}),
      ...((d as { depositVnd?: number }).depositVnd && dealDefs.some((f) => f.key === 'tien_coc') ? { tien_coc: (d as { depositVnd?: number }).depositVnd } : {}),
      ...(d.custom ?? {}),
    });
    const st = stages.find((x) => x.name === d.stage);
    if (st && !st.is_lost) await fillForStage(id, st.id, pipeline.id);
    if (st && !(await tx.selectFrom('deals').select('stage_id').where('id', '=', id).where('stage_id', '=', st.id).executeTakeFirst())) {
      await moveDealStage(tx, tenantId, id, st.is_lost ? { stageId: st.id, reasonId: lostReason?.id } : { stageId: st.id }, actor);
    }
    if (d.owner && uid(d.owner)) await tx.updateTable('deals').set({ owner_id: uid(d.owner)! }).where('id', '=', id).execute();
    await tx.updateTable('deals').set({ created_at: at(d.day), stage_changed_at: at(Math.min(0, d.day + 1)) }).where('id', '=', id).execute();
    // Giao dịch ở bước giữ chỗ: giữ căn cho khách với hạn trong mẫu (Q2)
    if (d.holdExpiresInHours && d.unitSku && product[d.unitSku]) await addHold(d.unitSku, cid, d.holdExpiresInHours, uid(d.owner), id);
  }

  // Báo giá: người tạo là sale phụ trách khách (không có thì chủ cửa hàng)
  const ownerActor = async (contactId: string): Promise<Actor> => {
    const o = (await tx.selectFrom('contacts').select('owner_id').where('id', '=', contactId).executeTakeFirst())?.owner_id;
    return o ? { type: 'user', id: o } : actor;
  };
  for (const q of s.quotes ?? []) {
    const dealRow = q.deal ? deal[q.deal] : undefined;
    const cid = q.contact ? contact[q.contact] : dealRow ? (await tx.selectFrom('deals').select('contact_id').where('id', '=', dealRow).executeTakeFirst())?.contact_id : undefined;
    const items = q.items.filter((i) => product[i.sku]);
    if (!cid || !items.length) continue;
    const row = await createQuote(tx, tenantId, {
      contactId: cid, dealId: dealRow ?? null, note: q.note ?? null, validUntil: at(q.day + (q.validDays ?? 15)).toISOString().slice(0, 10),
      items: items.map((i) => ({ productId: product[i.sku]!.id, quantity: i.quantity, discountPct: i.discountPct })),
    }, await ownerActor(cid), { unlimitedDiscount: true }) as { id: string };
    rec('quotes', row.id);
    if (q.status === 'sent' || q.status === 'rejected') await tx.updateTable('quotes').set({ status: 'sent' } as never).where('id', '=', row.id).execute();
    if (q.status === 'rejected') await rejectQuote(tx, tenantId, row.id, { note: q.rejectNote }, actor);
    await tx.updateTable('quotes').set({ created_at: at(q.day) } as never).where('id', '=', row.id).execute();
  }

  // Đơn hàng: viết tay và sinh thêm trong daysBack ngày; trạng thái đi qua đúng các bước (giữ, trừ tồn), tiền thu ghi như thật
  const cancelReasons = await tx.selectFrom('sales_reasons').select(['id', 'label']).where('tenant_id', '=', tenantId).where('kind', '=', 'order_cancelled').execute();
  const addOrder = async (o: { contact: string; deal?: string; branch?: string; day: number; status: string; generated?: boolean; paid?: string; paidPct?: number; paidAmountVnd?: number; items: { sku: string; quantity: number; discountPct?: number }[]; note?: string; cancelReason?: string }) => {
    const items = o.items.filter((i) => product[i.sku]);
    if (!items.length) return;
    const row = await createOrder(tx, tenantId, { contactId: o.contact, note: o.note, items: items.map((i) => ({ productId: product[i.sku]!.id, quantity: i.quantity, discountPct: i.discountPct })) } as never,
      actor, { branchId: o.branch ? branch[o.branch] ?? firstBranch : firstBranch, unlimitedDiscount: true } as never) as { id: string; total_vnd: string | number };
    rec('orders', row.id);
    // Trường của đơn ghi trước khi chuyển trạng thái (trường bắt buộc từ "Đã xác nhận" phải có trước)
    await setCustom('order', row.id, o.generated ? customFor('order', at(o.day, '10:00')) : undefined);
    if (o.deal) await tx.updateTable('orders').set({ deal_id: o.deal }).where('id', '=', row.id).execute();
    const total = Number((await tx.selectFrom('orders').select('total_vnd').where('id', '=', row.id).executeTakeFirstOrThrow()).total_vnd);
    const when = at(o.day, '10:00');
    if (o.status === 'cancelled') {
      const reason = cancelReasons.find((c) => c.label === o.cancelReason) ?? cancelReasons[0]!;
      await cancelOrder(tx, tenantId, row.id, { reasonId: reason.id, note: reason.label === 'Khác' ? o.cancelReason ?? 'Dữ liệu mẫu' : undefined }, actor);
    } else if (o.status !== 'draft') {
      await confirmOrder(tx, tenantId, row.id, actor);
      if (o.status === 'shipped' || o.status === 'completed') await shipOrder(tx, tenantId, row.id, actor);
      if (o.status === 'completed') await completeOrder(tx, tenantId, row.id, actor);
    }
    const amount = o.paid === 'full' ? total : o.paid === 'partial' ? (o.paidAmountVnd ?? Math.round(total * (o.paidPct ?? 50) / 100 / 1000) * 1000) : 0;
    if (amount > 0 && o.status !== 'cancelled') {
      await recordPayment(tx, tenantId, row.id, { amountVnd: Math.min(amount, total), method: 'transfer', reference: `MAU-${row.id}`, note: 'Dữ liệu mẫu', paidAt: when.toISOString() }, actor);
    }
    // Mốc trạng thái theo ngày đơn mẫu (không phải lúc nạp) để công nợ có khoản quá hạn
    const stamp = (col: string) => sql`case when ${sql.ref(col)} is null then null else ${when}::timestamptz end`;
    await tx.updateTable('orders').set({
      created_at: when, updated_at: when, confirmed_at: stamp('confirmed_at'), shipped_at: stamp('shipped_at'), completed_at: stamp('completed_at'), cancelled_at: stamp('cancelled_at'),
    } as never).where('id', '=', row.id).execute();
  };
  for (const o of s.orders ?? []) {
    const cid = o.contact ? contact[o.contact] : o.deal && deal[o.deal] ? (await tx.selectFrom('deals').select('contact_id').where('id', '=', deal[o.deal]!).executeTakeFirst())?.contact_id : undefined;
    if (cid) await addOrder({ ...o, contact: cid, deal: o.deal ? deal[o.deal] : undefined });
  }
  if (s.generatedOrders && generated.length) {
    const g = s.generatedOrders;
    const pickable = Object.entries(product).filter(([, p]) => !p.trackStock).map(([sku]) => sku);
    const stocked = (s.products ?? []).filter((p) => p.stock && Object.values(p.stock).some((q) => q >= 10)).map((p) => p.sku);
    const pool = [...pickable, ...stocked];
    const mix = Object.entries(g.paidMix);
    for (let i = 0; i < g.count && pool.length; i++) {
      const n = r.int(g.itemsPerOrder[0], g.itemsPerOrder[1]);
      const skus = [...new Set(Array.from({ length: n }, () => r.pick(pool)))];
      let x = r.next(); const paid = mix.find(([, w]) => (x -= w) < 0)?.[0] ?? 'full';
      const day = -r.int(1, g.daysBack);
      await addOrder({ contact: r.pick(generated), day, status: day < -5 ? 'completed' : 'confirmed', paid, items: skus.map((sku) => ({ sku, quantity: 1 })), generated: true });
    }
  }

  // Giỏ hàng bất động sản: phân trạng thái căn theo statusMix (còn, đang giữ chỗ, đã cọc, đã bán) cho các căn chưa có trong câu chuyện
  const mix = s.productsGenerator?.statusMix;
  if (mix && unitSkus.length && generated.length) {
    const used = new Set([...(s.orders ?? []).flatMap((o) => o.items.map((i) => i.sku)), ...(s.deals ?? []).map((d) => d.unitSku).filter(Boolean) as string[]]);
    const free = unitSkus.filter((k) => !used.has(k));
    const sales = s.users.filter((u) => u.role === 'sales').map((u) => uid(u.ref)).filter(Boolean) as string[];
    // Trộn ổn định theo hạt giống rồi cắt theo tỉ lệ
    for (let i = free.length - 1; i > 0; i--) { const j = r.int(0, i); [free[i], free[j]] = [free[j]!, free[i]!]; }
    const n = (share?: number) => Math.round(unitSkus.length * (share ?? 0));
    for (const sku of free.splice(0, n(mix.sold))) {
      await addOrder({ contact: r.pick(generated), day: -r.int(30, 200), status: 'completed', paid: 'partial', paidPct: r.pick([30, 50, 70, 95]), items: [{ sku, quantity: 1 }], note: 'Hợp đồng mua bán, thanh toán theo đợt' });
    }
    for (const sku of free.splice(0, n(mix.deposited))) {
      await addOrder({ contact: r.pick(generated), day: -r.int(1, 25), status: 'confirmed', paid: 'partial', paidAmountVnd: r.pick([50, 100, 200]) * 1_000_000, items: [{ sku, quantity: 1 }], note: 'Đặt cọc' });
    }
    for (const sku of free.splice(0, n(mix.held))) {
      await addHold(sku, r.pick(generated), r.int(4, 48), sales.length ? r.pick(sales) : undefined);
    }
  }

  // Phiếu tính giá mẫu (BĐS 3): sale giữ chỗ lập phiếu cho khách đang giữ; một phiếu chiết khấu thêm đang chờ quản lý duyệt
  if (s.productsGenerator && unitSkus.length) {
    const holds = await tx.selectFrom('unit_holds as h').innerJoin('products as p', 'p.id', 'h.product_id').select(['h.product_id', 'h.contact_id', 'h.held_by', 'p.project_id', 'p.price_vnd'])
      .where('h.status', '=', 'active').where('p.project_id', 'is not', null).where('h.held_by', 'is not', null).orderBy('p.sku').limit(2).execute();
    for (const [i, h] of holds.entries()) {
      const plans = samplePlans[h.project_id!];
      if (!plans) continue;
      const open = (await listDiscounts(tx, h.project_id!, { activeOnly: true })).find((d) => d.name === 'Mở bán đợt 1');
      const extra = i === 1 ? Math.round(Number(h.price_vnd) * 0.015 / 1_000_000) * 1_000_000 : 0;
      const sheet = await createPriceSheet(tx, tenantId, {
        productId: h.product_id, contactId: h.contact_id, planId: i === 0 ? plans.standardId : plans.fastId, discountIds: open ? [open.id] : [],
        extraDiscountVnd: extra, extraReason: extra ? 'Khách so sánh với dự án lân cận, xin thêm 1,5% để chốt cọc trong tuần (mẫu)' : null,
      }, { type: 'user', id: h.held_by! });
      rec('re_price_sheets', sheet.id);
    }
  }

  // Trạng thái đặt tay mẫu (BĐS 2): tầng cao nhất block cuối của dự án đầu chưa mở bán, một căn chủ đầu tư khoá
  if (s.productsGenerator && unitSkus.length) {
    const first = s.productsGenerator.projects[0]!;
    const top = Math.max(...first.floors);
    const lastBlock = first.blocks[first.blocks.length - 1]!;
    const ids = unitSkus.filter((k) => unitPlace[k]?.block === lastBlock && unitPlace[k]?.floor === top && unitPlace[k]?.project).map((k) => product[k]!.id);
    const st = await unitStates(tx, ids);
    const free = ids.filter((id) => st.get(id)?.phase === 'open');
    if (free.length) await tx.updateTable('products').set({ unit_status: 'not_open' }).where('id', 'in', free.slice(0, -1).length ? free.slice(0, -1) : free).execute();
    if (free.length > 1) await tx.updateTable('products').set({ unit_status: 'locked' }).where('id', '=', free[free.length - 1]!).execute();
  }

  // Việc, lịch hẹn (trước khi có M7, lịch hẹn là việc có hạn đúng giờ hẹn)
  const taskTypes = new Map(pack.taskTypes.map((tt) => [tt.key, tt.name]));
  await ensureTaskTypes(tx, tenantId);
  const typeIds = new Map((await tx.selectFrom('task_types').select(['id', 'code']).where('tenant_id', '=', tenantId).execute()).map((t) => [t.code, t.id]));
  const addTask = async (p: { title: string; kind?: string; type?: string; contact?: string | null; assignee?: string | null; due: Date; done?: boolean; ref?: { type: string; id: string } }) => {
    const id = rec('tasks', newId());
    // Mã loại trong gói ngành trùng mã loại việc; lịch hẹn cũ (kind appointment) gắn loại hẹn đầu tiên của ngành
    const code = p.type ?? (p.kind === 'appointment' ? pack.taskTypes.find((tt) => tt.appointment)?.key : p.kind);
    await tx.insertInto('tasks').values({
      tenant_id: tenantId, id, title: p.title.slice(0, 200), contact_id: p.contact ?? null, assignee_id: p.assignee ?? null, due_at: p.due,
      status: p.done ? 'done' : 'open', created_by_type: 'system', source: 'system', kind: p.kind ?? null, ref_type: p.ref?.type ?? null, ref_id: p.ref?.id ?? null,
      type_id: (code && typeIds.get(code)) ?? null, completed_at: p.done ? p.due : null,
    }).execute();
  };
  for (const tk of s.tasks ?? []) {
    const cid = tk.contact ? contact[tk.contact] : tk.lead ? leadContact[tk.lead] : tk.deal && deal[tk.deal] ? (await tx.selectFrom('deals').select('contact_id').where('id', '=', deal[tk.deal]!).executeTakeFirst())?.contact_id : undefined;
    await addTask({ title: tk.title, kind: tk.type, contact: cid ?? null, assignee: uid(tk.owner) ?? null, due: at(tk.day, tk.time), done: tk.done,
      ref: tk.deal && deal[tk.deal] ? { type: 'deal', id: deal[tk.deal]! } : tk.lead && lead[tk.lead] ? { type: 'lead', id: lead[tk.lead]! } : undefined });
  }
  const contactName = async (id: string) => (await tx.selectFrom('contacts').select('full_name').where('id', '=', id).executeTakeFirstOrThrow()).full_name;
  // Lịch hẹn mẫu (M7): ghi vào bảng appointments để hiện ở trang Lịch hẹn theo từng nhân viên.
  // Lịch đã qua: Xong hoặc Không đến; lịch tới: Đã đặt. Xóa mẫu thì xóa theo khách (contact_id), gồm cả tin nhắc khách.
  const typeMinutes = new Map((await tx.selectFrom('task_types').select(['code', 'default_minutes']).where('tenant_id', '=', tenantId).execute()).map((t) => [t.code, t.default_minutes]));
  const addAppointment = async (p: { type?: string; contact: string; staff: string | null; starts: Date; note?: string; noShow?: boolean }) => {
    const id = rec('appointments', newId());
    const typeName = (p.type && taskTypes.get(p.type)) ?? 'Lịch hẹn';
    const minutes = (p.type && typeMinutes.get(p.type)) || 60;
    const past = p.starts.getTime() + minutes * 60_000 < Date.now();
    const status = !past ? 'booked' : p.noShow ? 'no_show' : 'done';
    await tx.insertInto('appointments').values({
      tenant_id: tenantId, id, type_id: (p.type && typeIds.get(p.type)) ?? null, contact_id: p.contact, staff_id: p.staff, branch_id: firstBranch,
      title: `${typeName}: ${await contactName(p.contact)}`.slice(0, 200), starts_at: p.starts, ends_at: new Date(p.starts.getTime() + minutes * 60_000),
      status, note: p.note ?? null, source: 'system', ref_type: null, ref_id: null, outcome: null, cancel_reason: null, created_by: null,
      ...(status === 'done' && { checked_in_at: p.starts, completed_at: new Date(p.starts.getTime() + minutes * 60_000) }),
    }).execute();
  };
  const apptType = pack.taskTypes.find((tt) => tt.appointment)?.key;
  for (const a of s.appointments ?? []) {
    const cid = a.contact ? contact[a.contact] : a.fromLead ? leadContact[a.fromLead] : undefined;
    if (!cid) continue;
    await addAppointment({ type: a.type ?? apptType, contact: cid, staff: uid(a.staff) ?? null, starts: at(a.day, a.time), note: a.note, noShow: a.status === 'no_show' });
  }
  if (s.generatedAppointments && generated.length) {
    const g = s.generatedAppointments;
    const staff = s.users.filter((u) => u.role === 'sales' || u.role === 'support').map((u) => user[u.ref]!);
    const [h0] = g.workHours[0].split(':').map(Number);
    const [h1] = g.workHours[1].split(':').map(Number);
    // Mỗi nhân viên một giờ trống riêng để không chồng lịch; vài lịch hôm nay để trang Lịch có việc ngay
    const busy = new Set<string>();
    for (let i = 0; i < g.count && staff.length; i++) {
      const day = i < Math.min(4, g.count) ? 0 : r.int(g.daysRange[0], g.daysRange[1]);
      const who = r.pick(staff);
      let time = '';
      for (let k = 0; k < 8; k++) {
        time = `${String(r.int(h0!, h1! - 1)).padStart(2, '0')}:${r.next() < 0.5 ? '00' : '30'}`;
        if (!busy.has(`${who}|${day}|${time}`)) break;
      }
      busy.add(`${who}|${day}|${time}`);
      await addAppointment({ type: apptType, contact: r.pick(generated), staff: who, starts: at(day, time), noShow: r.next() < g.noShowShare });
    }
  }

  // M12a: bán lẻ, nội thất có vài hoá đơn giả lập đã phát hành, một hoá đơn lỗi, một khách công ty có mã số thuế
  if (pack.key === 'retail' || pack.key === 'furniture') {
    const cur = await tx.selectFrom('tenants').select('invoice_settings').where('id', '=', tenantId).executeTakeFirst();
    if (!cur?.invoice_settings) {
      await tx.updateTable('tenants').set({ invoice_settings: json({ enabled: true, mode: 'draft', templateCode: '1', series: 'C26TAA', branchSeries: {} }) }).where('id', '=', tenantId).execute();
    }
    const orderIds = records.filter((x) => x.table_name === 'orders').map((x) => x.record_id);
    const paid = orderIds.length ? await tx.selectFrom('orders').select(['id', 'contact_id']).where('id', 'in', orderIds).where('payment_status', '=', 'paid').where('status', '!=', 'cancelled')
      .orderBy('created_at', 'desc').limit(4).execute() : [];
    if (paid.length) {
      const company = rec('companies', newId());
      await tx.insertInto('companies').values({ tenant_id: tenantId, id: company, name: pack.key === 'retail' ? 'Công ty TNHH Thương mại An Phát (mẫu)' : 'Công ty CP Kiến trúc Nhà Xinh (mẫu)', tax_code: '0312345678', address: '25 Nguyễn Huệ, Q1, TP.HCM', email: 'ketoan@vidu.vn' }).execute();
      await tx.updateTable('contacts').set({ company_id: company }).where('id', '=', paid[0]!.contact_id).execute();
      let n = 0;
      const issuer: InvoiceIssuer = { provider: 'mock', call: async (_a, p) => {
        if (p.buyer.taxCode === '0000000000') throw new Error('Nhà cung cấp hoá đơn từ chối: mã số thuế người mua không hợp lệ (hoá đơn mẫu)');
        n++;
        return { invoiceNo: `9${String(Date.now() % 1_000_000).padStart(6, '0')}${n}`, issuedAt: new Date().toISOString(), lookupCode: `MAU${batchId.slice(0, 6).toUpperCase()}${n}`, taxAuthorityCode: `M1-26-MAU${n}` };
      } };
      for (const [i, o] of paid.entries()) {
        const { invoice } = await createInvoiceDraft(tx, tenantId, o.id, actor);
        if (i === paid.length - 1 && paid.length > 1) {
          const name = (await tx.selectFrom('contacts').select('full_name').where('id', '=', o.contact_id).executeTakeFirstOrThrow()).full_name;
          await updateInvoiceBuyer(tx, tenantId, invoice.id, { type: 'company', name, companyName: 'Công ty mẫu nhập sai mã số thuế', taxCode: '0000000000' }, actor);
        }
        await issueInvoice(tx, tenantId, invoice.id, actor, issuer);
      }
    }
  }

  // Hai khoản tiền về chưa khớp đơn nào để kế toán tập đối soát (nội dung không có mã đơn)
  const productIds = Object.values(product).map((p) => p.id);
  const prices = productIds.length ? (await tx.selectFrom('products').select('price_vnd').where('id', 'in', productIds).execute()).map((p) => Number(p.price_vnd)).filter((v) => v > 0) : [];
  for (const [i, content] of ['CK tien hang', 'Chuyen khoan dat coc'].entries()) {
    const res = await receiveBankTransaction(tx, tenantId, {
      provider: 'mock', providerTxnId: `MAU-${batchId}-${i + 1}`, amountVnd: prices.length ? r.pick(prices) : 500_000, content: `${content} ${r.pick(SAMPLE_NAMES.familyNames)}`,
      at: at(-r.int(1, 5), '15:30').toISOString(),
    }, actor);
    if (res.bankTxnId) rec('bank_transactions', res.bankTxnId);
  }

  // Hội thoại: AI tự xử lý, đã chuyển người, đang chờ nhân viên. Không có kênh thật (không gửi được ra ngoài, S02)
  const labels = new Map((await tx.selectFrom('inbox_labels').select(['id', 'name']).where('tenant_id', '=', tenantId).execute()).map((l) => [l.name, l.id]));
  for (const c of s.conversations ?? []) {
    const cid = c.contact ? contact[c.contact] : c.newContactFromLead ? leadContact[c.newContactFromLead] : undefined;
    if (!cid || !c.messages.length) continue;
    const id = rec('conversations', newId());
    const last = new Date(Date.now() - Math.min(...c.messages.map((m) => m.minAgo)) * 60_000);
    const lastIn = c.messages.filter((m) => m.from === 'customer').map((m) => m.minAgo);
    const human = c.handledBy !== 'ai';
    await tx.insertInto('conversations').values({
      tenant_id: tenantId, id, contact_id: cid, channel: c.channel, channel_account_id: null, status: 'open', mode: human ? 'human' : 'ai',
      assignee_id: uid(c.owner) ?? null, assigned_at: uid(c.owner) ? last : null, branch_id: firstBranch, last_message_at: last,
      last_inbound_at: lastIn.length ? new Date(Date.now() - Math.min(...lastIn) * 60_000) : null, last_human_reply_at: null,
      handoff_reason: c.handoffReason ?? null, summary: c.handoffSummary ?? null, created_at: new Date(Date.now() - Math.max(...c.messages.map((m) => m.minAgo)) * 60_000),
      response_due_at: c.handledBy === 'staff_pending' ? new Date(Date.now() - 5 * 60_000) : null,
    }).execute();
    await tx.insertInto('messages').values(c.messages.map((m) => ({
      tenant_id: tenantId, id: newId(), conversation_id: id, direction: m.from === 'customer' ? 'in' as const : 'out' as const,
      sender_type: m.from === 'customer' ? 'contact' : m.from === 'ai' ? 'agent' : 'user', sender_id: m.from === 'staff' ? uid(c.owner) ?? null : null,
      text: m.text, external_id: null, status: m.from === 'customer' ? 'received' : 'sent', created_at: new Date(Date.now() - m.minAgo * 60_000),
    }))).execute();
    const labelId = c.label ? labels.get(c.label) : undefined;
    if (labelId) await tx.insertInto('conversation_labels').values({ tenant_id: tenantId, conversation_id: id, label_id: labelId }).execute();
  }

  // R4: một nửa khách mẫu có SĐT/email đồng ý nhận tin marketing và chăm sóc để chủ cửa hàng chạy thử chiến dịch (chạy thử không gửi tin thật)
  const reach = await tx.selectFrom('contacts').select(['id', 'phone', 'email']).where('id', 'in', contactCreated.map((c) => c.id)).orderBy('id').execute();
  const consentRows = reach.filter((_, i) => i % 2 === 0).flatMap((c) => [
    ...(c.phone ? [{ channel: 'sms', id: c.id }] : []), ...(c.email ? [{ channel: 'email', id: c.id }] : []),
  ]).flatMap((x) => ['marketing', 'care'].map((purpose) => ({ ...x, purpose }))).map((x) => ({ tenant_id: tenantId, id: newId(), contact_id: x.id, channel: x.channel, purpose: x.purpose, granted: true, source: 'sample', evidence: json({ note: 'Dữ liệu mẫu' }), recorded_by: null }));
  if (consentRows.length) await tx.insertInto('consents').values(consentRows).execute();

  // Ngày tạo khách lùi về quá khứ để báo cáo, phân hạng trông như đang dùng thật
  for (const c of contactCreated) await tx.updateTable('contacts').set({ created_at: at(c.day), updated_at: at(c.day) }).where('id', '=', c.id).execute();

  await tx.insertInto('sample_records').values(records.map((x) => ({ tenant_id: tenantId, batch_id: batchId, ...x }))).execute();
  const counts = records.reduce<Record<string, number>>((m, x) => ({ ...m, [x.table_name]: (m[x.table_name] ?? 0) + 1 }), {});
  await tx.updateTable('sample_batches').set({ counts: json(counts) }).where('tenant_id', '=', tenantId).where('id', '=', batchId).execute();
  await audit(tx, tenantId, actor, 'sample.load', 'sample_batches', batchId, null, { industry: pack.key, counts });
  await enqueue(tx, Topics.SampleDataLoaded, createEvent({ type: Topics.SampleDataLoaded, tenantId, actor, data: { batchId, industry: pack.key, counts } }));
  return { batchId, industry: pack.key, counts };
}

// ---------- Xóa sạch ----------

type Plan = { ids: Record<Parent, Set<string>>; deletes: { table: string; column: string; count: number }[]; users: string[]; branches: string[] };

/** Các bảng có cột tham chiếu (theo information_schema), trừ nhật ký. */
async function refColumns(tx: Tx) {
  const rows = (await sql<{ table_name: string; column_name: string; is_nullable: string; can_update: boolean }>`
    select c.table_name, c.column_name, c.is_nullable, has_table_privilege(format('%I.%I', c.table_schema, c.table_name), 'UPDATE') as can_update from information_schema.columns c
    join information_schema.tables t on t.table_schema = c.table_schema and t.table_name = c.table_name and t.table_type = 'BASE TABLE'
    where c.table_schema = current_schema() and has_table_privilege(format('%I.%I', c.table_schema, c.table_name), 'DELETE') and exists (select 1 from information_schema.columns x where x.table_schema = c.table_schema and x.table_name = c.table_name and x.column_name = 'tenant_id')
  `.execute(tx)).rows.filter((r) => !KEEP.has(r.table_name));
  return rows;
}

/**
 * Tìm mọi thứ dính vào bản ghi mẫu (S03): bắt đầu từ sample_records, lan theo cột *_id và cặp (loại, mã) tới khi không thêm được gì.
 * Ví dụ đơn người dùng tự tạo cho khách mẫu, ghi chú trên lead mẫu, dòng hàng, thanh toán, lịch sử trạng thái.
 */
async function planClear(tx: Tx, tenantId: string, batchId: string): Promise<Plan> {
  const recs = await tx.selectFrom('sample_records').select(['table_name', 'record_id']).where('tenant_id', '=', tenantId).where('batch_id', '=', batchId).execute();
  const ids = Object.fromEntries(Object.keys(PARENTS).map((k) => [k, new Set<string>()])) as Record<Parent, Set<string>>;
  for (const x of recs) if (x.table_name in ids) ids[x.table_name as Parent].add(x.record_id);
  const cols = await refColumns(tx);
  const byTable = new Map<string, Set<string>>();
  for (const c of cols) byTable.set(c.table_name, (byTable.get(c.table_name) ?? new Set()).add(c.column_name));
  const pairs = [['entity', 'entity_id'], ['ref_type', 'ref_id'], ['subject_type', 'subject_id']] as const;
  // Lan tới khi ổn định: bảng gốc (đơn, báo giá...) có dòng mới trỏ tới bản ghi mẫu thì chính dòng đó thành bản ghi cần xóa
  for (let round = 0; round < 6; round++) {
    let grew = false;
    for (const parent of Object.keys(PARENTS) as Parent[]) {
      const colsOf = byTable.get(parent);
      if (!colsOf) continue;
      for (const [p2, col] of Object.entries(PARENTS) as [Parent, string][]) {
        if (!colsOf.has(col) || !ids[p2].size || p2 === parent) continue;
        const found = await sql<{ id: string }>`select id from ${sql.table(parent)} where tenant_id = ${tenantId} and ${sql.ref(col)} = any(${[...ids[p2]]}::uuid[])`.execute(tx);
        for (const f of found.rows) if (!ids[parent].has(f.id)) { ids[parent].add(f.id); grew = true; }
      }
      for (const [tcol, icol] of pairs) {
        if (!colsOf.has(tcol) || !colsOf.has(icol)) continue;
        for (const [kind, p2] of Object.entries(ENTITY_OF)) {
          if (!ids[p2].size) continue;
          const found = await sql<{ id: string }>`select id from ${sql.table(parent)} where tenant_id = ${tenantId} and ${sql.ref(tcol)} = ${kind} and ${sql.ref(icol)} = any(${[...ids[p2]]}::uuid[])`.execute(tx);
          for (const f of found.rows) if (!ids[parent].has(f.id)) { ids[parent].add(f.id); grew = true; }
        }
      }
    }
    if (!grew) break;
  }
  // Đếm số dòng sẽ xóa theo từng bảng
  const deletes: Plan['deletes'] = [];
  for (const [table, colsOf] of byTable) {
    const conds: ReturnType<typeof sql>[] = [];
    if (table in PARENTS && ids[table as Parent].size) conds.push(sql`id = any(${[...ids[table as Parent]]}::uuid[])`);
    for (const [p2, col] of Object.entries(PARENTS) as [Parent, string][]) if (colsOf.has(col) && ids[p2].size) conds.push(sql`${sql.ref(col)} = any(${[...ids[p2]]}::uuid[])`);
    for (const [tcol, icol] of pairs) if (colsOf.has(tcol) && colsOf.has(icol)) {
      for (const [kind, p2] of Object.entries(ENTITY_OF)) if (ids[p2].size) conds.push(sql`(${sql.ref(tcol)} = ${kind} and ${sql.ref(icol)} = any(${[...ids[p2]]}::uuid[]))`);
    }
    if (!conds.length) continue;
    const n = Number((await sql<{ n: number }>`select count(*)::int as n from ${sql.table(table)} where tenant_id = ${tenantId} and (${sql.join(conds, sql` or `)})`.execute(tx)).rows[0]?.n ?? 0);
    if (n) deletes.push({ table, column: '*', count: n });
  }
  return {
    ids, deletes,
    users: recs.filter((x) => x.table_name === 'users').map((x) => x.record_id),
    branches: recs.filter((x) => x.table_name === 'branches').map((x) => x.record_id),
  };
}

const LABEL: Record<string, string> = {
  contacts: 'Khách hàng', leads: 'Lead', deals: 'Cơ hội', orders: 'Đơn hàng', quotes: 'Báo giá', conversations: 'Hội thoại', messages: 'Tin nhắn',
  products: 'Sản phẩm', tasks: 'Việc, lịch hẹn', payments: 'Thanh toán', users: 'Nhân viên mẫu', branches: 'Chi nhánh mẫu',
};

/** Trước khi xóa: đếm sẽ xóa bao nhiêu bản ghi mỗi loại (S03); `total` gửi lại khi xóa để chống xóa nhầm khi số đã đổi. */
export async function previewClearSample(tx: Tx, tenantId: string) {
  const batch = await tx.selectFrom('sample_batches').select('id').where('tenant_id', '=', tenantId).where('cleared_at', 'is', null).executeTakeFirst();
  if (!batch) throw invalid('Cửa hàng không có dữ liệu mẫu');
  const plan = await planClear(tx, tenantId, batch.id);
  const rows = [...plan.deletes.map((d) => ({ table: d.table, count: d.count })), { table: 'users', count: plan.users.length }, { table: 'branches', count: plan.branches.length }]
    .filter((x) => x.count > 0).sort((a, b) => b.count - a.count);
  return { batchId: batch.id, total: rows.reduce((s, x) => s + x.count, 0), items: rows.map((x) => ({ ...x, label: LABEL[x.table] ?? x.table })) };
}

/**
 * Xóa sạch dữ liệu mẫu trong một transaction (S03, S05): mọi bản ghi mẫu và những gì dính vào chúng; cấu hình (pipeline, trường,
 * mẫu trả lời...) giữ nguyên. Dữ liệu thật đang trỏ tới nhân viên, chi nhánh mẫu thì bỏ trống hoặc chuyển về chủ cửa hàng, chi nhánh chính.
 */
export async function clearSampleData(tx: Tx, tenantId: string, expectedTotal: number, actor: Actor) {
  const preview = await previewClearSample(tx, tenantId);
  if (preview.total !== expectedTotal) throw invalid(`Số bản ghi đã thay đổi (${preview.total} thay vì ${expectedTotal}), hãy xem lại trước khi xóa`);
  const plan = await planClear(tx, tenantId, preview.batchId);
  const cols = await refColumns(tx);
  const byTable = new Map<string, Set<string>>();
  for (const c of cols) byTable.set(c.table_name, (byTable.get(c.table_name) ?? new Set()).add(c.column_name));
  const pairs = [['entity', 'entity_id'], ['ref_type', 'ref_id'], ['subject_type', 'subject_id']] as const;
  for (const [table, colsOf] of byTable) {
    const conds: ReturnType<typeof sql>[] = [];
    if (table in PARENTS && plan.ids[table as Parent].size) conds.push(sql`id = any(${[...plan.ids[table as Parent]]}::uuid[])`);
    for (const [p2, col] of Object.entries(PARENTS) as [Parent, string][]) if (colsOf.has(col) && plan.ids[p2].size) conds.push(sql`${sql.ref(col)} = any(${[...plan.ids[p2]]}::uuid[])`);
    for (const [tcol, icol] of pairs) if (colsOf.has(tcol) && colsOf.has(icol)) {
      for (const [kind, p2] of Object.entries(ENTITY_OF)) if (plan.ids[p2].size) conds.push(sql`(${sql.ref(tcol)} = ${kind} and ${sql.ref(icol)} = any(${[...plan.ids[p2]]}::uuid[]))`);
    }
    if (conds.length) await sql`delete from ${sql.table(table)} where tenant_id = ${tenantId} and (${sql.join(conds, sql` or `)})`.execute(tx);
  }
  // Giao dịch ngân hàng là sổ chỉ ghi thêm (không xóa được): giao dịch mẫu còn chưa khớp thì chuyển sang Bỏ qua để rời danh sách đối soát
  const bankIds = (await tx.selectFrom('sample_records').select('record_id').where('tenant_id', '=', tenantId).where('batch_id', '=', preview.batchId).where('table_name', '=', 'bank_transactions').execute()).map((x) => x.record_id);
  if (bankIds.length) {
    await tx.updateTable('bank_transactions').set({ status: 'ignored', note: 'Giao dịch mẫu, đã xóa cùng dữ liệu mẫu', resolved_at: new Date() })
      .where('tenant_id', '=', tenantId).where('id', 'in', bankIds).where('status', '=', 'unmatched').execute();
  }
  // Hoá đơn không xoá được: hoá đơn của đơn mẫu chuyển Đã huỷ; công ty mẫu xoá sau khi khách mẫu đã xoá
  if (plan.ids.orders.size) {
    await tx.updateTable('invoices').set({ status: 'cancelled', reason: 'Hoá đơn mẫu, đã xóa cùng dữ liệu mẫu', updated_at: new Date() })
      .where('tenant_id', '=', tenantId).where('order_id', 'in', [...plan.ids.orders]).where('status', '!=', 'cancelled').execute();
  }
  // Dự án mẫu (BĐS 2): căn mẫu đã xoá ở trên; xoá block, phiên bản giá, dự án
  const projectIds = (await tx.selectFrom('sample_records').select('record_id').where('tenant_id', '=', tenantId).where('batch_id', '=', preview.batchId).where('table_name', '=', 're_projects').execute()).map((x) => x.record_id);
  if (projectIds.length) {
    const left = await tx.selectFrom('products').select('id').where('tenant_id', '=', tenantId).where('project_id', 'in', projectIds).execute();
    // Căn thật cửa hàng tự thêm vào dự án mẫu: giữ căn, bỏ gắn dự án
    if (left.length) await tx.updateTable('products').set({ project_id: null, block_id: null }).where('tenant_id', '=', tenantId).where('project_id', 'in', projectIds).execute();
    await tx.deleteFrom('re_price_sheets').where('tenant_id', '=', tenantId).where('project_id', 'in', projectIds).execute();
    await tx.deleteFrom('re_discounts').where('tenant_id', '=', tenantId).where('project_id', 'in', projectIds).execute();
    await tx.deleteFrom('re_payment_plans').where('tenant_id', '=', tenantId).where('project_id', 'in', projectIds).execute();
    await tx.deleteFrom('re_price_items').where('tenant_id', '=', tenantId).where('version_id', 'in', tx.selectFrom('re_price_versions').select('id').where('tenant_id', '=', tenantId).where('project_id', 'in', projectIds)).execute();
    await tx.deleteFrom('re_price_versions').where('tenant_id', '=', tenantId).where('project_id', 'in', projectIds).execute();
    await tx.deleteFrom('re_blocks').where('tenant_id', '=', tenantId).where('project_id', 'in', projectIds).execute();
    await tx.deleteFrom('re_projects').where('tenant_id', '=', tenantId).where('id', 'in', projectIds).execute();
  }
  const companyIds = (await tx.selectFrom('sample_records').select('record_id').where('tenant_id', '=', tenantId).where('batch_id', '=', preview.batchId).where('table_name', '=', 'companies').execute()).map((x) => x.record_id);
  if (companyIds.length) {
    await tx.updateTable('contacts').set({ company_id: null }).where('tenant_id', '=', tenantId).where('company_id', 'in', companyIds).execute();
    await tx.deleteFrom('companies').where('tenant_id', '=', tenantId).where('id', 'in', companyIds).execute();
  }
  // Nhân viên, chi nhánh mẫu: gỡ khỏi dữ liệu thật rồi xóa
  if (plan.users.length || plan.branches.length) {
    const owner = (await tx.selectFrom('users').select('id').where('tenant_id', '=', tenantId).where('role', '=', 'owner').orderBy('created_at').executeTakeFirstOrThrow()).id;
    const main = (await tx.selectFrom('branches').select('id').where('tenant_id', '=', tenantId).where('id', 'not in', plan.branches.length ? plan.branches : [owner]).orderBy('created_at').executeTakeFirst())?.id ?? null;
    for (const c of cols) {
      const isUser = USER_COLS.includes(c.column_name) && plan.users.length;
      const isBranch = c.column_name === 'branch_id' && plan.branches.length;
      if (!isUser && !isBranch) continue;
      const list = isUser ? plan.users : plan.branches;
      const to = c.is_nullable === 'YES' ? null : isUser ? owner : main;
      if (to === null && c.is_nullable !== 'YES') continue;
      // Bảng chỉ ghi thêm và tồn kho theo chi nhánh: dòng trỏ tới chi nhánh mẫu thì xóa luôn
      if (!c.can_update || (isBranch && c.table_name.startsWith('stock_'))) {
        if (isBranch) await sql`delete from ${sql.table(c.table_name)} where tenant_id = ${tenantId} and branch_id = any(${list}::uuid[])`.execute(tx);
        continue;
      }
      // Cột kiểu text (vd created_by) vẫn so được với mã dạng chữ
      await sql`update ${sql.table(c.table_name)} set ${sql.ref(c.column_name)} = ${to} where tenant_id = ${tenantId} and ${sql.ref(c.column_name)}::text = any(${list}::text[])`.execute(tx);
    }
    if (plan.users.length) await tx.deleteFrom('users').where('tenant_id', '=', tenantId).where('id', 'in', plan.users).execute();
    if (plan.branches.length) {
      await tx.deleteFrom('branches').where('tenant_id', '=', tenantId).where('id', 'in', plan.branches).execute();
    }
  }
  await tx.deleteFrom('sample_records').where('tenant_id', '=', tenantId).where('batch_id', '=', preview.batchId).execute();
  await tx.updateTable('sample_batches').set({ cleared_at: new Date(), cleared_by: actor.id }).where('tenant_id', '=', tenantId).where('id', '=', preview.batchId).execute();
  await audit(tx, tenantId, actor, 'sample.clear', 'sample_batches', preview.batchId, null, { total: preview.total, items: preview.items });
  await enqueue(tx, Topics.SampleDataCleared, createEvent({ type: Topics.SampleDataCleared, tenantId, actor, data: { batchId: preview.batchId, total: preview.total } }));
  return { batchId: preview.batchId, total: preview.total };
}
