import { json } from './json';
import { contactScope, phoneOwnedElsewhere, type DataAccess } from './scope';
import { paginate, type ListQuery, type Page } from './list';
import { createEvent, Topics, type Actor } from '@crm/contracts';
import { newId, sql, type Tx } from '@crm/db';
import { enqueue } from '@crm/kafka';
import { z } from 'zod';
import { invalid, notFound } from './errors';
import { audit, auditable } from './audit';
import { redactCustom, resolveCustom, sensitiveKeys } from './custom-fields';
import { normalizeVnPhone, removeVietnameseTones } from './phone';
import { getSegment, SegmentFilter, segmentWhere } from './segments';

/** Nguồn khách: kênh tạo hồ sơ hoặc nhân viên nhập tay. */
export const CONTACT_SOURCES = ['manual', 'import', 'zalo', 'messenger', 'webchat', 'instagram', 'whatsapp', 'telegram', 'phone', 'email', 'web_form', 'api', 'referral', 'store', 'shopee', 'tiktok_shop'] as const;
const Gender = z.enum(['male', 'female', 'other']);
const Birthday = z.string().date('Ngày sinh dạng YYYY-MM-DD').refine((d) => d >= '1900-01-01' && d <= new Date().toISOString().slice(0, 10), 'Ngày sinh không hợp lệ');

export const CreateContactInput = z.object({
  fullName: z.string().min(1).max(200),
  phone: z.string().optional(),
  email: z.string().email().optional(),
  tags: z.array(z.string()).optional(),
  custom: z.record(z.string(), z.unknown()).optional(),
  address: z.string().trim().max(300).optional(),
  birthday: Birthday.optional(),
  gender: Gender.optional(),
  source: z.enum(CONTACT_SOURCES).optional(),
  companyId: z.string().uuid().optional(),
});
export type CreateContactInput = z.infer<typeof CreateContactInput>;

/** Thông báo khi SĐT đã thuộc khách người khác phụ trách (không lộ hồ sơ). */
export const phoneTakenMessage = (ownerName: string | null) =>
  `Khách có SĐT này đã có trong cửa hàng${ownerName ? `, đang do ${ownerName} phụ trách` : ', chưa ai phụ trách'}. Nhờ ${ownerName ?? 'quản lý'} hoặc quản lý chuyển khách cho bạn thay vì tạo hồ sơ mới.`;

export async function createContact(tx: Tx, tenantId: string, input: CreateContactInput, actor: Actor, opts: { branchId?: string | null; skipRequired?: boolean; access?: DataAccess } = {}) {
  const id = newId();
  const phone = normalizeVnPhone(input.phone);
  // Người chỉ thấy khách của mình: không tạo trùng khách của người khác
  if (phone && opts.access) {
    const taken = await phoneOwnedElsewhere(tx, phone, opts.access);
    if (taken) throw invalid(phoneTakenMessage(taken.ownerName));
  }
  const custom = await resolveCustom(tx, 'contact', input.custom, {}, { checkRequired: actor.type === 'user' && !opts.skipRequired });
  if (input.companyId) await assertCompany(tx, input.companyId);
  const row = await tx.insertInto('contacts').values({
    tenant_id: tenantId, id, full_name: input.fullName, phone, email: input.email?.toLowerCase() ?? null,
    company_id: input.companyId ?? null, owner_id: actor.type === 'user' ? actor.id : null, branch_id: opts.branchId ?? null, summary: null,
    tags: input.tags ?? [], custom: json(custom),
    address: input.address || null, birthday: input.birthday ?? null, gender: input.gender ?? null,
    source: input.source ?? (actor.type === 'user' ? 'manual' : null),
  }).returningAll().executeTakeFirstOrThrow();
  if (phone) await addIdentity(tx, tenantId, id, 'phone', phone);
  if (input.email) await addIdentity(tx, tenantId, id, 'email', input.email.toLowerCase());
  await addTimeline(tx, tenantId, id, 'contact.created', `Tạo hồ sơ khách ${input.fullName}`, actor);
  if (actor.type === 'user') await audit(tx, tenantId, actor, 'contact.create', 'contacts', id, null, auditable(row));
  await enqueue(tx, Topics.ContactChanged, createEvent({ type: Topics.ContactChanged, tenantId, actor, data: { contactId: id, change: 'created' } }));
  return row;
}

