import { permissionsOf, SYSTEM_ROLES } from '@crm/auth';
import type { Actor } from '@crm/contracts';
import { newId, sql, type Expression, type ExpressionBuilder, type SqlBool, type Tx } from '@crm/db';
import { z } from 'zod';
import { audit } from './audit';
import { DomainError, invalid, notFound } from './errors';
import { json } from './json';
import { contactScope, entityInScope, type DataAccess } from './scope';
import { DEFAULT_TXN_MILESTONES } from './re-txn-config';

/**
 * Trường tùy chỉnh đa ngành (BĐS 1, phần A của đặc tả). Mỗi cửa hàng tự thêm trường cho mọi đối tượng;
 * gói ngành chỉ tạo sẵn bộ trường mặc định. Giá trị nằm ở cột jsonb `custom` của bảng đối tượng.
 */
export const CustomEntities = ['contact', 'company', 'lead', 'deal', 'order', 'product', 'ticket', 'appointment', 'task', 'project', 'transaction'] as const;
export type CustomEntity = (typeof CustomEntities)[number];
export const CUSTOM_ENTITY_LABEL: Record<CustomEntity, string> = {
  contact: 'Khách hàng', company: 'Công ty', lead: 'Lead', deal: 'Cơ hội', order: 'Đơn hàng', product: 'Sản phẩm',
  ticket: 'Ticket', appointment: 'Lịch hẹn', task: 'Công việc', project: 'Dự án', transaction: 'Giao dịch căn',
};
/** Bảng lưu giá trị của từng đối tượng. */
export const CUSTOM_TABLE: Record<CustomEntity, 'contacts' | 'companies' | 'leads' | 'deals' | 'orders' | 'products' | 'tickets' | 'appointments' | 'tasks' | 're_projects' | 're_transactions'> = {
  contact: 'contacts', company: 'companies', lead: 'leads', deal: 'deals', order: 'orders', product: 'products', ticket: 'tickets', appointment: 'appointments', task: 'tasks',
  project: 're_projects', transaction: 're_transactions',
};

export const CustomFieldTypes = ['text', 'textarea', 'number', 'money', 'percent', 'date', 'select', 'multiselect', 'boolean', 'phone', 'email', 'url', 'user', 'file', 'ref', 'formula'] as const;
export type CustomFieldType = (typeof CustomFieldTypes)[number];
export const CUSTOM_TYPE_LABEL: Record<CustomFieldType, string> = {
  text: 'Chữ', textarea: 'Đoạn văn', number: 'Số', money: 'Số tiền (₫)', percent: 'Phần trăm', date: 'Ngày', select: 'Chọn một', multiselect: 'Chọn nhiều',
  boolean: 'Có/Không', phone: 'Số điện thoại', email: 'Email', url: 'Đường link', user: 'Nhân viên', file: 'Tệp đính kèm', ref: 'Liên kết bản ghi', formula: 'Công thức',
};
/** Kiểu số: dùng được trong công thức và lọc theo khoảng. */
export const NUMERIC_TYPES: readonly CustomFieldType[] = ['number', 'money', 'percent', 'formula'];
export const RefEntities = ['contact', 'company', 'lead', 'deal', 'order', 'product', 'ticket', 'project'] as const;
export type RefEntity = (typeof RefEntities)[number];
/** Quyền xem bản ghi của từng đối tượng (khớp ENTITY_PERM ở API) */
export const ENTITY_READ_PERMISSION: Record<CustomEntity, string> = {
  contact: 'contact:read', company: 'contact:read', lead: 'lead:read', deal: 'deal:read', order: 'order:read', product: 'order:read', project: 'order:read',
  ticket: 'ticket:read', appointment: 'task:read', task: 'task:read', transaction: 'order:read',
};
/** Giới hạn số trường mỗi đối tượng để form không quá dài (A5). */
export const CUSTOM_FIELD_LIMIT = 100;

/**
 * Các bước "đi tới" của mỗi đối tượng có trạng thái, theo thứ tự. Trường bắt buộc từ bước X thì bắt buộc khi chuyển
 * sang X hoặc bước sau X. Trạng thái huỷ, thua, không phù hợp không nằm trong danh sách nên không bị chặn.
 * Cơ hội dùng giai đoạn của pipeline (theo id, thứ tự theo vị trí).
 */
export const STAGE_FLOWS: Partial<Record<CustomEntity, { key: string; label: string }[]>> = {
  lead: [{ key: 'new', label: 'Mới' }, { key: 'working', label: 'Đang liên hệ' }, { key: 'qualified', label: 'Đủ điều kiện' }, { key: 'converted', label: 'Đã chuyển' }],
  order: [{ key: 'draft', label: 'Nháp' }, { key: 'confirmed', label: 'Đã xác nhận' }, { key: 'shipping', label: 'Đang giao' }, { key: 'completed', label: 'Hoàn thành' }],
  ticket: [{ key: 'new', label: 'Mới' }, { key: 'open', label: 'Đang xử lý' }, { key: 'pending', label: 'Chờ khách' }, { key: 'resolved', label: 'Đã xử lý' }, { key: 'closed', label: 'Đã đóng' }],
  task: [{ key: 'open', label: 'Cần làm' }, { key: 'in_progress', label: 'Đang làm' }, { key: 'done', label: 'Xong' }],
  appointment: [{ key: 'booked', label: 'Đã đặt' }, { key: 'confirmed', label: 'Đã xác nhận' }, { key: 'checked_in', label: 'Khách đã đến' }, { key: 'done', label: 'Xong' }],
};

export interface CustomFieldDef {
  id: string; entity: CustomEntity; key: string; label: string; type: CustomFieldType;
  options: string[]; required: boolean; position: number;
  /** Nhạy cảm (CCCD, sức khỏe, thu nhập): chỉ vai trò có quyền contact:sensitive mới xem, không đưa vào AI */
  sensitive: boolean;
  group: string | null; help: string | null; defaultValue: unknown;
  min: number | null; max: number | null; maxLength: number | null;
  /** Bắt buộc từ bước (mã trạng thái, hoặc id giai đoạn pipeline với cơ hội) */
  requiredAt: string[];
  /** Vai trò được xem/sửa; rỗng là mọi vai trò có quyền trên bản ghi. Chủ cửa hàng luôn được. */
  viewRoles: string[]; editRoles: string[];
  /** Ẩn: không hiện, không nhận giá trị mới, dữ liệu cũ vẫn giữ */
  hidden: boolean;
  refEntity: RefEntity | null; formula: string | null;
  source: 'tenant' | 'pack';
}

