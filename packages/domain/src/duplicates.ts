import { createEvent, Topics, type Actor } from '@crm/contracts';
import { newId, sql, type Tx } from '@crm/db';
import { enqueue } from '@crm/kafka';
import { z } from 'zod';
import { audit, auditable } from './audit';
import { addTimeline, contactSearch } from './contacts';
import { DomainError, invalid, notFound } from './errors';
import { json } from './json';
import { paginate, type ListQuery, type Page } from './list';
import { contactInScope, type DataAccess } from './scope';

/** Hoàn tác gộp được trong 7 ngày (M2-05). */
export const MERGE_UNDO_DAYS = 7;
/** Tên giống nhau từ mức này (pg_trgm similarity) và cùng công ty thì nghi trùng. */
export const NAME_SIMILARITY = 0.9;

/** Bảng con trỏ tới khách qua cột contact_id: chuyển hết sang hồ sơ giữ lại khi gộp. */
const CHILD_TABLES = ['contact_identities', 'timeline_events', 'leads', 'deals', 'orders', 'tasks', 'conversations', 'consents'] as const;
type ChildTable = (typeof CHILD_TABLES)[number];

/** Các trường người gộp chọn giữ giá trị của hồ sơ nào. */
export const MERGE_FIELDS = ['full_name', 'phone', 'email', 'address', 'birthday', 'gender', 'source', 'company_id', 'owner_id', 'branch_id'] as const;
type MergeField = (typeof MERGE_FIELDS)[number];

/**
 * Quét cặp trùng trong cửa hàng hiện tại (RLS) hoặc mọi cửa hàng (withSystem, việc hằng đêm):
 * cùng SĐT hoặc email là trùng chắc chắn; tên giống trên 90% và cùng công ty là nghi trùng.
 * Cặp đã đánh dấu "không trùng" giữ nguyên, không hiện lại.
 */
export async function scanDuplicates(tx: Tx): Promise<number> {
  const r = await sql`
    insert into duplicate_candidates (tenant_id, contact_a, contact_b, reason, score)
    select a.tenant_id, a.id, b.id, 'phone', 1 from contacts a
      join contacts b on b.tenant_id = a.tenant_id and b.phone = a.phone and a.id < b.id
      where a.phone is not null and a.deleted_at is null and b.deleted_at is null and a.anonymized_at is null and b.anonymized_at is null
    union all
    select a.tenant_id, a.id, b.id, 'email', 1 from contacts a
      join contacts b on b.tenant_id = a.tenant_id and lower(b.email) = lower(a.email) and a.id < b.id
      where a.email is not null and a.deleted_at is null and b.deleted_at is null and a.anonymized_at is null and b.anonymized_at is null
    union all
    select a.tenant_id, a.id, b.id, 'name', round(similarity(a.name_plain, b.name_plain)::numeric, 3) from contacts a
      join contacts b on b.tenant_id = a.tenant_id and b.company_id = a.company_id and a.id < b.id
      where a.company_id is not null and a.deleted_at is null and b.deleted_at is null and a.anonymized_at is null and b.anonymized_at is null
        and similarity(a.name_plain, b.name_plain) >= ${NAME_SIMILARITY}
    on conflict (tenant_id, contact_a, contact_b) do nothing`.execute(tx);
  return Number(r.numAffectedRows ?? 0);
}

/** Người làm khi hệ thống tự gộp. */
const SYSTEM_ACTOR: Actor = { type: 'system', id: 'auto-merge' };

/**
 * Tự gộp cặp trùng chắc chắn (cùng SĐT hoặc email) của một cửa hàng đã bật cài đặt tự gộp (Q2 của M2).
 * Hồ sơ tạo trước được giữ; trường trống lấy từ hồ sơ kia. Cặp nghi trùng theo tên luôn chờ người duyệt.
 * Vẫn hoàn tác được trong 7 ngày như gộp tay.
 */
