import type { Actor } from '@crm/contracts';
import { newId, sql, type Tx } from '@crm/db';
import { z } from 'zod';
import { json } from './json';
import { paginate, type ListQuery, type Page } from './list';

/** Ghi nhật ký thao tác (ai, làm gì, trên bản ghi nào, trước/sau). Gọi trong cùng transaction với thay đổi. */
export async function audit(tx: Tx, tenantId: string, actor: Actor, action: string, entity: string, entityId: string | null, before: unknown, after: unknown) {
  await tx.insertInto('audit_logs').values({ tenant_id: tenantId, id: newId(), actor_type: actor.type, actor_id: actor.id, action, entity, entity_id: entityId, before: json(before), after: json(after) }).execute();
}

/** Bỏ các trường kỹ thuật không cần đưa vào nhật ký (tenant, cột sinh tự động). */
export function auditable<T extends Record<string, unknown>>(row: T | undefined | null): Partial<T> | null {
  if (!row) return null;
  const { tenant_id: _t, name_plain: _n, updated_at: _u, ...rest } = row as Record<string, unknown>;
  return rest as Partial<T>;
}

export const AuditFilter = z.object({
  entity: z.string().max(60).optional(),
  entityId: z.string().max(100).optional(),
  actorId: z.string().max(100).optional(),
  action: z.string().max(60).optional(),
  from: z.string().datetime({ offset: true }).or(z.string().date()).optional(),
  to: z.string().datetime({ offset: true }).or(z.string().date()).optional(),
});

/**
 * Bỏ giá trị trường nhạy cảm khỏi bản ghi nhật ký: mọi đối tượng `custom` (hồ sơ khách trước/sau, bản giữ/bản gộp khi gộp khách)
 * ở bất kỳ độ sâu nào đều xóa các khóa nhạy cảm. Nhật ký vẫn lưu đủ để người có quyền xem.
 */
export function redactAuditValue(v: unknown, keys: readonly string[]): unknown {
  if (!keys.length || v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.map((x) => redactAuditValue(x, keys));
  const out: Record<string, unknown> = {};
  for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
    if (k === 'custom' && val && typeof val === 'object' && !Array.isArray(val)) {
      out[k] = Object.fromEntries(Object.entries(val as Record<string, unknown>).filter(([ck]) => !keys.includes(ck)));
    } else out[k] = redactAuditValue(val, keys);
  }
  return out;
}

/**
 * Tra cứu nhật ký thao tác, mới nhất trước; `q` tìm theo hành động. Kèm tên người làm (nhân viên).
 * `hideKeys`: mã trường người xem không được thấy (hiddenCustomKeys); không truyền thì che mọi trường nhạy cảm.
 */
export async function listAuditLogs(tx: Tx, query: ListQuery, f: z.infer<typeof AuditFilter>, opts: { hideKeys?: readonly string[] } = {}): Promise<Page<Record<string, unknown>>> {
  let qb = tx.selectFrom('audit_logs').select([
    'audit_logs.id', 'audit_logs.at', 'audit_logs.actor_type', 'audit_logs.actor_id', 'audit_logs.action', 'audit_logs.entity',
    'audit_logs.entity_id', 'audit_logs.before', 'audit_logs.after',
    sql<string | null>`(select u.full_name from users u where u.id::text = audit_logs.actor_id)`.as('actor_name'),
  ]);
  if (f.entity) qb = qb.where('audit_logs.entity', '=', f.entity);
  if (f.entityId) qb = qb.where('audit_logs.entity_id', '=', f.entityId);
  if (f.actorId) qb = qb.where('audit_logs.actor_id', '=', f.actorId);
  if (f.action) qb = qb.where('audit_logs.action', '=', f.action);
  if (f.from) qb = qb.where('audit_logs.at', '>=', new Date(f.from));
  // Ngày kết thúc dạng YYYY-MM-DD tính hết ngày đó.
  if (f.to) qb = qb.where('audit_logs.at', '<', /^\d{4}-\d{2}-\d{2}$/.test(f.to) ? new Date(new Date(f.to).getTime() + 86_400_000) : new Date(f.to));
  if (query.q) qb = qb.where('audit_logs.action', 'ilike', `%${query.q.replace(/[\\%_]/g, '\\$&')}%`);
  const page = await paginate(qb, query, { at: 'audit_logs.at' }, { defaultSort: 'at:desc', tiebreak: 'audit_logs.id' }) as Page<Record<string, unknown>>;
  // Không truyền: che mọi trường nhạy cảm (an toàn mặc định). Truy vấn trực tiếp để tránh vòng import audit ↔ custom-fields
  const keys = opts.hideKeys ?? (await tx.selectFrom('custom_field_defs').select('key').where('sensitive', '=', true).execute()).map((r) => r.key);
  if (!keys.length) return page;
  return { ...page, items: page.items.map((r) => ({ ...r, before: redactAuditValue(r.before, keys), after: redactAuditValue(r.after, keys) })) };
}
