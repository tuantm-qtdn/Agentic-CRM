import { json } from './json';
import { contactScope, type DataAccess } from './scope';
import { paginate, type ListQuery, type Page } from './list';
import { createEvent, Topics, type Actor } from '@crm/contracts';
import { newId, sql, type Tx } from '@crm/db';
import { enqueue } from '@crm/kafka';
import { z } from 'zod';
import { invalid, notFound } from './errors';
import { audit, auditable } from './audit';
import { resolveCustom } from './custom-fields';
import { normalizeVnPhone, removeVietnameseTones } from './phone';

export const CreateContactInput = z.object({
  fullName: z.string().min(1).max(200),
  phone: z.string().optional(),
  email: z.string().email().optional(),
  tags: z.array(z.string()).optional(),
  custom: z.record(z.string(), z.unknown()).optional(),
});
export type CreateContactInput = z.infer<typeof CreateContactInput>;

export async function createContact(tx: Tx, tenantId: string, input: CreateContactInput, actor: Actor, opts: { branchId?: string | null; skipRequired?: boolean } = {}) {
  const id = newId();
  const phone = normalizeVnPhone(input.phone);
  const custom = await resolveCustom(tx, 'contact', input.custom, {}, { checkRequired: actor.type === 'user' && !opts.skipRequired });
  const row = await tx.insertInto('contacts').values({
    tenant_id: tenantId, id, full_name: input.fullName, phone, email: input.email ?? null,
    company_id: null, owner_id: actor.type === 'user' ? actor.id : null, branch_id: opts.branchId ?? null, summary: null,
    tags: input.tags ?? [], custom: json(custom),
  }).returningAll().executeTakeFirstOrThrow();
  if (phone) await addIdentity(tx, tenantId, id, 'phone', phone);
  if (input.email) await addIdentity(tx, tenantId, id, 'email', input.email.toLowerCase());
  await addTimeline(tx, tenantId, id, 'contact.created', `Tạo hồ sơ khách ${input.fullName}`, actor);
  if (actor.type === 'user') await audit(tx, tenantId, actor, 'contact.create', 'contacts', id, null, auditable(row));
  await enqueue(tx, Topics.ContactChanged, createEvent({ type: Topics.ContactChanged, tenantId, actor, data: { contactId: id, change: 'created' } }));
  return row;
}

export async function addIdentity(tx: Tx, tenantId: string, contactId: string, kind: string, value: string) {
  await tx.insertInto('contact_identities').values({ tenant_id: tenantId, id: newId(), contact_id: contactId, kind, value })
    .onConflict((oc) => oc.columns(['tenant_id', 'kind', 'value']).doNothing()).execute();
}

/** Tìm khách theo định danh kênh (Zalo ID, PSID, SĐT...), chưa có thì tạo mới. */
export async function findOrCreateByIdentity(tx: Tx, tenantId: string, kind: string, value: string, displayName: string | undefined, actor: Actor) {
  const found = await tx.selectFrom('contact_identities').select('contact_id')
    .where('kind', '=', kind).where('value', '=', value).executeTakeFirst();
  if (found) return { contactId: found.contact_id, created: false };
  const c = await createContact(tx, tenantId, { fullName: displayName ?? `Khách ${kind} ${value.slice(-4)}` }, actor);
  await addIdentity(tx, tenantId, c.id, kind, value);
  return { contactId: c.id, created: true };
}

export async function getContact(tx: Tx, id: string, access?: DataAccess) {
  const c = await tx.selectFrom('contacts').selectAll().where('id', '=', id).where('deleted_at', 'is', null).where(contactScope(access)).executeTakeFirst();
  if (!c) throw notFound('khách hàng');
  const timeline = await tx.selectFrom('timeline_events').selectAll().where('contact_id', '=', id).orderBy('occurred_at', 'desc').limit(50).execute();
  const identities = await tx.selectFrom('contact_identities').select(['kind', 'value']).where('contact_id', '=', id).execute();
  return { ...c, identities, timeline };
}

/** Thoát ký tự đại diện của LIKE trong chuỗi người dùng gõ. */
export const likeEsc = (s: string) => s.replace(/[\\%_]/g, '\\$&');

/** Điều kiện tìm khách theo tên (bỏ dấu), số điện thoại, email. Dùng lại cho danh sách có join contacts. */
export function contactSearch(query: string) {
  const phone = normalizeVnPhone(query);
  const plain = `%${likeEsc(removeVietnameseTones(query).toLowerCase())}%`;
  return (eb: any) => eb.or([
    eb('contacts.name_plain', 'like', plain),
    ...(phone ? [eb('contacts.phone', '=', phone)] : []),
    eb(sql`lower(contacts.email)`, 'like', `%${likeEsc(query.toLowerCase())}%`),
  ]);
}