const key = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, 'Mã trường gồm chữ thường không dấu, số, gạch dưới; bắt đầu bằng chữ');
export const SaveCustomFieldInput = z.object({
  entity: z.enum(CustomEntities),
  key,
  label: z.string().trim().min(1).max(100),
  type: z.enum(CustomFieldTypes),
  options: z.array(z.string().trim().min(1).max(100)).max(100).default([]),
  required: z.boolean().default(false),
  position: z.number().int().min(0).max(1000).optional(),
  sensitive: z.boolean().default(false),
  group: z.string().trim().max(60).nullish(),
  help: z.string().trim().max(300).nullish(),
  defaultValue: z.unknown().optional(),
  min: z.number().finite().nullish(),
  max: z.number().finite().nullish(),
  maxLength: z.number().int().min(1).max(10_000).nullish(),
  requiredAt: z.array(z.string().min(1).max(60)).max(20).default([]),
  viewRoles: z.array(z.string().min(1).max(40)).max(30).default([]),
  editRoles: z.array(z.string().min(1).max(40)).max(30).default([]),
  hidden: z.boolean().default(false),
  refEntity: z.enum(RefEntities).nullish(),
  formula: z.string().trim().max(300).nullish(),
}).superRefine((v, ctx) => {
  if ((v.type === 'select' || v.type === 'multiselect') && !v.options.length) ctx.addIssue({ code: 'custom', path: ['options'], message: 'Trường dạng lựa chọn cần ít nhất một lựa chọn' });
  if (v.type === 'ref' && !v.refEntity) ctx.addIssue({ code: 'custom', path: ['refEntity'], message: 'Chọn loại bản ghi được liên kết' });
  if (v.type === 'formula' && !v.formula) ctx.addIssue({ code: 'custom', path: ['formula'], message: 'Nhập công thức' });
  if (v.min != null && v.max != null && v.min > v.max) ctx.addIssue({ code: 'custom', path: ['max'], message: 'Giá trị lớn nhất phải từ giá trị nhỏ nhất trở lên' });
  if (v.type === 'formula' && (v.required || v.requiredAt.length)) ctx.addIssue({ code: 'custom', path: ['required'], message: 'Trường công thức tự tính, không đặt bắt buộc' });
});
export type SaveCustomFieldInput = z.input<typeof SaveCustomFieldInput>;

const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
export const toDef = (r: Record<string, unknown>): CustomFieldDef => ({
  id: r.id as string, entity: r.entity as CustomEntity, key: r.key as string, label: r.label as string, type: r.type as CustomFieldType,
  options: (r.options as string[]) ?? [], required: Boolean(r.required), position: Number(r.position ?? 0), sensitive: Boolean(r.sensitive),
  group: (r.group_name as string | null) ?? null, help: (r.help_text as string | null) ?? null, defaultValue: r.default_value ?? null,
  min: num(r.min_value), max: num(r.max_value), maxLength: (r.max_length as number | null) ?? null,
  requiredAt: ((r.required_at as string[] | null) ?? []), viewRoles: (r.view_roles as string[] | null) ?? [], editRoles: (r.edit_roles as string[] | null) ?? [],
  hidden: Boolean(r.hidden), refEntity: (r.ref_entity as RefEntity | null) ?? null, formula: (r.formula as string | null) ?? null,
  source: (r.source as 'tenant' | 'pack') ?? 'tenant',
});

// ---------- Quyền xem, sửa theo vai trò ----------

/** Người đang xem/sửa. Không truyền (agent, hệ thống): chỉ thấy trường không nhạy cảm và không giới hạn vai trò. */
type Viewer = Pick<DataAccess, 'sensitive' | 'role'> | undefined;
export function canViewField(d: CustomFieldDef, a: Viewer): boolean {
  if (d.sensitive && !a?.sensitive) return false;
  if (d.viewRoles.length && !(a?.role && (a.role === 'owner' || d.viewRoles.includes(a.role)))) return false;
  return true;
}
export function canEditField(d: CustomFieldDef, a: Viewer): boolean {
  if (!canViewField(d, a) || d.type === 'formula') return false;
  if (d.editRoles.length && !(a?.role && (a.role === 'owner' || d.editRoles.includes(a.role)))) return false;
  return true;
}

// ---------- Đọc định nghĩa ----------

export async function listCustomFields(tx: Tx, entity?: CustomEntity, opts: { includeHidden?: boolean } = {}): Promise<CustomFieldDef[]> {
  let q = tx.selectFrom('custom_field_defs').selectAll();
  if (entity) q = q.where('entity', '=', entity);
  if (!opts.includeHidden) q = q.where('hidden', '=', false);
  return (await q.orderBy('entity').orderBy('position').orderBy('label').execute()).map(toDef);
}

/** Định nghĩa cho màn hình người dùng: chỉ trường được xem, kèm cờ được sửa. */
export async function visibleCustomFields(tx: Tx, entity: CustomEntity | undefined, a: Viewer) {
  return (await listCustomFields(tx, entity)).filter((d) => canViewField(d, a)).map((d) => ({ ...d, editable: canEditField(d, a) }));
}

/** Bỏ khỏi `custom` các trường người xem không được thấy (nhạy cảm, giới hạn vai trò). */
export function redactFor<T extends { custom?: unknown }>(row: T, defs: CustomFieldDef[], a: Viewer): T {
  if (!row.custom || typeof row.custom !== 'object') return row;
  const hide = defs.filter((d) => !canViewField(d, a)).map((d) => d.key);
  return hide.length ? redactCustom(row, hide) : row;
}
/** Đọc định nghĩa một lần rồi trả hàm che trường cho danh sách bản ghi. */
export async function customRedactor(tx: Tx, entity: CustomEntity, a: Viewer) {
  const defs = await listCustomFields(tx, entity, { includeHidden: true });
  return <T extends { custom?: unknown }>(row: T): T => redactFor(row, defs, a);
}

/** Mã các trường người xem không được thấy (nhạy cảm, giới hạn vai trò), mọi đối tượng: dùng để che nhật ký thao tác. */
export async function hiddenCustomKeys(tx: Tx, a: Viewer): Promise<string[]> {
  return [...new Set((await listCustomFields(tx, undefined, { includeHidden: true })).filter((d) => !canViewField(d, a)).map((d) => d.key))];
}

/** Mã các trường nhạy cảm của khách (giữ cho mã cũ). */
export async function sensitiveKeys(tx: Tx, entity: CustomEntity = 'contact'): Promise<string[]> {
  return (await tx.selectFrom('custom_field_defs').select('key').where('entity', '=', entity).where('sensitive', '=', true).execute()).map((r) => r.key);
}

/** Bỏ các khóa khỏi `custom`. */
export function redactCustom<T extends { custom?: unknown }>(row: T, keys: string[]): T {
  if (!keys.length || !row.custom || typeof row.custom !== 'object') return row;
  const custom = { ...(row.custom as Record<string, unknown>) };
  for (const k of keys) delete custom[k];
  return { ...row, custom };
}

/** Các trường AI được đọc (không nhạy cảm, không giới hạn vai trò, đang hiện), kèm giá trị dạng chữ. */
export async function customFactsForAi(tx: Tx, entity: CustomEntity, custom: unknown): Promise<string[]> {
  if (!custom || typeof custom !== 'object') return [];
  const defs = (await listCustomFields(tx, entity)).filter((d) => canViewField(d, undefined) && d.type !== 'file');
  const c = custom as Record<string, unknown>;
  const out: string[] = [];
  for (const d of defs) {
    const v = c[d.key];
    if (v === undefined || v === null || v === '') continue;
    out.push(`${d.label}: ${await customText(tx, d, v)}`);
  }
  return out;
}

