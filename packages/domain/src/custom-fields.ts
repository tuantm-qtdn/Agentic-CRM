import type { Actor } from '@crm/contracts';
import { newId, type Tx } from '@crm/db';
import { z } from 'zod';
import { audit } from './audit';
import { invalid, notFound } from './errors';
import { json } from './json';

export const CustomEntities = ['contact', 'company', 'lead', 'deal', 'order'] as const;
export const CustomFieldTypes = ['text', 'number', 'date', 'select', 'multiselect', 'boolean'] as const;
export type CustomEntity = (typeof CustomEntities)[number];

export interface CustomFieldDef {
  id: string; entity: CustomEntity; key: string; label: string; type: (typeof CustomFieldTypes)[number];
  options: string[]; required: boolean; position: number;
  /** Nhạy cảm (sức khỏe, dị ứng): chỉ vai trò có quyền contact:sensitive mới xem, không đưa vào LLM (Q4) */
  sensitive: boolean;
}

export const SaveCustomFieldInput = z.object({
  entity: z.enum(CustomEntities),
  key: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, 'mã trường gồm chữ thường không dấu, số, gạch dưới; bắt đầu bằng chữ'),
  label: z.string().trim().min(1).max(100),
  type: z.enum(CustomFieldTypes),
  options: z.array(z.string().trim().min(1).max(100)).max(100).default([]),
  required: z.boolean().default(false),
  position: z.number().int().min(0).max(1000).default(0),
  sensitive: z.boolean().default(false),
}).refine((v) => !v.sensitive || v.entity === 'contact', { message: 'Chỉ trường của khách hàng mới đánh dấu nhạy cảm', path: ['sensitive'] });

const toDef = (r: Record<string, unknown>): CustomFieldDef => ({
  id: r.id as string, entity: r.entity as CustomEntity, key: r.key as string, label: r.label as string, type: r.type as CustomFieldDef['type'],
  options: (r.options as string[]) ?? [], required: Boolean(r.required), position: Number(r.position ?? 0), sensitive: Boolean(r.sensitive),
});

export async function listCustomFields(tx: Tx, entity?: CustomEntity): Promise<CustomFieldDef[]> {
  let q = tx.selectFrom('custom_field_defs').selectAll();
  if (entity) q = q.where('entity', '=', entity);
  return (await q.orderBy('entity').orderBy('position').orderBy('label').execute()).map(toDef);
}

/** Thêm hoặc sửa định nghĩa trường (theo entity + key). Không đổi được kiểu khi đã có dữ liệu khác kiểu: để đơn giản, chặn đổi kiểu. */
export async function saveCustomField(tx: Tx, tenantId: string, input: z.input<typeof SaveCustomFieldInput>, actor: Actor): Promise<CustomFieldDef> {
  const v = SaveCustomFieldInput.parse(input);
  if ((v.type === 'select' || v.type === 'multiselect') && !v.options.length) throw invalid('Trường dạng lựa chọn cần ít nhất một lựa chọn');
  const before = await tx.selectFrom('custom_field_defs').selectAll().where('entity', '=', v.entity).where('key', '=', v.key).executeTakeFirst();
  if (before && before.type !== v.type) throw invalid('Không đổi kiểu của trường đã tạo; hãy tạo trường mới');
  const values = { label: v.label, type: v.type, options: json(v.type === 'select' || v.type === 'multiselect' ? [...new Set(v.options)] : []), required: v.required, position: v.position, sensitive: v.sensitive, updated_at: new Date() };
  const row = before
    ? await tx.updateTable('custom_field_defs').set(values).where('id', '=', before.id).returningAll().executeTakeFirstOrThrow()
    : await tx.insertInto('custom_field_defs').values({ tenant_id: tenantId, id: newId(), entity: v.entity, key: v.key, ...values }).returningAll().executeTakeFirstOrThrow();
  await audit(tx, tenantId, actor, before ? 'custom_field.update' : 'custom_field.create', 'custom_field_defs', row.id, before ? toDef(before) : null, toDef(row));
  return toDef(row);
}