/** Tìm nhanh (agent tool, ô chọn khách): tối đa 200 bản ghi, không đếm tổng. */
export async function searchContacts(tx: Tx, q: { query?: string; limit?: number; cursor?: string }, access?: DataAccess) {
  let qb = tx.selectFrom('contacts').selectAll().where('deleted_at', 'is', null).where(contactScope(access));
  if (q.query) qb = qb.where(contactSearch(q.query));
  if (q.cursor) qb = qb.where('id', '<', q.cursor);
  return qb.orderBy('id', 'desc').limit(Math.min(q.limit ?? 50, 200)).execute();
}

export const ContactFilter = z.object({
  tag: z.string().max(60).optional(),
  ownerId: z.string().uuid().optional(),
  branchId: z.string().uuid().optional(),
});

/** Danh sách khách chuẩn K2: phân trang, sắp xếp, lọc phía server. */
export async function listContacts(tx: Tx, query: ListQuery, filter: z.infer<typeof ContactFilter>, access?: DataAccess): Promise<Page<Record<string, unknown>>> {
  let qb = tx.selectFrom('contacts').leftJoin('users as owner', 'owner.id', 'contacts.owner_id')
    .select(['contacts.id', 'contacts.full_name', 'contacts.phone', 'contacts.email', 'contacts.tags', 'contacts.owner_id', 'contacts.branch_id', 'contacts.created_at', 'contacts.updated_at', 'contacts.custom', 'owner.full_name as owner_name'])
    .where('contacts.deleted_at', 'is', null).where(contactScope(access));
  if (query.q) qb = qb.where(contactSearch(query.q));
  if (filter.tag) qb = qb.where(sql<boolean>`${filter.tag} = any(contacts.tags)`);
  if (filter.ownerId) qb = qb.where('contacts.owner_id', '=', filter.ownerId);
  if (filter.branchId) qb = qb.where('contacts.branch_id', '=', filter.branchId);
  return paginate(qb, query, { full_name: 'contacts.full_name', created_at: 'contacts.created_at', updated_at: 'contacts.updated_at' }, { defaultSort: 'created_at:desc', tiebreak: 'contacts.id' });
}

export const UpdateContactInput = z.object({
  fullName: z.string().trim().min(1).max(200).optional(),
  phone: z.string().nullish(),
  email: z.string().email().nullish(),
  tags: z.array(z.string().trim().min(1).max(60)).max(30).optional(),
  ownerId: z.string().uuid().nullish(),
  custom: z.record(z.string(), z.unknown()).optional(),
});

/** Sửa hồ sơ khách: chuẩn hóa SĐT, thêm định danh mới, ghi dòng thời gian và sự kiện. */
export async function updateContact(tx: Tx, tenantId: string, id: string, input: z.infer<typeof UpdateContactInput>, actor: Actor, access?: DataAccess) {
  const before = await tx.selectFrom('contacts').selectAll().where('id', '=', id).where('deleted_at', 'is', null).where(contactScope(access)).executeTakeFirst();
  if (!before) throw notFound('khách hàng');
  const set: Record<string, unknown> = { updated_at: new Date() };
  if (input.fullName !== undefined) set.full_name = input.fullName;
  if (input.phone !== undefined) set.phone = normalizeVnPhone(input.phone);
  if (input.email !== undefined) set.email = input.email?.toLowerCase() ?? null;
  if (input.tags !== undefined) set.tags = [...new Set(input.tags)];
  if (input.ownerId !== undefined) {
    if (input.ownerId && !(await tx.selectFrom('users').select('id').where('id', '=', input.ownerId).executeTakeFirst())) throw invalid('Người phụ trách không tồn tại');
    set.owner_id = input.ownerId ?? null;
  }
  if (input.custom !== undefined) set.custom = json(await resolveCustom(tx, 'contact', input.custom, (before.custom ?? {}) as Record<string, unknown>));
  const after = await tx.updateTable('contacts').set(set).where('id', '=', id).returningAll().executeTakeFirstOrThrow();
  if (after.phone && after.phone !== before.phone) await addIdentity(tx, tenantId, id, 'phone', after.phone);
  if (after.email && after.email !== before.email) await addIdentity(tx, tenantId, id, 'email', after.email);
  await addTimeline(tx, tenantId, id, 'contact.updated', 'Cập nhật hồ sơ khách', actor);
  await audit(tx, tenantId, actor, 'contact.update', 'contacts', id, auditable(before), auditable(after));
  await enqueue(tx, Topics.ContactChanged, createEvent({ type: Topics.ContactChanged, tenantId, actor, data: { contactId: id, change: 'updated' } }));
  return after;
}

export async function addTimeline(tx: Tx, tenantId: string, contactId: string, kind: string, summary: string, actor: Actor, refId?: string) {
  await tx.insertInto('timeline_events').values({
    tenant_id: tenantId, id: newId(), contact_id: contactId, kind, summary, ref_id: refId ?? null, actor_type: actor.type, actor_id: actor.id,
  }).execute();
}