/** Giá trị dạng chữ để chèn vào tin nhắn, AI, Excel (số tiền có dấu chấm, ngày dd/mm/yyyy). */
export async function customText(tx: Tx, d: CustomFieldDef, v: unknown): Promise<string> {
  if (v === undefined || v === null || v === '') return '';
  switch (d.type) {
    case 'boolean': return v ? 'Có' : 'Không';
    case 'money': return `${new Intl.NumberFormat('vi-VN').format(Number(v))} ₫`;
    case 'percent': return `${new Intl.NumberFormat('vi-VN').format(Number(v))}%`;
    case 'number': case 'formula': return new Intl.NumberFormat('vi-VN').format(Number(v));
    case 'date': { const [y, m, dd] = String(v).split('-'); return `${dd}/${m}/${y}`; }
    case 'multiselect': return (v as string[]).join(', ');
    case 'user': return (await tx.selectFrom('users').select('full_name').where('id', '=', String(v)).executeTakeFirst())?.full_name ?? '';
    case 'ref': return d.refEntity ? (await refTitles(tx, d.refEntity, [String(v)])).get(String(v)) ?? '' : '';
    case 'file': return `${(v as string[]).length} tệp`;
    default: return String(v);
  }
}

// ---------- Công thức (A2): + - * / ( ) trên trường số của cùng bản ghi ----------

type Node = { n: number } | { k: string } | { op: '+' | '-' | '*' | '/'; a: Node; b: Node } | { neg: Node };

/** Phân tích công thức, ví dụ "tong_gia / dien_tich_thong_thuy". Lỗi cú pháp thì báo bằng tiếng Việt. */
export function parseFormula(src: string): Node {
  const toks = src.match(/\d+(?:[.,]\d+)?|[a-z][a-z0-9_]*|[-+*/()]|\S/g) ?? [];
  let i = 0;
  const bad = (m: string) => invalid(`Công thức không hợp lệ: ${m}`);
  const peek = () => toks[i];
  const expr = (): Node => {
    let a = term();
    while (peek() === '+' || peek() === '-') { const op = toks[i++] as '+' | '-'; a = { op, a, b: term() }; }
    return a;
  };
  const term = (): Node => {
    let a = factor();
    while (peek() === '*' || peek() === '/') { const op = toks[i++] as '*' | '/'; a = { op, a, b: factor() }; }
    return a;
  };
  const factor = (): Node => {
    const t = toks[i++];
    if (t === undefined) throw bad('thiếu toán hạng ở cuối');
    if (t === '-') return { neg: factor() };
    if (t === '(') { const e = expr(); if (toks[i++] !== ')') throw bad('thiếu dấu ")"'); return e; }
    if (/^\d/.test(t)) return { n: Number(t.replace(',', '.')) };
    if (/^[a-z]/.test(t)) return { k: t };
    throw bad(`không hiểu "${t}"`);
  };
  if (!toks.length) throw bad('công thức rỗng');
  const tree = expr();
  if (i < toks.length) throw bad(`thừa "${toks[i]}"`);
  return tree;
}
export function formulaKeys(n: Node, out = new Set<string>()): Set<string> {
  if ('k' in n) out.add(n.k);
  else if ('op' in n) { formulaKeys(n.a, out); formulaKeys(n.b, out); }
  else if ('neg' in n) formulaKeys(n.neg, out);
  return out;
}
/** Tính công thức; thiếu giá trị hoặc chia cho 0 thì trả undefined (để trống, không đoán). Làm tròn 4 chữ số thập phân. */
export function evalFormula(n: Node, values: Record<string, unknown>): number | undefined {
  const ev = (x: Node): number | undefined => {
    if ('n' in x) return x.n;
    if ('k' in x) { const v = values[x.k]; return typeof v === 'number' && Number.isFinite(v) ? v : undefined; }
    if ('neg' in x) { const v = ev(x.neg); return v === undefined ? undefined : -v; }
    const a = ev(x.a), b = ev(x.b);
    if (a === undefined || b === undefined) return undefined;
    switch (x.op) { case '+': return a + b; case '-': return a - b; case '*': return a * b; case '/': return b === 0 ? undefined : a / b; }
  };
  const r = ev(n);
  return r === undefined || !Number.isFinite(r) ? undefined : Math.round(r * 10_000) / 10_000;
}

// ---------- Thêm, sửa, ẩn, sắp xếp định nghĩa (A3, A5) ----------

async function stageKeys(tx: Tx, entity: CustomEntity): Promise<string[] | null> {
  if (entity === 'deal') return (await tx.selectFrom('pipeline_stages').select('id').where('is_lost', '=', false).execute()).map((s) => s.id);
  // BĐS 4: mốc giao dịch căn của cửa hàng (dự án có mốc riêng thì mã mốc trùng mới có hiệu lực)
  if (entity === 'transaction') {
    const t = await tx.selectFrom('tenants').select('commerce_settings').executeTakeFirst();
    const ms = ((t?.commerce_settings as any)?.reTxn?.milestones ?? DEFAULT_TXN_MILESTONES) as { key: string }[];
    return ms.map((m) => m.key);
  }
  return STAGE_FLOWS[entity]?.map((s) => s.key) ?? null;
}