export async function autoMergeDuplicates(tx: Tx, tenantId: string, limit = 500): Promise<number> {
  const t = await tx.selectFrom('tenants').select('auto_merge_duplicates').where('id', '=', tenantId).executeTakeFirst();
  if (!t?.auto_merge_duplicates) return 0;
  const pairs = await tx.selectFrom('duplicate_candidates as d')
    .innerJoin('contacts as a', (j) => j.onRef('a.id', '=', 'd.contact_a').onRef('a.tenant_id', '=', 'd.tenant_id'))
    .innerJoin('contacts as b', (j) => j.onRef('b.id', '=', 'd.contact_b').onRef('b.tenant_id', '=', 'd.tenant_id'))
    .select(['d.contact_a', 'd.contact_b', 'a.created_at as a_at', 'b.created_at as b_at'])
    .where('d.tenant_id', '=', tenantId).where('d.status', '=', 'pending').where('d.reason', 'in', ['phone', 'email'])
    .orderBy('d.created_at').limit(limit).execute();
  let merged = 0;
  for (const p of pairs) {
    const [keepId, mergeId] = new Date(p.a_at) <= new Date(p.b_at) ? [p.contact_a, p.contact_b] : [p.contact_b, p.contact_a];
    // Hồ sơ có thể đã bị gộp ở cặp trước trong cùng lượt: bỏ qua
    const alive = await tx.selectFrom('contacts').select('id').where('id', 'in', [keepId, mergeId]).where('deleted_at', 'is', null).execute();
    if (alive.length < 2) continue;
    await mergeContacts(tx, tenantId, { keepId, mergeId, takeFromMerged: [] }, SYSTEM_ACTOR);
    merged++;
  }
  return merged;
}

export const DuplicateFilter = z.object({ status: z.enum(['pending', 'merged', 'dismissed']).default('pending') });

const side = (alias: 'a' | 'b') => sql<Record<string, unknown>>`(select json_build_object('id', c.id, 'full_name', c.full_name, 'phone', c.phone, 'email', c.email,
  'address', c.address, 'birthday', c.birthday, 'gender', c.gender, 'source', c.source, 'company_id', c.company_id, 'owner_id', c.owner_id, 'branch_id', c.branch_id,
  'tags', c.tags, 'created_at', c.created_at, 'company_name', (select name from companies where id = c.company_id),
  'owner_name', (select full_name from users where id = c.owner_id),
  'order_count', (select count(*) from orders o where o.contact_id = c.id and o.status in ('confirmed','paid','shipping','completed')),
  'conversation_count', (select count(*) from conversations v where v.contact_id = c.id))
  from contacts c where c.id = duplicate_candidates.${sql.ref(`contact_${alias}`)})`;

/** Danh sách cặp trùng kèm thông tin hai hồ sơ để so sánh. */
export async function listDuplicates(tx: Tx, query: ListQuery, f: z.infer<typeof DuplicateFilter>): Promise<Page<Record<string, unknown>>> {
  let qb = tx.selectFrom('duplicate_candidates')
    .select(['duplicate_candidates.id', 'reason', 'score', 'status', 'resolved_at', 'duplicate_candidates.created_at', side('a').as('a'), side('b').as('b')])
    .where('status', '=', f.status);
  // Tìm theo tên, SĐT, email của một trong hai hồ sơ
  if (query.q) {
    const q = query.q;
    qb = qb.where((eb) => eb.exists(eb.selectFrom('contacts').select('contacts.id')
      .where((e) => e.or([e('contacts.id', '=', e.ref('duplicate_candidates.contact_a')), e('contacts.id', '=', e.ref('duplicate_candidates.contact_b'))]))
      .where(contactSearch(q))));
  }
  return paginate(qb, query, { created_at: 'duplicate_candidates.created_at', score: 'duplicate_candidates.score' }, { defaultSort: 'created_at:desc', tiebreak: 'duplicate_candidates.id' });
}

export async function countPendingDuplicates(tx: Tx) {
  const r = await tx.selectFrom('duplicate_candidates').select((eb) => eb.fn.countAll<string>().as('n')).where('status', '=', 'pending').executeTakeFirst();
  return Number(r?.n ?? 0);
}