/** Mã các trường nhạy cảm của khách. */
export async function sensitiveKeys(tx: Tx): Promise<string[]> {
  return (await tx.selectFrom('custom_field_defs').select('key').where('entity', '=', 'contact').where('sensitive', '=', true).execute()).map((r) => r.key);
}

/** Bỏ các trường nhạy cảm khỏi `custom` (người không có quyền, agent, hệ thống). */
export function redactCustom<T extends { custom?: unknown }>(row: T, keys: string[]): T {
  if (!keys.length || !row.custom || typeof row.custom !== 'object') return row;
  const custom = { ...(row.custom as Record<string, unknown>) };
  for (const k of keys) delete custom[k];
  return { ...row, custom };
}

/** Xóa định nghĩa trường. Dữ liệu đã nhập vẫn nằm trong cột custom nhưng không còn hiển thị. */
export async function deleteCustomField(tx: Tx, tenantId: string, id: string, actor: Actor) {
  const before = await tx.selectFrom('custom_field_defs').selectAll().where('id', '=', id).executeTakeFirst();
  if (!before) throw notFound('trường tùy biến');
  await tx.deleteFrom('custom_field_defs').where('id', '=', id).execute();
  await audit(tx, tenantId, actor, 'custom_field.delete', 'custom_field_defs', id, toDef(before), null);
}

/** Kiểm tra và chuẩn hóa một giá trị theo định nghĩa trường. Trả undefined nếu rỗng. */
export function coerceCustomValue(def: CustomFieldDef, raw: unknown): unknown {
  if (raw === null || raw === undefined || raw === '' || (Array.isArray(raw) && !raw.length)) return undefined;
  const bad = (why: string) => invalid(`Trường "${def.label}": ${why}`);
  switch (def.type) {
    case 'text': { const s = String(raw).trim(); if (s.length > 2000) throw bad('quá 2000 ký tự'); return s || undefined; }
    case 'number': {
      const n = typeof raw === 'number' ? raw : Number(String(raw).replace(/\s/g, '').replace(',', '.'));
      if (!Number.isFinite(n)) throw bad('phải là số'); return n;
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
  }
}

/**
 * Kiểm tra giá trị trường tùy biến theo định nghĩa của tenant.
 * `current` là giá trị đang lưu (khi sửa): chỉ các khóa có trong `input` được thay; null hoặc rỗng là xóa.
 * Khóa không có định nghĩa bị từ chối để dữ liệu không trôi nổi.
 * Trường bắt buộc: kiểm khi nhân viên tạo mới (`checkRequired`), và khi sửa thì không cho xóa trống trường bắt buộc.
 * Bản ghi do kênh/agent tự tạo (khách nhắn tin lần đầu) không bị chặn vì thiếu trường.
 */
const k_in = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);

export async function resolveCustom(tx: Tx, entity: CustomEntity, input: Record<string, unknown> | undefined, current: Record<string, unknown> = {}, opts: { checkRequired?: boolean } = {}) {
  const defs = await listCustomFields(tx, entity);
  const byKey = new Map(defs.map((d) => [d.key, d]));
  const out: Record<string, unknown> = { ...current };
  for (const [k, raw] of Object.entries(input ?? {})) {
    const def = byKey.get(k);
    if (!def) throw invalid(`Trường tùy biến "${k}" chưa được khai báo`);
    const v = coerceCustomValue(def, raw);
    if (v === undefined) delete out[k]; else out[k] = v;
  }
  const missing = defs.filter((d) => d.required && out[d.key] === undefined && (opts.checkRequired || (input && k_in(input, d.key))));
  if (missing.length) throw invalid(`Thiếu trường bắt buộc: ${missing.map((d) => d.label).join(', ')}`);
  return out;
}