/** Thêm hoặc sửa định nghĩa trường (theo đối tượng + mã). Đổi nhãn, lựa chọn lúc nào cũng được; đổi kiểu thì bị chặn. */
export async function saveCustomField(tx: Tx, tenantId: string, input: SaveCustomFieldInput, actor: Actor, opts: { source?: 'tenant' | 'pack' } = {}): Promise<CustomFieldDef> {
  const v = SaveCustomFieldInput.parse(input);
  const before = await tx.selectFrom('custom_field_defs').selectAll().where('entity', '=', v.entity).where('key', '=', v.key).executeTakeFirst();
  if (before && before.type !== v.type) {
    throw invalid(`Không đổi kiểu của trường đã tạo (${CUSTOM_TYPE_LABEL[before.type as CustomFieldType]} → ${CUSTOM_TYPE_LABEL[v.type]}). `
      + 'Hãy tạo trường mới với kiểu mong muốn, nhập lại hoặc xuất Excel rồi nhập vào trường mới, sau đó ẩn trường cũ.');
  }
  if (!before) {
    const n = await tx.selectFrom('custom_field_defs').select((eb) => eb.fn.countAll<string>().as('n')).where('entity', '=', v.entity).executeTakeFirstOrThrow();
    if (Number(n.n) >= CUSTOM_FIELD_LIMIT) throw invalid(`Mỗi đối tượng tối đa ${CUSTOM_FIELD_LIMIT} trường; hãy ẩn hoặc gộp bớt trường`);
  }
  const all = await listCustomFields(tx, v.entity, { includeHidden: true });
  const draft: CustomFieldDef = {
    ...(before ? toDef(before) : { id: '', entity: v.entity, key: v.key, position: 0, source: opts.source ?? 'tenant' }),
    label: v.label, type: v.type, options: v.type === 'select' || v.type === 'multiselect' ? [...new Set(v.options)] : [],
    required: v.required, sensitive: v.sensitive, group: v.group || null, help: v.help || null, defaultValue: null,
    min: v.min ?? null, max: v.max ?? null, maxLength: v.maxLength ?? null, requiredAt: [...new Set(v.requiredAt)], viewRoles: [...new Set(v.viewRoles)],
    editRoles: [...new Set(v.editRoles)], hidden: v.hidden, refEntity: v.type === 'ref' ? v.refEntity ?? null : null, formula: v.type === 'formula' ? v.formula ?? null : null,
  } as CustomFieldDef;
  if (v.defaultValue !== undefined && v.defaultValue !== null && v.defaultValue !== '') {
    if (['user', 'file', 'ref', 'formula'].includes(v.type)) throw invalid('Kiểu trường này không đặt giá trị mặc định');
    draft.defaultValue = coerceCustomValue(draft, v.defaultValue) ?? null;
  }
  if (draft.formula) {
    const keys = formulaKeys(parseFormula(draft.formula));
    for (const k of keys) {
      const ref = all.find((d) => d.key === k);
      if (!ref) throw invalid(`Công thức dùng trường "${k}" chưa có ở ${CUSTOM_ENTITY_LABEL[v.entity].toLowerCase()}`);
      if (!['number', 'money', 'percent'].includes(ref.type)) throw invalid(`Công thức chỉ dùng trường số, số tiền, phần trăm ("${ref.label}" là ${CUSTOM_TYPE_LABEL[ref.type].toLowerCase()})`);
    }
  }
  if (draft.requiredAt.length) {
    const allowed = await stageKeys(tx, v.entity);
    if (!allowed) throw invalid(`${CUSTOM_ENTITY_LABEL[v.entity]} không có giai đoạn để đặt bắt buộc theo giai đoạn`);
    const wrong = draft.requiredAt.filter((s) => !allowed.includes(s));
    if (wrong.length) throw invalid(`Giai đoạn không hợp lệ: ${wrong.join(', ')}`);
  }
  if (draft.viewRoles.length && draft.editRoles.some((r) => r !== 'owner' && !draft.viewRoles.includes(r))) throw invalid('Vai trò được sửa phải nằm trong các vai trò được xem');
  const position = v.position ?? (before ? before.position : all.reduce((m, d) => Math.max(m, d.position + 1), 0));
  const values = {
    label: draft.label, type: draft.type, options: json(draft.options), required: draft.required, position, sensitive: draft.sensitive,
    group_name: draft.group, help_text: draft.help, default_value: draft.defaultValue === null ? null : json(draft.defaultValue),
    min_value: draft.min, max_value: draft.max, max_length: draft.maxLength, required_at: json(draft.requiredAt), view_roles: draft.viewRoles, edit_roles: draft.editRoles,
    hidden: draft.hidden, ref_entity: draft.refEntity, formula: draft.formula, updated_at: new Date(),
  };
  const row = before
    ? await tx.updateTable('custom_field_defs').set(values).where('id', '=', before.id).returningAll().executeTakeFirstOrThrow()
    : await tx.insertInto('custom_field_defs').values({ tenant_id: tenantId, id: newId(), entity: v.entity, key: v.key, source: opts.source ?? 'tenant', ...values }).returningAll().executeTakeFirstOrThrow();
  await audit(tx, tenantId, actor, before ? 'custom_field.update' : 'custom_field.create', 'custom_field_defs', row.id, before ? toDef(before) : null, toDef(row));
  return toDef(row);
}

/** Ẩn hoặc hiện lại trường. Dữ liệu cũ vẫn giữ nguyên. */
export async function setCustomFieldHidden(tx: Tx, tenantId: string, id: string, hidden: boolean, actor: Actor) {
  const before = await tx.selectFrom('custom_field_defs').selectAll().where('id', '=', id).executeTakeFirst();
  if (!before) throw notFound('trường tùy chỉnh');
  if (hidden) {
    const users = (await tx.selectFrom('custom_field_defs').select(['label', 'formula']).where('entity', '=', before.entity).where('hidden', '=', false).where('formula', 'is not', null).execute())
      .filter((f) => formulaKeys(parseFormula(f.formula!)).has(before.key));
    if (users.length) throw invalid(`Trường đang được dùng trong công thức: ${users.map((u) => u.label).join(', ')}`);
  }
  const row = await tx.updateTable('custom_field_defs').set({ hidden, updated_at: new Date() }).where('id', '=', id).returningAll().executeTakeFirstOrThrow();
  await audit(tx, tenantId, actor, hidden ? 'custom_field.hide' : 'custom_field.show', 'custom_field_defs', id, toDef(before), toDef(row));
  return toDef(row);
}

/**
 * Xoá trường: chưa bản ghi nào có dữ liệu thì xoá hẳn; đã có dữ liệu thì chỉ ẩn để không mất dữ liệu (A3).
 * Trả về cách đã xử lý để giao diện báo cho người dùng.
 */
export async function deleteCustomField(tx: Tx, tenantId: string, id: string, actor: Actor): Promise<{ mode: 'deleted' | 'hidden' }> {
  const before = await tx.selectFrom('custom_field_defs').selectAll().where('id', '=', id).executeTakeFirst();
  if (!before) throw notFound('trường tùy chỉnh');
  const table = CUSTOM_TABLE[before.entity as CustomEntity];
  const used = await sql<{ x: number }>`select 1 as x from ${sql.table(table)} where custom ? ${before.key} limit 1`.execute(tx);
  if (used.rows.length) { await setCustomFieldHidden(tx, tenantId, id, true, actor); return { mode: 'hidden' }; }
  const inFormula = (await tx.selectFrom('custom_field_defs').select(['label', 'formula']).where('entity', '=', before.entity).where('formula', 'is not', null).execute())
    .filter((f) => formulaKeys(parseFormula(f.formula!)).has(before.key));
  if (inFormula.length) throw invalid(`Trường đang được dùng trong công thức: ${inFormula.map((u) => u.label).join(', ')}`);
  await tx.deleteFrom('custom_field_defs').where('id', '=', id).execute();
  await audit(tx, tenantId, actor, 'custom_field.delete', 'custom_field_defs', id, toDef(before), null);
  return { mode: 'deleted' };
}

export const ReorderCustomFieldsInput = z.object({
  entity: z.enum(CustomEntities),
  /** Thứ tự mới; mỗi mục có thể đổi nhóm (kéo thả sang nhóm khác) */
  items: z.array(z.object({ id: z.string().uuid(), group: z.string().trim().max(60).nullish() })).min(1).max(CUSTOM_FIELD_LIMIT),
});
/** Đổi thứ tự và nhóm của các trường một đối tượng (kéo thả ở màn quản trị). */
export async function reorderCustomFields(tx: Tx, tenantId: string, input: z.input<typeof ReorderCustomFieldsInput>, actor: Actor) {
  const v = ReorderCustomFieldsInput.parse(input);
  const defs = await listCustomFields(tx, v.entity, { includeHidden: true });
  const ids = new Set(defs.map((d) => d.id));
  const bad = v.items.filter((i) => !ids.has(i.id));
  if (bad.length) throw invalid('Có trường không thuộc đối tượng này');
  for (const [i, it] of v.items.entries()) {
    await tx.updateTable('custom_field_defs').set({ position: i, ...(it.group !== undefined ? { group_name: it.group || null } : {}), updated_at: new Date() }).where('id', '=', it.id).execute();
  }
  await audit(tx, tenantId, actor, 'custom_field.reorder', 'custom_field_defs', null, defs.map((d) => ({ key: d.key, position: d.position, group: d.group })), v.items);
  return listCustomFields(tx, v.entity, { includeHidden: true });
}