/** Đánh dấu "không trùng": cặp này không hiện lại ở lần quét sau. */
export async function dismissDuplicate(tx: Tx, tenantId: string, id: string, actor: Actor) {
  const row = await tx.updateTable('duplicate_candidates').set({ status: 'dismissed', resolved_by: actor.type === 'user' ? actor.id : null, resolved_at: new Date() })
    .where('id', '=', id).where('status', '=', 'pending').returningAll().executeTakeFirst();
  if (!row) throw notFound('cặp trùng đang chờ');
  await audit(tx, tenantId, actor, 'contact.duplicate_dismiss', 'contacts', row.contact_a, null, { contact_a: row.contact_a, contact_b: row.contact_b });
}

export const MergeInput = z.object({
  keepId: z.string().uuid(),
  mergeId: z.string().uuid(),
  /** Trường nào lấy giá trị của hồ sơ bị gộp; trường không nêu giữ giá trị của hồ sơ giữ lại (trống thì lấy của hồ sơ kia). */
  takeFromMerged: z.array(z.enum(MERGE_FIELDS)).default([]),
});

/**
 * Gộp hai hồ sơ (M2-05, luật L04, L05). Chạy trong một giao dịch:
 * - chuyển danh tính, dòng thời gian, lead, deal, đơn, việc, hội thoại, đồng ý, tệp sang hồ sơ giữ lại;
 * - chọn giá trị từng trường, gộp tag và trường tùy biến;
 * - đồng ý chặt hơn thắng: hồ sơ nào đã từ chối một kênh, mục đích thì hồ sơ sau gộp cũng từ chối;
 * - hồ sơ bị gộp ẩn đi và trỏ sang hồ sơ giữ lại; lưu ảnh chụp để hoàn tác trong 7 ngày.
 */