async function assertCompany(tx: Tx, companyId: string) {
  const c = await tx.selectFrom('companies').select('id').where('id', '=', companyId).where('deleted_at', 'is', null).executeTakeFirst();
  if (!c) throw invalid('Công ty không tồn tại');
}

export async function addIdentity(tx: Tx, tenantId: string, contactId: string, kind: string, value: string) {
  await tx.insertInto('contact_identities').values({ tenant_id: tenantId, id: newId(), contact_id: contactId, kind, value })
    .onConflict((oc) => oc.columns(['tenant_id', 'kind', 'value']).doNothing()).execute();
}

const KIND_LABEL: Record<string, string> = { zalo: 'Zalo', zalo_oa: 'Zalo', messenger: 'Messenger', facebook: 'Facebook', instagram: 'Instagram', whatsapp: 'WhatsApp', telegram: 'Telegram', tiktok: 'TikTok', email: 'email', web: 'web', webchat: 'web' };
/** SĐT dạng dễ đọc: 0912 345 678 */
export const prettyPhone = (p: string) => (/^0\d{9}$/.test(p) ? `${p.slice(0, 4)} ${p.slice(4, 7)} ${p.slice(7)}` : p);
/** Tên tạm cho khách chưa rõ tên (K8): "Khách 0912 345 678" với SĐT, "Khách Zalo …1234" với kênh nhắn tin */
export function autoContactName(kind: string, value: string) {
  if (kind === 'phone') return `Khách ${prettyPhone(value)}`;
  if (kind === 'email') return `Khách ${value}`;
  return `Khách ${KIND_LABEL[kind] ?? kind} …${value.slice(-4)}`;
}

/** Tìm khách theo định danh kênh (Zalo ID, PSID, SĐT...), chưa có thì tạo mới. */
export async function findOrCreateByIdentity(tx: Tx, tenantId: string, kind: string, value: string, displayName: string | undefined, actor: Actor) {
  const found = await tx.selectFrom('contact_identities').select('contact_id')
    .where('kind', '=', kind).where('value', '=', value).executeTakeFirst();
  if (found) return { contactId: found.contact_id, created: false };
  const source = (CONTACT_SOURCES as readonly string[]).includes(kind) ? kind as (typeof CONTACT_SOURCES)[number] : undefined;
  const name = displayName?.trim() || autoContactName(kind, value);
  const c = await createContact(tx, tenantId, { fullName: name, source, ...(kind === 'phone' && { phone: value }) }, actor);
  await addIdentity(tx, tenantId, c.id, kind, value);
  return { contactId: c.id, created: true };
}

/** Đơn được tính là đã mua (loại nháp và đã hủy). */
export const COUNTED_ORDER = ['confirmed', 'shipping', 'completed'];
/** Tổng chi tiêu (luật L13): đơn đã giao trở đi, hoặc đã xác nhận và thu đủ tiền. */
export const SPENT_ORDER_COND = "(status in ('shipping','completed') or (status = 'confirmed' and payment_status in ('paid','overpaid')))";

/** Số liệu đầu trang hồ sơ: số đơn, tổng chi tiêu, đơn gần nhất. Luôn tính từ bảng orders, không nhập tay. */
export async function contactStats(tx: Tx, id: string) {
  const r = await tx.selectFrom('orders').where('contact_id', '=', id).select([
    sql<string>`count(*) filter (where status in ('confirmed','shipping','completed'))`.as('order_count'),
    sql<string>`coalesce(sum(total_vnd) filter (where ${sql.raw(SPENT_ORDER_COND)}), 0)`.as('total_spent'),
    sql<Date | null>`max(created_at) filter (where status in ('confirmed','shipping','completed'))`.as('last_order_at'),
  ]).executeTakeFirst();
  return { orderCount: Number(r?.order_count ?? 0), totalSpentVnd: Number(r?.total_spent ?? 0), lastOrderAt: r?.last_order_at ?? null };
}

/** Trạng thái đồng ý hiện tại theo từng kênh và mục đích: dòng mới nhất của mỗi cặp. */
export async function consentStatus(tx: Tx, contactId: string) {
  const rows = await sql<{ channel: string; purpose: string; granted: boolean; source: string; recorded_at: Date }>`
    select distinct on (channel, purpose) channel, purpose, granted, source, recorded_at
    from consents where contact_id = ${contactId} order by channel, purpose, recorded_at desc`.execute(tx);
  return rows.rows;
}

/**
 * Hồ sơ 360. Hồ sơ đã gộp trả về { mergedInto } để giao diện chuyển sang hồ sơ giữ lại (link cũ vẫn dùng được).
 */