/** Danh mục cho màn quản trị: đối tượng, kiểu, giai đoạn của từng đối tượng, vai trò. */
export async function customFieldMeta(tx: Tx) {
  const pipelines = await tx.selectFrom('pipelines').select(['id', 'name']).where('active', '=', true).orderBy('position').execute();
  const stages = await tx.selectFrom('pipeline_stages').select(['id', 'name', 'pipeline_id', 'position']).where('is_lost', '=', false).orderBy('position').execute();
  const stagesOf: Record<string, { key: string; label: string }[]> = Object.fromEntries(Object.entries(STAGE_FLOWS).map(([k, v]) => [k, v!]));
  const t = await tx.selectFrom('tenants').select('commerce_settings').executeTakeFirst();
  stagesOf.transaction = (((t?.commerce_settings as any)?.reTxn?.milestones ?? DEFAULT_TXN_MILESTONES) as { key: string; label: string }[]).map((m) => ({ key: m.key, label: m.label }));
  stagesOf.deal = pipelines.flatMap((p) => stages.filter((s) => s.pipeline_id === p.id).map((s) => ({ key: s.id, label: pipelines.length > 1 ? `${p.name}: ${s.name}` : s.name })));
  const roles = await tx.selectFrom('roles').select(['key', 'name', 'permissions']).execute();
  // K1: đối tượng mỗi vai trò xem được, để màn quản trị cảnh báo khi giao trường cho vai trò không mở được bản ghi
  const readable = (key: string) => {
    const perms: readonly string[] = roles.find((x) => x.key === key)?.permissions ?? permissionsOf(key);
    return key === 'owner' ? [...CustomEntities] : CustomEntities.filter((e) => perms.includes(ENTITY_READ_PERMISSION[e]));
  };
  const roleList = [...Object.entries(SYSTEM_ROLES).filter(([k]) => k !== 'agent' && k !== 'workflow').map(([k, r]) => ({ key: k, name: roles.find((x) => x.key === k)?.name ?? r.name, canRead: readable(k) })),
    ...roles.filter((r) => !(r.key in SYSTEM_ROLES)).map((r) => ({ key: r.key, name: r.name, canRead: readable(r.key) }))];
  return {
    entities: CustomEntities.map((e) => ({ key: e, label: CUSTOM_ENTITY_LABEL[e] })),
    types: CustomFieldTypes.map((t) => ({ key: t, label: CUSTOM_TYPE_LABEL[t] })),
    refEntities: RefEntities.map((e) => ({ key: e, label: CUSTOM_ENTITY_LABEL[e] })),
    stages: stagesOf, roles: roleList, limit: CUSTOM_FIELD_LIMIT,
  };
}

// ---------- Kiểm tra giá trị ----------

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const parseNum = (raw: unknown) => {
  if (typeof raw === 'number') return raw;
  // Kiểu Việt Nam: "1.500.000" là một triệu rưỡi, "3,25" là ba phẩy hai lăm
  let s = String(raw).replace(/[\s₫đ%]/gi, '');
  if (/^-?\d{1,3}(\.\d{3})+(,\d+)?$/.test(s)) s = s.replace(/\./g, '');
  return Number(s.replace(',', '.'));
};