export async function mergeContacts(tx: Tx, tenantId: string, input: z.infer<typeof MergeInput>, actor: Actor, access?: DataAccess) {
  const { keepId, mergeId } = input;
  if (keepId === mergeId) throw invalid('Chọn hai hồ sơ khác nhau');
  const [keep, merged] = await Promise.all([keepId, mergeId].map((id) => tx.selectFrom('contacts').selectAll().where('id', '=', id).where('deleted_at', 'is', null).executeTakeFirst()));
  if (!keep || !merged) throw notFound('hồ sơ khách (có thể đã bị gộp hoặc xóa)');
  if (keep.anonymized_at || merged.anonymized_at) throw invalid('Không gộp được hồ sơ đã ẩn danh');
  if (!(await contactInScope(tx, keepId, access)) || !(await contactInScope(tx, mergeId, access))) throw notFound('hồ sơ khách');

  // Đồng ý hiện tại của từng hồ sơ trước khi chuyển (để áp luật "từ chối thắng")
  const latest = async (id: string) => (await sql<{ channel: string; purpose: string; granted: boolean }>`
    select distinct on (channel, purpose) channel, purpose, granted from consents where contact_id = ${id} order by channel, purpose, recorded_at desc`.execute(tx)).rows;
  const denied = new Map<string, { channel: string; purpose: string }>();
  for (const r of [...(await latest(keepId)), ...(await latest(mergeId))]) if (!r.granted) denied.set(`${r.channel}|${r.purpose}`, r);

  const moved: Partial<Record<ChildTable | 'attachments', string[]>> = {};
  for (const t of CHILD_TABLES) {
    const rows = await (tx.updateTable(t) as any).set({ contact_id: keepId }).where('contact_id', '=', mergeId).returning('id').execute() as { id: string }[];
    if (rows.length) moved[t] = rows.map((r) => r.id);
  }
  const att = await tx.updateTable('attachments').set({ entity_id: keepId }).where('entity', '=', 'contact').where('entity_id', '=', mergeId).returning('id').execute();
  if (att.length) moved.attachments = att.map((r) => r.id);

  const consentsAdded: string[] = [];
  for (const d of denied.values()) {
    const id = newId();
    await tx.insertInto('consents').values({ tenant_id: tenantId, id, contact_id: keepId, channel: d.channel, purpose: d.purpose, granted: false, source: 'merge', evidence: json({ mergedFrom: mergeId }) }).execute();
    consentsAdded.push(id);
  }

  const set: Record<string, unknown> = { updated_at: new Date() };
  for (const f of MERGE_FIELDS) {
    const take = input.takeFromMerged.includes(f) || keep[f as MergeField] === null;
    if (take && merged[f as MergeField] !== null) set[f] = merged[f as MergeField];
  }
  set.tags = [...new Set([...(keep.tags ?? []), ...(merged.tags ?? [])])];
  set.custom = json({ ...(merged.custom as object ?? {}), ...(keep.custom as object ?? {}) });
  const after = await tx.updateTable('contacts').set(set).where('id', '=', keepId).returningAll().executeTakeFirstOrThrow();
  await tx.updateTable('contacts').set({ merged_into: keepId, deleted_at: new Date(), updated_at: new Date() }).where('id', '=', mergeId).execute();
  // Hồ sơ cũ đã gộp có thể đang trỏ vào hồ sơ vừa bị gộp: trỏ thẳng sang hồ sơ giữ lại
  await tx.updateTable('contacts').set({ merged_into: keepId }).where('merged_into', '=', mergeId).execute();

  const [a, b] = keepId < mergeId ? [keepId, mergeId] : [mergeId, keepId];
  const by = actor.type === 'user' ? actor.id : null;
  await tx.updateTable('duplicate_candidates').set({ status: 'merged', resolved_by: by, resolved_at: new Date() })
    .where('contact_a', '=', a).where('contact_b', '=', b).execute();
  // Cặp khác có hồ sơ vừa bị gộp: bỏ, lần quét sau sẽ so lại với hồ sơ giữ lại
  await tx.deleteFrom('duplicate_candidates').where('status', '=', 'pending')
    .where((eb) => eb.or([eb('contact_a', '=', mergeId), eb('contact_b', '=', mergeId)])).execute();

  const undoUntil = new Date(Date.now() + MERGE_UNDO_DAYS * 86_400_000);
  const merge = await tx.insertInto('contact_merges').values({
    tenant_id: tenantId, id: newId(), kept_id: keepId, merged_id: mergeId, merged_by: by, undo_until: undoUntil,
    snapshot: json({ kept: auditable(keep), merged: auditable(merged), moved, consentsAdded }),
  }).returning(['id', 'kept_id', 'merged_id', 'merged_at', 'undo_until']).executeTakeFirstOrThrow();

  await addTimeline(tx, tenantId, keepId, 'contact.merged', `Gộp hồ sơ ${merged.full_name} vào hồ sơ này`, actor, merge.id);
  await audit(tx, tenantId, actor, 'contact.merge', 'contacts', keepId, { kept: auditable(keep), merged: auditable(merged) }, auditable(after));
  await enqueue(tx, Topics.ContactMerged, createEvent({ type: Topics.ContactMerged, tenantId, actor, data: { keptId: keepId, mergedId: mergeId, mergeId: merge.id } }));
  return { merge, contact: after };
}

/** Các lần gộp vào một hồ sơ (để hiện nút hoàn tác). */
export async function listMerges(tx: Tx, keptId: string) {
  return tx.selectFrom('contact_merges').leftJoin('users as u', 'u.id', 'contact_merges.merged_by')
    .select(['contact_merges.id', 'kept_id', 'merged_id', 'merged_at', 'undo_until', 'undone_at', 'u.full_name as merged_by_name',
      sql<string>`contact_merges.snapshot -> 'merged' ->> 'full_name'`.as('merged_name')])
    .where('kept_id', '=', keptId).orderBy('merged_at', 'desc').limit(20).execute();
}

type Snapshot = { kept: Record<string, unknown>; merged: Record<string, unknown>; moved: Partial<Record<ChildTable | 'attachments', string[]>>; consentsAdded: string[] };

/**
 * Hoàn tác một lần gộp trong 7 ngày: trả các bản ghi đã chuyển về hồ sơ cũ, khôi phục hai hồ sơ như trước khi gộp.
 * Sửa đổi trên hồ sơ giữ lại sau lần gộp (tên, SĐT...) bị đưa về giá trị trước gộp; bản ghi mới tạo sau gộp ở lại hồ sơ giữ lại.
 */