export async function getContact(tx: Tx, id: string, access?: DataAccess) {
  const c = await tx.selectFrom('contacts').selectAll().where('id', '=', id).where(contactScope(access)).executeTakeFirst();
  if (c?.merged_into) return { id, mergedInto: c.merged_into };
  if (!c || c.deleted_at) throw notFound('khách hàng');
  const timeline = await tx.selectFrom('timeline_events').selectAll().where('contact_id', '=', id).orderBy('occurred_at', 'desc').limit(50).execute();
  const identities = await tx.selectFrom('contact_identities').select(['kind', 'value']).where('contact_id', '=', id).execute();
  const company = c.company_id ? await tx.selectFrom('companies').select(['id', 'name', 'tax_code']).where('id', '=', c.company_id).executeTakeFirst() ?? null : null;
  const owner = c.owner_id ? await tx.selectFrom('users').select(['id', 'full_name']).where('id', '=', c.owner_id).executeTakeFirst() ?? null : null;
  // Trường nhạy cảm: ẩn khi không có quyền; có quyền thì trả danh sách trường đang hiện để ghi nhật ký truy cập
  const keys = await sensitiveKeys(tx);
  const shown = access?.sensitive ? keys.filter((k) => (c.custom as Record<string, unknown> | null)?.[k] !== undefined) : [];
  const safe = access?.sensitive ? c : redactCustom(c, keys);
  return { ...safe, identities, timeline, company, owner, stats: await contactStats(tx, id), consents: await consentStatus(tx, id), sensitive_shown: shown };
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
  const rows = await qb.orderBy('id', 'desc').limit(Math.min(q.limit ?? 50, 200)).execute();
  if (access?.sensitive) return rows;
  const keys = await sensitiveKeys(tx);
  return rows.map((r) => redactCustom(r, keys));
}

export const ContactFilter = SegmentFilter.extend({
  tag: z.string().max(60).optional(),
  segmentId: z.string().uuid().optional(),
});

/** Danh sách khách chuẩn K2: phân trang, sắp xếp, lọc phía server. */
export async function listContacts(tx: Tx, query: ListQuery, filter: z.infer<typeof ContactFilter>, access?: DataAccess, userId?: string): Promise<Page<Record<string, unknown>>> {
  let qb = tx.selectFrom('contacts').leftJoin('users as owner', 'owner.id', 'contacts.owner_id').leftJoin('companies as company', 'company.id', 'contacts.company_id')
    .select(['contacts.id', 'contacts.full_name', 'contacts.phone', 'contacts.email', 'contacts.tags', 'contacts.owner_id', 'contacts.branch_id', 'contacts.created_at', 'contacts.updated_at', 'contacts.custom',
      'contacts.source', 'contacts.company_id', 'contacts.birthday', 'contacts.gender', 'contacts.address', 'owner.full_name as owner_name', 'company.name as company_name'])
    .where('contacts.deleted_at', 'is', null).where(contactScope(access));
  if (query.q) qb = qb.where(contactSearch(query.q));
  if (filter.tag) qb = qb.where(sql<boolean>`${filter.tag} = any(contacts.tags)`);
  // Phân khúc lưu sẵn: áp bộ lọc của phân khúc, cộng thêm các điều kiện đang chọn trên màn hình
  if (filter.segmentId) {
    const seg = await getSegment(tx, filter.segmentId, userId);
    qb = qb.where(segmentWhere(seg.filter as SegmentFilter));
  }
  // q đã áp ở trên (ô tìm kiếm của danh sách)
  qb = qb.where(segmentWhere({ ...filter, q: undefined }));
  const page: Page<Record<string, unknown>> = await paginate(qb, query, { full_name: 'contacts.full_name', created_at: 'contacts.created_at', updated_at: 'contacts.updated_at' }, { defaultSort: 'created_at:desc', tiebreak: 'contacts.id' });
  // Đánh dấu khách mẫu (S01) để danh sách hiện nhãn "Mẫu"
  const ids = page.items.map((r) => r.id as string);
  const sample = new Set(ids.length ? (await tx.selectFrom('sample_records').select('record_id').where('table_name', '=', 'contacts').where('record_id', 'in', ids).execute()).map((r) => r.record_id) : []);
  const keys = access?.sensitive ? [] : await sensitiveKeys(tx);
  return { ...page, items: page.items.map((r) => ({ ...redactCustom(r, keys), is_sample: sample.has(r.id as string) })) };
}

