import { json } from './json';
import { contactScope, type DataAccess } from './scope';
import { createEvent, Topics, type Actor } from '@crm/contracts';
import { newId, sql, type Tx } from '@crm/db';
import { enqueue } from '@crm/kafka';
import { z } from 'zod';
import { notFound } from './errors';
import { normalizeVnPhone, removeVietnameseTones } from './phone';

export const CreateContactInput = z.object({
  fullName: z.string().min(1).max(200),
  phone: z.string().optional(),
  email: z.string().email().optional(),
  tags: z.array(z.string()).optional(),
  custom: z.record(z.string(), z.unknown()).optional(),
});
export type CreateContactInput = z.infer<typeof CreateContactInput>;

export async function createContact(tx: Tx, tenantId: string, input: CreateContactInput, actor: Actor, opts: { branchId?: string | null } = {}) {
  const id = newId();
  const phone = normalizeVnPhone(input.phone);
  const row = await tx.insertInto('contacts').values({
    tenant_id: tenantId, id, full_name: input.fullName, phone, email: input.email ?? null,
    company_id: null, owner_id: actor.type === 'user' ? actor.id : null, branch_id: opts.branchId ?? null, summary: null,
    tags: input.tags ?? [], custom: json(input.custom ?? {}),
  }).returningAll().executeTakeFirstOrThrow();
  if (phone) await addIdentity(tx, tenantId, id, 'phone', phone);
  if (input.email) await addIdentity(tx, tenantId, id, 'email', input.email.toLowerCase());
  await addTimeline(tx, tenantId, id, 'contact.created', `Tạo hồ sơ khách ${input.fullName}`, actor);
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

export async function searchContacts(tx: Tx, q: { query?: string; limit?: number; cursor?: string }, access?: DataAccess) {
  let qb = tx.selectFrom('contacts').selectAll().where('deleted_at', 'is', null).where(contactScope(access));
  if (q.query) {
    const phone = normalizeVnPhone(q.query);
    const plain = `%${removeVietnameseTones(q.query).toLowerCase()}%`;
    // Dev/demo tìm bằng SQL; production đi qua OpenSearch (analyzer tiếng Việt + bỏ dấu).
    qb = qb.where((eb) => eb.or([
      eb(sql`lower(translate(full_name, 'àáảãạăằắẳẵặâầấẩẫậèéẻẽẹêềếểễệìíỉĩịòóỏõọôồốổỗộơờớởỡợùúủũụưừứửữựỳýỷỹỵđÀÁẢÃẠĂẰẮẲẴẶÂẦẤẨẪẬÈÉẺẼẸÊỀẾỂỄỆÌÍỈĨỊÒÓỎÕỌÔỒỐỔỖỘƠỜỚỞỠỢÙÚỦŨỤƯỪỨỬỮỰỲÝỶỸỴĐ', 'aaaaaaaaaaaaaaaaaeeeeeeeeeeeiiiiiooooooooooooooooouuuuuuuuuuuyyyyydAAAAAAAAAAAAAAAAAEEEEEEEEEEEIIIIIOOOOOOOOOOOOOOOOOUUUUUUUUUUUYYYYYD'))`, 'like', plain),
      ...(phone ? [eb('phone', '=', phone)] : []),
      eb('email', 'ilike', `%${q.query}%`),
    ]));
  }
  if (q.cursor) qb = qb.where('id', '<', q.cursor);
  return qb.orderBy('id', 'desc').limit(Math.min(q.limit ?? 50, 200)).execute();
}

export async function addTimeline(tx: Tx, tenantId: string, contactId: string, kind: string, summary: string, actor: Actor, refId?: string) {
  await tx.insertInto('timeline_events').values({
    tenant_id: tenantId, id: newId(), contact_id: contactId, kind, summary, ref_id: refId ?? null, actor_type: actor.type, actor_id: actor.id,
  }).execute();
}