export async function undoMerge(tx: Tx, tenantId: string, mergeRecordId: string, actor: Actor, access?: DataAccess) {
  const m = await tx.selectFrom('contact_merges').selectAll().where('id', '=', mergeRecordId).executeTakeFirst();
  if (!m) throw notFound('lần gộp');
  if (m.undone_at) throw invalid('Lần gộp này đã được hoàn tác');
  if (new Date(m.undo_until).getTime() < Date.now()) throw invalid(`Quá ${MERGE_UNDO_DAYS} ngày, không hoàn tác được nữa`);
  if (!(await contactInScope(tx, m.kept_id, access))) throw notFound('hồ sơ khách');
  const merged = await tx.selectFrom('contacts').select(['merged_into', 'anonymized_at']).where('id', '=', m.merged_id).executeTakeFirst();
  const kept = await tx.selectFrom('contacts').select(['deleted_at', 'anonymized_at']).where('id', '=', m.kept_id).executeTakeFirst();
  if (!merged || merged.merged_into !== m.kept_id || !kept || kept.deleted_at || kept.anonymized_at) {
    throw new DomainError('conflict', 'Hồ sơ đã thay đổi sau lần gộp (bị gộp tiếp hoặc xóa), không hoàn tác được');
  }
  const snap = m.snapshot as Snapshot;
  for (const [t, ids] of Object.entries(snap.moved ?? {}) as [ChildTable | 'attachments', string[]][]) {
    if (!ids?.length) continue;
    if (t === 'attachments') await tx.updateTable('attachments').set({ entity_id: m.merged_id }).where('id', 'in', ids).where('entity_id', '=', m.kept_id).execute();
    else await (tx.updateTable(t) as any).set({ contact_id: m.merged_id }).where('id', 'in', ids).where('contact_id', '=', m.kept_id).execute();
  }
  if (snap.consentsAdded?.length) await tx.deleteFrom('consents').where('id', 'in', snap.consentsAdded).execute();

  const restore = (row: Record<string, unknown>) => ({
    full_name: row.full_name as string, phone: (row.phone as string) ?? null, email: (row.email as string) ?? null, address: (row.address as string) ?? null,
    birthday: (row.birthday as string) ?? null, gender: (row.gender as string) ?? null, source: (row.source as string) ?? null,
    company_id: (row.company_id as string) ?? null, owner_id: (row.owner_id as string) ?? null, branch_id: (row.branch_id as string) ?? null,
    tags: (row.tags as string[]) ?? [], custom: json(row.custom ?? {}), updated_at: new Date(),
  });
  await tx.updateTable('contacts').set(restore(snap.kept)).where('id', '=', m.kept_id).execute();
  await tx.updateTable('contacts').set({ ...restore(snap.merged), merged_into: null, deleted_at: null }).where('id', '=', m.merged_id).execute();
  const [a, b] = m.kept_id < m.merged_id ? [m.kept_id, m.merged_id] : [m.merged_id, m.kept_id];
  await tx.updateTable('duplicate_candidates').set({ status: 'pending', resolved_by: null, resolved_at: null })
    .where('contact_a', '=', a).where('contact_b', '=', b).execute();
  await tx.updateTable('contact_merges').set({ undone_at: new Date() }).where('id', '=', m.id).execute();

  await addTimeline(tx, tenantId, m.kept_id, 'contact.merge_undone', `Hoàn tác gộp hồ sơ ${snap.merged.full_name as string}`, actor, m.id);
  await audit(tx, tenantId, actor, 'contact.merge_undo', 'contacts', m.kept_id, null, { mergeId: m.id, restored: m.merged_id });
  await enqueue(tx, Topics.ContactChanged, createEvent({ type: Topics.ContactChanged, tenantId, actor, data: { contactId: m.merged_id, change: 'restored' } }));
  return { keptId: m.kept_id, restoredId: m.merged_id };
}