export const UpdateContactInput = z.object({
  fullName: z.string().trim().min(1).max(200).optional(),
  phone: z.string().nullish(),
  email: z.string().email().nullish(),
  tags: z.array(z.string().trim().min(1).max(60)).max(30).optional(),
  ownerId: z.string().uuid().nullish(),
  custom: z.record(z.string(), z.unknown()).optional(),
  address: z.string().trim().max(300).nullish(),
  birthday: Birthday.nullish(),
  gender: Gender.nullish(),
  source: z.enum(CONTACT_SOURCES).nullish(),
  companyId: z.string().uuid().nullish(),
});

/** Sửa hồ sơ khách: chuẩn hóa SĐT, thêm định danh mới, ghi dòng thời gian và sự kiện. */
export async function updateContact(tx: Tx, tenantId: string, id: string, input: z.infer<typeof UpdateContactInput>, actor: Actor, access?: DataAccess) {
  const before = await tx.selectFrom('contacts').selectAll().where('id', '=', id).where('deleted_at', 'is', null).where(contactScope(access)).executeTakeFirst();
  if (!before) throw notFound('khách hàng');
  if (before.anonymized_at) throw invalid('Hồ sơ đã ẩn danh, không sửa được');
  const set: Record<string, unknown> = { updated_at: new Date() };
  if (input.fullName !== undefined) set.full_name = input.fullName;
  if (input.phone !== undefined) set.phone = normalizeVnPhone(input.phone);
  if (input.email !== undefined) set.email = input.email?.toLowerCase() ?? null;
  if (input.tags !== undefined) set.tags = [...new Set(input.tags)];
  if (input.ownerId !== undefined) {
    if (input.ownerId && !(await tx.selectFrom('users').select('id').where('id', '=', input.ownerId).executeTakeFirst())) throw invalid('Người phụ trách không tồn tại');
    set.owner_id = input.ownerId ?? null;
  }
  if (input.custom !== undefined) {
    // Không có quyền xem trường nhạy cảm thì cũng không sửa được: bỏ các khóa đó khỏi đầu vào, giữ giá trị cũ
    const incoming = { ...input.custom };
    if (!access?.sensitive) for (const k of await sensitiveKeys(tx)) delete incoming[k];
    set.custom = json(await resolveCustom(tx, 'contact', incoming, (before.custom ?? {}) as Record<string, unknown>));
  }
  if (input.address !== undefined) set.address = input.address || null;
  if (input.birthday !== undefined) set.birthday = input.birthday ?? null;
  if (input.gender !== undefined) set.gender = input.gender ?? null;
  if (input.source !== undefined) set.source = input.source ?? null;
  if (input.companyId !== undefined) {
    if (input.companyId) await assertCompany(tx, input.companyId);
    set.company_id = input.companyId ?? null;
  }
  const after = await tx.updateTable('contacts').set(set).where('id', '=', id).returningAll().executeTakeFirstOrThrow();
  if (after.phone && after.phone !== before.phone) await addIdentity(tx, tenantId, id, 'phone', after.phone);
  if (after.email && after.email !== before.email) await addIdentity(tx, tenantId, id, 'email', after.email);
  await addTimeline(tx, tenantId, id, 'contact.updated', 'Cập nhật hồ sơ khách', actor);
  await audit(tx, tenantId, actor, 'contact.update', 'contacts', id, auditable(before), auditable(after));
  // Nhãn mới gắn thêm: trigger "Khách được gắn nhãn" của workflow (M18)
  const addedTags = (after.tags ?? []).filter((t) => !(before.tags ?? []).includes(t));
  await enqueue(tx, Topics.ContactChanged, createEvent({ type: Topics.ContactChanged, tenantId, actor, data: { contactId: id, change: 'updated', ...(addedTags.length ? { addedTags } : {}) } }));
  // Người sửa không có quyền xem trường nhạy cảm: phản hồi không kèm giá trị đó (dữ liệu trong DB giữ nguyên)
  return access && !access.sensitive ? redactCustom(after, await sensitiveKeys(tx)) : after;
}

export async function addTimeline(tx: Tx, tenantId: string, contactId: string, kind: string, summary: string, actor: Actor, refId?: string) {
  await tx.insertInto('timeline_events').values({
    tenant_id: tenantId, id: newId(), contact_id: contactId, kind, summary, ref_id: refId ?? null, actor_type: actor.type, actor_id: actor.id,
  }).execute();
}