/** Kiểm tra và chuẩn hóa một giá trị theo định nghĩa trường (không chạm DB). Trả undefined nếu rỗng. */
export function coerceCustomValue(def: CustomFieldDef, raw: unknown): unknown {
  if (raw === null || raw === undefined || raw === '' || (Array.isArray(raw) && !raw.length)) return undefined;
  const bad = (why: string) => invalid(`Trường "${def.label}": ${why}`);
  const lenOk = (s: string, cap: number) => {
    const max = Math.min(def.maxLength ?? cap, cap);
    if (s.length > max) throw bad(`quá ${max} ký tự`);
    return s || undefined;
  };
  const range = (n: number) => {
    if (def.min != null && n < def.min) throw bad(`nhỏ nhất là ${def.min.toLocaleString('vi-VN')}`);
    if (def.max != null && n > def.max) throw bad(`lớn nhất là ${def.max.toLocaleString('vi-VN')}`);
    return n;
  };
  switch (def.type) {
    case 'text': return lenOk(String(raw).trim(), 2000);
    case 'textarea': return lenOk(String(raw).trim(), 10_000);
    case 'number': case 'percent': {
      const n = parseNum(raw);
      if (!Number.isFinite(n)) throw bad('phải là số'); return range(n);
    }
    case 'money': {
      const n = parseNum(raw);
      if (!Number.isFinite(n)) throw bad('phải là số tiền');
      if (!Number.isInteger(n)) throw bad('số tiền tính theo đồng, không có phần lẻ');
      if (n < 0 && def.min == null) throw bad('số tiền không âm');
      return range(n);
    }
    case 'date': {
      const d = raw instanceof Date ? raw : /^\d{1,2}\/\d{1,2}\/\d{4}$/.test(String(raw))
        ? (([dd, mm, yy]) => new Date(Date.UTC(+yy!, +mm! - 1, +dd!)))(String(raw).split('/'))
        : new Date(String(raw));
      if (Number.isNaN(d.getTime())) throw bad('ngày không hợp lệ (dd/mm/yyyy hoặc yyyy-mm-dd)');
      return d.toISOString().slice(0, 10);
    }
    case 'boolean': {
      if (typeof raw === 'boolean') return raw;
      const s = String(raw).trim().toLowerCase();
      if (['true', '1', 'có', 'co', 'x', 'yes'].includes(s)) return true;
      if (['false', '0', 'không', 'khong', 'no'].includes(s)) return false;
      throw bad('chỉ nhận Có/Không');
    }
    case 'select': {
      const s = String(raw).trim();
      if (!def.options.includes(s)) throw bad(`chỉ nhận một trong: ${def.options.join(', ')}`); return s;
    }
    case 'multiselect': {
      const arr = (Array.isArray(raw) ? raw : String(raw).split(/[,;]/)).map((x) => String(x).trim()).filter(Boolean);
      const wrong = arr.filter((x) => !def.options.includes(x));
      if (wrong.length) throw bad(`không có lựa chọn ${wrong.join(', ')}`); return [...new Set(arr)];
    }
    case 'phone': {
      const s = String(raw).replace(/[\s.()-]/g, '');
      if (!/^\+?\d{8,15}$/.test(s)) throw bad('số điện thoại không hợp lệ'); return s;
    }
    case 'email': {
      const s = String(raw).trim().toLowerCase();
      if (!EMAIL.test(s) || s.length > 254) throw bad('email không hợp lệ'); return s;
    }
    case 'url': {
      let s = String(raw).trim();
      if (!/^https?:\/\//i.test(s)) s = `https://${s}`;
      try { const u = new URL(s); if (!u.hostname.includes('.')) throw new Error(); } catch { throw bad('đường link không hợp lệ'); }
      return lenOk(s, 2000);
    }
    case 'user': case 'ref': {
      const s = String(raw).trim();
      if (!UUID.test(s)) throw bad('mã bản ghi không hợp lệ'); return s;
    }
    case 'file': {
      const arr = (Array.isArray(raw) ? raw : [raw]).map((x) => String(x).trim());
      if (arr.some((x) => !UUID.test(x))) throw bad('mã tệp không hợp lệ');
      if (arr.length > 20) throw bad('tối đa 20 tệp'); return [...new Set(arr)];
    }
    case 'formula': return undefined;
  }
}

/** Tên hiển thị của các bản ghi được liên kết (dùng cho ô liên kết và chữ trong tin nhắn). */
export async function refTitles(tx: Tx, entity: RefEntity, ids: string[]): Promise<Map<string, string>> {
  const list = [...new Set(ids.filter((x) => UUID.test(x)))];
  if (!list.length) return new Map();
  let rows: { id: string; title: string }[] = [];
  switch (entity) {
    case 'contact': rows = await tx.selectFrom('contacts').select(['id', 'full_name as title']).where('id', 'in', list).where('deleted_at', 'is', null).execute(); break;
    case 'company': rows = await tx.selectFrom('companies').select(['id', 'name as title']).where('id', 'in', list).where('deleted_at', 'is', null).execute(); break;
    case 'lead': rows = await tx.selectFrom('leads').innerJoin('contacts', 'contacts.id', 'leads.contact_id').select(['leads.id', sql<string>`'Lead ' || contacts.full_name`.as('title')]).where('leads.id', 'in', list).execute(); break;
    case 'deal': rows = await tx.selectFrom('deals').select(['id', 'title']).where('id', 'in', list).execute(); break;
    case 'order': rows = await tx.selectFrom('orders').select(['id', 'code as title']).where('id', 'in', list).execute(); break;
    case 'product': rows = await tx.selectFrom('products').select(['id', sql<string>`products.sku || ' · ' || products.name`.as('title')]).where('id', 'in', list).execute(); break;
    case 'ticket': rows = await tx.selectFrom('tickets').select(['id', sql<string>`tickets.code || ' · ' || tickets.subject`.as('title')]).where('id', 'in', list).execute(); break;
    case 'project': rows = await tx.selectFrom('re_projects').select(['id', 'name as title']).where('id', 'in', list).execute(); break;
  }
  return new Map(rows.map((r) => [r.id, r.title]));
}

/** Tìm bản ghi để chọn ở ô liên kết (tối đa 20), trong phạm vi dữ liệu của người tìm. */
export async function searchRefs(tx: Tx, entity: RefEntity, q: string, access?: DataAccess): Promise<{ id: string; title: string; sub: string | null }[]> {
  const like = `%${q.trim().replace(/[\\%_]/g, '\\$&')}%`;
  const plain = `%${q.trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/[\\%_]/g, '\\$&')}%`;
  const inScope = contactScope(access);
  switch (entity) {
    case 'contact': return tx.selectFrom('contacts').select(['id', 'full_name as title', 'phone as sub']).where('deleted_at', 'is', null).where(inScope)
      .where((eb) => eb.or([eb('name_plain', 'like', plain), eb('phone', 'like', like)])).orderBy('updated_at', 'desc').limit(20).execute();
    case 'company': return tx.selectFrom('companies').select(['id', 'name as title', 'tax_code as sub']).where('deleted_at', 'is', null).where('name', 'ilike', like).limit(20).execute();
    case 'lead': return tx.selectFrom('leads').innerJoin('contacts', 'contacts.id', 'leads.contact_id').select(['leads.id', 'contacts.full_name as title', 'leads.status as sub'])
      .where(inScope).where('contacts.name_plain', 'like', plain).orderBy('leads.created_at', 'desc').limit(20).execute();
    case 'deal': return tx.selectFrom('deals').innerJoin('contacts', 'contacts.id', 'deals.contact_id').select(['deals.id', 'deals.title', 'deals.status as sub'])
      .where(inScope).where('deals.title', 'ilike', like).orderBy('deals.created_at', 'desc').limit(20).execute();
    case 'order': return tx.selectFrom('orders').innerJoin('contacts', 'contacts.id', 'orders.contact_id').select(['orders.id', 'orders.code as title', 'orders.status as sub'])
      .where(inScope).where('orders.code', 'ilike', like).orderBy('orders.created_at', 'desc').limit(20).execute();
    case 'product': return tx.selectFrom('products').select(['id', 'name as title', 'sku as sub']).where('active', '=', true)
      .where((eb) => eb.or([eb('name_plain', 'like', plain), eb('sku', 'ilike', like)])).orderBy('sku').limit(20).execute();
    case 'ticket': return tx.selectFrom('tickets').innerJoin('contacts', 'contacts.id', 'tickets.contact_id').select(['tickets.id', 'tickets.subject as title', 'tickets.code as sub'])
      .where(inScope).where((eb) => eb.or([eb('tickets.subject', 'ilike', like), eb('tickets.code', 'ilike', like)])).orderBy('tickets.created_at', 'desc').limit(20).execute();
    case 'project': return tx.selectFrom('re_projects').select(['id', 'name as title', 'code as sub'])
      .where((eb) => eb.or([eb('name', 'ilike', like), eb('code', 'ilike', like)])).orderBy('name').limit(20).execute();
  }
}

/** Kiểm các giá trị trỏ tới bản ghi khác còn tồn tại (nhân viên, bản ghi liên kết, tệp của chính bản ghi này). */
async function checkRefs(tx: Tx, defs: CustomFieldDef[], out: Record<string, unknown>, changed: Set<string>, ctx: { entity: CustomEntity; recordId?: string }) {
  for (const d of defs) {
    if (!changed.has(d.key) || out[d.key] === undefined) continue;
    const v = out[d.key];
    if (d.type === 'user') {
      const u = await tx.selectFrom('users').select('id').where('id', '=', String(v)).where('status', 'not in', ['locked', 'left', 'expired']).executeTakeFirst();
      if (!u) throw invalid(`Trường "${d.label}": nhân viên không tồn tại hoặc đã nghỉ`);
    } else if (d.type === 'ref' && d.refEntity) {
      if (!(await refTitles(tx, d.refEntity, [String(v)])).size) throw invalid(`Trường "${d.label}": không tìm thấy ${CUSTOM_ENTITY_LABEL[d.refEntity].toLowerCase()} được liên kết`);
    } else if (d.type === 'file') {
      const ids = v as string[];
      let q = tx.selectFrom('attachments').select('id').where('id', 'in', ids).where('deleted_at', 'is', null).where('entity', '=', ctx.entity);
      if (ctx.recordId) q = q.where('entity_id', '=', ctx.recordId);
      if ((await q.execute()).length !== ids.length) throw invalid(`Trường "${d.label}": tệp không thuộc bản ghi này hoặc đã bị xoá`);
    }
  }
}

const has = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * Ghi không áp quyền theo vai trò: hệ thống, hoặc mã nội bộ chạy với người dùng mà không truyền quyền
 * (nạp dữ liệu, bước nghiệp vụ tự động). API luôn truyền quyền nên người dùng thật luôn bị kiểm; agent không bao giờ được tin.
 */
export function trustedWrite(actor: { type: string }, access: DataAccess | undefined) {
  return actor.type === 'system' || (actor.type === 'user' && !access);
}

export interface ResolveCustomOptions {
  /** Kiểm trường bắt buộc chung (nhân viên tạo mới). Bản ghi do kênh/agent tự tạo không bị chặn vì thiếu trường. */
  checkRequired?: boolean;
  /** Đang tạo bản ghi: điền giá trị mặc định cho trường bỏ trống */
  creating?: boolean;
  /** Người sửa: trường không được xem thì bỏ qua, không được sửa mà đổi giá trị thì báo lỗi */
  access?: DataAccess;
  /** Hệ thống chép giá trị (chuyển lead thành cơ hội...): không áp quyền theo vai trò */
  trusted?: boolean;
  /** Id bản ghi (khi sửa), để kiểm tệp đính kèm thuộc đúng bản ghi */
  recordId?: string;
}

/**
 * Kiểm tra và gộp giá trị trường tùy chỉnh theo định nghĩa của cửa hàng.
 * `current` là giá trị đang lưu: chỉ các khóa có trong `input` được thay; null hoặc rỗng là xoá.
 * Khóa không có định nghĩa bị từ chối để dữ liệu không trôi nổi; trường đã ẩn thì bỏ qua (giữ giá trị cũ).
 * Trường công thức luôn tính lại khi lưu.
 */
export async function resolveCustom(tx: Tx, entity: CustomEntity, input: Record<string, unknown> | undefined, current: Record<string, unknown> = {}, opts: ResolveCustomOptions = {}) {
  const all = await listCustomFields(tx, entity, { includeHidden: true });
  const byKey = new Map(all.map((d) => [d.key, d]));
  const out: Record<string, unknown> = { ...current };
  const changed = new Set<string>();
  // Người dùng (có access) hoặc agent/hệ thống (không access, không trusted) đều bị áp quyền xem/sửa
  const guard = !opts.trusted;
  for (const [k, raw] of Object.entries(input ?? {})) {
    const def = byKey.get(k);
    if (!def) throw invalid(`Trường tùy chỉnh "${k}" chưa được khai báo`);
    if (def.hidden || def.type === 'formula') continue;
    if (guard && !canViewField(def, opts.access)) {
      // Ô trống gửi kèm (form cũ) thì bỏ qua; gửi giá trị thật vào trường không được xem thì báo rõ, không im lặng bỏ
      if (raw === null || raw === undefined || raw === '' || (Array.isArray(raw) && !raw.length)) continue;
      throw new DomainError('forbidden', `Vai trò của bạn không được xem, sửa trường "${def.label}"`);
    }
    const v = coerceCustomValue(def, raw);
    if (same(v, current[k])) continue;
    if (guard && !canEditField(def, opts.access)) throw new DomainError('forbidden', `Vai trò của bạn không được sửa trường "${def.label}"`);
    if (v === undefined) delete out[k]; else out[k] = v;
    changed.add(k);
  }
  if (opts.creating) {
    for (const d of all) {
      if (d.hidden || d.defaultValue === null || d.defaultValue === undefined || out[d.key] !== undefined) continue;
      out[d.key] = d.defaultValue;
    }
  }
  await checkRefs(tx, all, out, changed, { entity, recordId: opts.recordId });
  for (const d of all) {
    if (d.type !== 'formula' || !d.formula) continue;
    const r = evalFormula(parseFormula(d.formula), out);
    if (r === undefined) delete out[d.key]; else out[d.key] = r;
  }
  // Trường bắt buộc: khi tạo (nhân viên) và khi sửa thì không cho xoá trống. Tệp chỉ tải được sau khi lưu nên không bắt lúc tạo.
  const missing = all.filter((d) => d.required && !d.hidden && out[d.key] === undefined
    && (!guard || canEditField(d, opts.access))
    && !(opts.creating && d.type === 'file')
    && ((opts.checkRequired && opts.creating) || (input && has(input, d.key))));
  if (missing.length) throw invalid(`Thiếu trường bắt buộc: ${missing.map((d) => d.label).join(', ')}`);
  return out;
}

/**
 * Bắt buộc theo giai đoạn (A3): trước khi chuyển bản ghi sang bước `to`, các trường bắt buộc từ bước đó (hoặc bước
 * trước nó) phải có giá trị. Ví dụ CCCD người mua bắt buộc khi cơ hội sang "Đặt cọc" và mọi giai đoạn sau.
 */
export async function assertStageFields(tx: Tx, entity: CustomEntity, custom: unknown, to: string, opts: { pipelineId?: string; flow?: { key: string; label: string }[] } = {}) {
  const defs = (await listCustomFields(tx, entity)).filter((d) => d.requiredAt.length);
  if (!defs.length) return;
  const values = (custom ?? {}) as Record<string, unknown>;
  let reached: (stage: string) => boolean;
  let toLabel = to;
  if (entity === 'deal') {
    const stages = await tx.selectFrom('pipeline_stages').select(['id', 'name', 'position', 'pipeline_id', 'is_lost']).where('pipeline_id', '=', opts.pipelineId ?? '').execute();
    const target = stages.find((s) => s.id === to);
    if (!target || target.is_lost) return;
    toLabel = target.name;
    reached = (s) => { const st = stages.find((x) => x.id === s); return !!st && st.position <= target.position; };
  } else {
    const flow = opts.flow ?? STAGE_FLOWS[entity] ?? [];
    const idx = flow.findIndex((s) => s.key === to);
    if (idx < 0) return;
    toLabel = flow[idx]!.label;
    reached = (s) => { const i = flow.findIndex((x) => x.key === s); return i >= 0 && i <= idx; };
  }
  const missing = defs.filter((d) => d.requiredAt.some(reached) && (values[d.key] === undefined || values[d.key] === null || values[d.key] === '' || (Array.isArray(values[d.key]) && !(values[d.key] as unknown[]).length)));
  if (missing.length) throw invalid(`Cần nhập trước khi chuyển sang "${toLabel}": ${missing.map((d) => d.label).join(', ')}`);
}

/** Chép giá trị trường cùng mã (và cùng kiểu) từ đối tượng này sang đối tượng khác: lead → cơ hội → đơn (A4). */
export async function carryCustom(tx: Tx, from: CustomEntity, to: CustomEntity, source: unknown, base: Record<string, unknown> = {}) {
  if (!source || typeof source !== 'object') return base;
  const src = new Map((await listCustomFields(tx, from)).map((d) => [d.key, d]));
  const out = { ...base };
  for (const d of await listCustomFields(tx, to)) {
    const s = src.get(d.key);
    const v = (source as Record<string, unknown>)[d.key];
    if (!s || s.type !== d.type || d.type === 'file' || d.type === 'formula' || v === undefined || out[d.key] !== undefined) continue;
    try { out[d.key] = coerceCustomValue(d, v); } catch { /* lựa chọn khác nhau giữa hai đối tượng: bỏ qua */ }
  }
  return resolveCustom(tx, to, {}, out, { trusted: true });
}

// ---------- Lọc theo trường tùy chỉnh (A4) ----------

const Cond = z.union([
  z.string().max(200), z.number(), z.boolean(),
  z.array(z.string().max(100)).max(50),
  z.object({ min: z.number().optional(), max: z.number().optional(), from: z.string().max(10).optional(), to: z.string().max(10).optional(), contains: z.string().max(200).optional(), empty: z.boolean().optional() }),
]);
/**
 * Bộ lọc trường tùy chỉnh: { mã: điều kiện }. Chuỗi = bằng (lựa chọn) hoặc chứa (chữ); mảng = thuộc một trong;
 * { min, max } khoảng số; { from, to } khoảng ngày; { empty: true } chưa nhập. Trên URL truyền dạng JSON ở tham số `cf`.
 */
export const CustomFilter = z.preprocess((v) => {
  if (typeof v !== 'string') return v;
  try { return JSON.parse(v); } catch { return v; }
}, z.record(key, Cond).refine((o) => Object.keys(o).length <= 10, 'Tối đa 10 điều kiện trường tùy chỉnh')).optional();
export type CustomFilter = z.infer<typeof CustomFilter>;

/** Bỏ điều kiện trên trường người lọc không được xem (tránh dò giá trị trường nhạy cảm qua bộ lọc). */
export async function checkCustomFilter(tx: Tx, entity: CustomEntity, f: CustomFilter, a: Viewer) {
  if (!f || !Object.keys(f).length) return f;
  const defs = new Map((await listCustomFields(tx, entity, { includeHidden: true })).map((d) => [d.key, d]));
  for (const k of Object.keys(f)) {
    const d = defs.get(k);
    if (!d) throw invalid(`Trường tùy chỉnh "${k}" chưa được khai báo`);
    if (!canViewField(d, a)) throw new DomainError('forbidden', `Không được lọc theo trường "${d.label}"`);
  }
  return f;
}

/** Điều kiện SQL trên cột `<table>.custom`. Không cần định nghĩa: suy ra từ dạng điều kiện. */
export function customWhere(table: string, f: CustomFilter) {
  return (eb: ExpressionBuilder<any, any>): Expression<SqlBool> => {
    const col = sql.ref(`${table}.custom`);
    const c: Expression<SqlBool>[] = [];
    for (const [k, cond] of Object.entries(f ?? {})) {
      const v = sql`${col}->${k}`;
      const t = sql`${col}->>${k}`;
      if (typeof cond === 'boolean') c.push(sql<boolean>`${v} = to_jsonb(${cond}::boolean)`);
      else if (typeof cond === 'number') c.push(sql<boolean>`(jsonb_typeof(${v}) = 'number' and (${t})::numeric = ${cond})`);
      // Một giá trị: lựa chọn (chọn một hoặc nằm trong chọn nhiều) hoặc chứa chữ
      else if (typeof cond === 'string') c.push(sql<boolean>`(${v} ? ${cond} or (jsonb_typeof(${v}) = 'string' and ${t} ilike ${`%${cond}%`}))`);
      else if (Array.isArray(cond)) { if (cond.length) c.push(sql<boolean>`${v} ?| ${sql.val(cond)}::text[]`); }
      else {
        if (cond.empty === true) c.push(sql<boolean>`(${v} is null or ${v} = '""'::jsonb or ${v} = '[]'::jsonb)`);
        if (cond.empty === false) c.push(sql<boolean>`not (${v} is null or ${v} = '""'::jsonb or ${v} = '[]'::jsonb)`);
        if (cond.min !== undefined) c.push(sql<boolean>`(jsonb_typeof(${v}) = 'number' and (${t})::numeric >= ${cond.min})`);
        if (cond.max !== undefined) c.push(sql<boolean>`(jsonb_typeof(${v}) = 'number' and (${t})::numeric <= ${cond.max})`);
        if (cond.from) c.push(sql<boolean>`${t} >= ${cond.from}`);
        if (cond.to) c.push(sql<boolean>`${t} <= ${cond.to}`);
        if (cond.contains) c.push(sql<boolean>`${t} ilike ${`%${cond.contains}%`}`);
      }
    }
    return c.length ? eb.and(c) : eb.lit(true);
  };
}

// ---------- Chèn giá trị trường vào tin nhắn (A4) ----------

/** Tiền tố biến trường tùy chỉnh của khách trong mẫu SMS, email, câu trả lời mẫu: {khach.ma_truong}. */
export const CONTACT_PARAM_PREFIX = 'khach.';
/** Giá trị dạng chữ các trường không nhạy cảm của khách, khóa dạng "khach.<mã>". Trường trống thì chuỗi rỗng. */
export async function contactCustomParams(tx: Tx, contactId: string | null | undefined): Promise<Record<string, string>> {
  const defs = (await listCustomFields(tx, 'contact')).filter((d) => canViewField(d, undefined) && d.type !== 'file');
  const c = contactId ? await tx.selectFrom('contacts').select('custom').where('id', '=', contactId).executeTakeFirst() : undefined;
  const values = (c?.custom ?? {}) as Record<string, unknown>;
  const out: Record<string, string> = {};
  for (const d of defs) out[`${CONTACT_PARAM_PREFIX}${d.key}`] = await customText(tx, d, values[d.key]);
  return out;
}


// ---------- Sửa riêng giá trị trường tùy chỉnh (vai trò được giao sửa trường) ----------

export const UpdateCustomValuesInput = z.object({ custom: z.record(z.string(), z.unknown()) });

/**
 * Sửa giá trị trường tùy chỉnh của một bản ghi. Dùng khi người sửa có quyền ghi đối tượng, hoặc khi chỉ xem được
 * đối tượng nhưng được giao sửa đích danh trường đó (vai trò nằm trong "vai trò được sửa"), ví dụ kế toán nhập
 * phí môi giới của giao dịch mà không có quyền sửa giao dịch.
 */
export async function updateCustomValues(tx: Tx, tenantId: string, entity: CustomEntity, id: string, raw: unknown, actor: Actor,
  access: DataAccess, opts: { entityWrite: boolean }) {
  const { custom: input } = UpdateCustomValuesInput.parse(raw);
  if (!(await entityInScope(tx, entity, id, access))) throw notFound('bản ghi');
  const table = CUSTOM_TABLE[entity];
  const row = await (tx.selectFrom(table) as any).selectAll().where('id', '=', id).forUpdate().executeTakeFirst() as Record<string, any> | undefined;
  if (!row) throw notFound('bản ghi');
  const current = (row.custom ?? {}) as Record<string, unknown>;
  const out = await resolveCustom(tx, entity, input, current, { access, recordId: id });
  const changed = Object.keys(input).filter((k) => !same(out[k], current[k]));
  if (!opts.entityWrite) {
    const defs = new Map((await listCustomFields(tx, entity)).map((d) => [d.key, d]));
    const denied = changed.filter((k) => !(defs.get(k)?.editRoles.includes(access.role ?? '')));
    if (denied.length) throw new DomainError('forbidden', `Bạn chỉ được sửa trường được giao đích danh cho vai trò của mình (${denied.map((k) => defs.get(k)?.label ?? k).join(', ')})`);
  }
  if (!changed.length) return (await customRedactor(tx, entity, access))({ id, custom: current });
  // Đang ở bước cần trường thì không cho xoá trống
  if (entity === 'deal') { if (row.status === 'open') await assertStageFields(tx, 'deal', out, row.stage_id, { pipelineId: row.pipeline_id }); }
  else if (entity === 'transaction') { if (row.status === 'active') await assertStageFields(tx, entity, out, row.milestone, { flow: (row.milestones as { key: string; label: string }[]) ?? [] }); }
  else if (STAGE_FLOWS[entity] && row.status) await assertStageFields(tx, entity, out, row.status);
  await (tx.updateTable(table) as any).set({ custom: json(out), ...('updated_at' in row ? { updated_at: new Date() } : {}) }).where('id', '=', id).execute();
  const sens = new Set((await listCustomFields(tx, entity, { includeHidden: true })).filter((d) => d.sensitive).map((d) => d.key));
  const mask = (o: Record<string, unknown>) => Object.fromEntries(changed.map((k) => [k, sens.has(k) && o[k] !== undefined ? '***' : o[k] ?? null]));
  await audit(tx, tenantId, actor, `${entity}.custom_update`, table, id, mask(current), mask(out));
  return (await customRedactor(tx, entity, access))({ id, custom: out });
}
