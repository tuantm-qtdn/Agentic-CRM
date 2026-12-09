import { createEvent, Topics, type Actor } from '@crm/contracts';
import { newId, sql, type Tx } from '@crm/db';
import { enqueue } from '@crm/kafka';
import { z } from 'zod';
import { audit } from './audit';
import { addTimeline } from './contacts';
import { DomainError, invalid, notFound } from './errors';
import { json } from './json';
import { getCommerceSettings } from './products';
import { DEFAULT_RE_TXN_SETTINGS, normalizeMilestones, ReTxnSettings } from './re-txn-config';
import { contactScope, type DataAccess } from './scope';
import { notifyUsers } from './workflow-engine';

/**
 * Ráp căn (BĐS 4, B3): khi hai sale cùng muốn một căn, người sau vào hàng chờ. Căn được trả (hết hạn giữ chỗ, trả căn,
 * huỷ giao dịch, đổi sang căn khác) thì người đầu hàng được báo và có X giờ (mặc định 2) để xác nhận giữ chỗ.
 * Trong thời gian đó chỉ khách của người được mời giữ chỗ được căn. Quá hạn thì chuyển người kế tiếp.
 * Quản lý xem, sắp lại thứ tự và bỏ người khỏi hàng chờ.
 */

const SWEEPER: Actor = { type: 'system', id: 'unit-queue-sweeper' };
const vnTime = (d: Date) => new Date(d.getTime() + 7 * 3_600_000).toISOString().replace(/^(\d{4})-(\d\d)-(\d\d)T(\d\d:\d\d).*$/, '$4 $3/$2');

/** Cấu hình giao dịch của dự án: cấu hình riêng (txn_config) đè lên mặc định của cửa hàng. */
export async function projectTxnConfig(tx: Tx, projectId: string | null | undefined): Promise<ReTxnSettings> {
  const base = (await getCommerceSettings(tx)).reTxn ?? DEFAULT_RE_TXN_SETTINGS;
  if (!projectId) return base;
  const p = await tx.selectFrom('re_projects').select('txn_config').where('id', '=', projectId).executeTakeFirst();
  if (!p?.txn_config) return base;
  const r = ReTxnSettings.safeParse({ ...base, ...(p.txn_config as object) });
  if (!r.success) return base;
  try { normalizeMilestones(r.data.milestones); } catch { return base; }
  return r.data;
}

async function unitInfo(tx: Tx, productId: string) {
  return tx.selectFrom('products').select(['id', 'name', 'project_id']).where('id', '=', productId).executeTakeFirst();
}

/** Căn đang bận: có giữ chỗ còn hiệu lực hoặc giao dịch đang chạy. */
async function unitBusy(tx: Tx, productId: string) {
  const hold = await tx.selectFrom('unit_holds').select(['id', 'contact_id', 'expires_at']).where('product_id', '=', productId).where('status', '=', 'active').executeTakeFirst();
  const txn = await tx.selectFrom('re_transactions').select(['id', 'code', 'contact_id']).where('product_id', '=', productId).where('status', '=', 'active').executeTakeFirst();
  return { hold, txn };
}

const queueEvent = (tx: Tx, tenantId: string, actor: Actor, data: Record<string, unknown>) =>
  enqueue(tx, Topics.UnitHoldChanged, createEvent({ type: Topics.UnitHoldChanged, tenantId, actor, data: { ...data, queue: true } }));

/**
 * Căn vừa được trả: mời người đầu hàng chờ (nếu có và căn thật sự trống, chưa có lời mời còn hạn).
 * Trả về lời mời vừa tạo (hoặc null).
 */
export async function offerNextInQueue(tx: Tx, tenantId: string, productId: string, now = new Date()) {
  const busy = await unitBusy(tx, productId);
  if (busy.hold || busy.txn) return null;
  const offered = await tx.selectFrom('re_unit_queue').select('id').where('product_id', '=', productId).where('status', '=', 'offered').where('offer_expires_at', '>', now).executeTakeFirst();
  if (offered) return null;
  const next = await tx.selectFrom('re_unit_queue').selectAll().where('product_id', '=', productId).where('status', '=', 'waiting')
    .orderBy('position').orderBy('created_at').limit(1).forUpdate().executeTakeFirst();
  if (!next) return null;
  const p = await unitInfo(tx, productId);
  const hours = (await projectTxnConfig(tx, p?.project_id)).queueConfirmHours;
  const expires = new Date(now.getTime() + hours * 3_600_000);
  const row = await tx.updateTable('re_unit_queue').set({ status: 'offered', offered_at: now, offer_expires_at: expires }).where('id', '=', next.id).returningAll().executeTakeFirstOrThrow();
  const contact = await tx.selectFrom('contacts').select('full_name').where('id', '=', next.contact_id).executeTakeFirst();
  const name = p?.name ?? 'căn';
  if (next.requested_by) {
    await notifyUsers(tx, tenantId, [next.requested_by], {
      title: `Tới lượt ráp căn ${name}`,
      body: `Căn đã trống. Xác nhận giữ chỗ cho ${contact?.full_name ?? 'khách'} trước ${vnTime(expires)}, quá hạn sẽ chuyển người kế tiếp.`,
      link: '/projects/transactions?tab=queue',
    });
  }
  await addTimeline(tx, tenantId, next.contact_id, 'unit.queue_offered', `Tới lượt ráp căn ${name}: xác nhận trước ${vnTime(expires)}`, SWEEPER, next.id);
  await queueEvent(tx, tenantId, SWEEPER, { queueId: next.id, productId, contactId: next.contact_id, change: 'offered', expiresAt: expires.toISOString() });
  return row;
}

/** Lời mời quá hạn xác nhận: chuyển "hết lượt", báo người được mời, mời người kế tiếp. Gọi từ bộ quét và trước khi giữ chỗ. */
export async function expireQueueOffers(tx: Tx, tenantId: string, now = new Date()) {
  const stale = await tx.updateTable('re_unit_queue').set({ status: 'expired', ended_at: now, end_reason: 'Quá hạn xác nhận khi tới lượt' })
    .where('tenant_id', '=', tenantId).where('status', '=', 'offered').where('offer_expires_at', '<=', now).returningAll().execute();
  for (const q of stale) {
    const p = await unitInfo(tx, q.product_id);
    if (q.requested_by) await notifyUsers(tx, tenantId, [q.requested_by], { title: `Hết lượt ráp căn ${p?.name ?? ''}`, body: 'Quá hạn xác nhận, căn chuyển cho người kế tiếp trong hàng chờ', link: '/projects/transactions?tab=queue' });
    await addTimeline(tx, tenantId, q.contact_id, 'unit.queue_expired', `Hết lượt ráp căn ${p?.name ?? ''} vì quá hạn xác nhận`, SWEEPER, q.id);
    await offerNextInQueue(tx, tenantId, q.product_id, now);
  }
  return stale;
}

/**
 * Gọi khi giữ chỗ một căn còn trống: nếu căn đang dành cho người được mời trong hàng chờ thì chỉ khách đó giữ được
 * (và lời mời chuyển thành "đã nhận"). Căn có hàng chờ mà chưa mời ai thì mời người đầu hàng trước.
 */
export async function claimQueueTurn(tx: Tx, tenantId: string, productId: string, contactId: string) {
  await expireQueueOffers(tx, tenantId);
  for (let i = 0; i < 2; i++) {
    const offer = await tx.selectFrom('re_unit_queue as q').leftJoin('users as u', 'u.id', 'q.requested_by').select(['q.id', 'q.contact_id', 'q.offer_expires_at', 'u.full_name as by_name'])
      .where('q.product_id', '=', productId).where('q.status', '=', 'offered').forUpdate('q' as any).executeTakeFirst();
    if (offer) {
      if (offer.contact_id !== contactId) {
        throw new DomainError('conflict', `Căn đang tới lượt ráp căn của ${offer.by_name ?? 'người khác'} trong hàng chờ, giữ được đến ${offer.offer_expires_at ? vnTime(offer.offer_expires_at) : ''}. Vào hàng chờ để được báo khi tới lượt.`);
      }
      await tx.updateTable('re_unit_queue').set({ status: 'claimed', ended_at: new Date(), end_reason: 'Đã xác nhận giữ chỗ' }).where('id', '=', offer.id).execute();
      return { claimed: offer.id };
    }
    const waiting = await tx.selectFrom('re_unit_queue').select('id').where('product_id', '=', productId).where('status', '=', 'waiting').executeTakeFirst();
    if (!waiting) return { claimed: null };
    // Có người chờ mà chưa ai được mời (căn vừa trống): mời người đầu hàng rồi xét lại
    await offerNextInQueue(tx, tenantId, productId);
  }
  return { claimed: null };
}

// ---------- Thao tác hàng chờ ----------

export const JoinQueueInput = z.object({
  productId: z.string().uuid(),
  contactId: z.string({ error: 'Chọn khách' }).uuid('Chọn khách'),
  note: z.string().trim().max(500).optional(),
});

/** Vào hàng chờ ráp căn: chỉ khi căn đang có người giữ hoặc có giao dịch (căn trống thì giữ chỗ luôn). */
export async function joinUnitQueue(tx: Tx, tenantId: string, raw: unknown, actor: Actor, opts: { access?: DataAccess } = {}) {
  const input = JoinQueueInput.parse(raw);
  await expireQueueOffers(tx, tenantId);
  const contact = await tx.selectFrom('contacts').select(['id', 'full_name']).where('id', '=', input.contactId).where('deleted_at', 'is', null).where(contactScope(opts.access)).executeTakeFirst();
  if (!contact) throw notFound('khách hàng');
  const p = await tx.selectFrom('products').select(['id', 'name', 'track_stock']).where('id', '=', input.productId).forUpdate().executeTakeFirst();
  if (!p) throw notFound('căn');
  if (!p.track_stock) throw invalid(`${p.name} không theo dõi tồn nên không có hàng chờ`);
  const busy = await unitBusy(tx, p.id);
  const offered = await tx.selectFrom('re_unit_queue').select('id').where('product_id', '=', p.id).where('status', '=', 'offered').executeTakeFirst();
  if (!busy.hold && !busy.txn && !offered) throw invalid(`${p.name} đang trống, giữ chỗ luôn không cần vào hàng chờ`);
  if (busy.hold?.contact_id === contact.id || busy.txn?.contact_id === contact.id) throw invalid(`${p.name} đang được giữ hoặc giao dịch cho chính khách này`);
  if (busy.txn) {
    const st = await tx.selectFrom('re_transactions').select('stock_state').where('id', '=', busy.txn.id).executeTakeFirst();
    if (st?.stock_state === 'shipped') throw invalid(`${p.name} đã bàn giao, không vào hàng chờ được`);
  }
  const dup = await tx.selectFrom('re_unit_queue').select('id').where('product_id', '=', p.id).where('contact_id', '=', contact.id).where('status', 'in', ['waiting', 'offered']).executeTakeFirst();
  if (dup) throw invalid(`${contact.full_name} đã ở trong hàng chờ của ${p.name}`);
  const max = await tx.selectFrom('re_unit_queue').select(sql<number>`coalesce(max(position), -1)::int`.as('m')).where('product_id', '=', p.id).where('status', 'in', ['waiting', 'offered']).executeTakeFirst();
  const row = await tx.insertInto('re_unit_queue').values({
    tenant_id: tenantId, id: newId(), product_id: p.id, contact_id: contact.id, requested_by: actor.type === 'user' ? actor.id : null, position: Number(max?.m ?? -1) + 1, note: input.note ?? null,
  }).returningAll().executeTakeFirstOrThrow();
  const ahead = await tx.selectFrom('re_unit_queue').select((eb) => eb.fn.countAll<string>().as('n')).where('product_id', '=', p.id).where('status', 'in', ['waiting', 'offered']).where('id', '!=', row.id).executeTakeFirst();
  await addTimeline(tx, tenantId, contact.id, 'unit.queue_joined', `Vào hàng chờ ráp căn ${p.name} (thứ ${Number(ahead?.n ?? 0) + 1})`, actor, row.id);
  await audit(tx, tenantId, actor, 'unit.queue_join', 're_unit_queue', row.id, null, { productId: p.id, contactId: contact.id });
  await queueEvent(tx, tenantId, actor, { queueId: row.id, productId: p.id, contactId: contact.id, change: 'joined' });
  return { ...row, rank: Number(ahead?.n ?? 0) + 1, product_name: p.name, contact_name: contact.full_name };
}

export const QueueFilter = z.object({
  productId: z.string().uuid().optional(),
  projectId: z.string().uuid().optional(),
  mine: z.enum(['true', 'false']).optional(),
  status: z.enum(['open', 'ended', 'all']).default('open'),
});

/** Hàng chờ: tên khách chỉ hiện với người xếp hàng và người duyệt (seeAll). */
export async function listUnitQueue(tx: Tx, raw: unknown, access?: DataAccess, opts: { seeAll?: boolean } = {}) {
  const f = QueueFilter.parse(raw ?? {});
  let q = tx.selectFrom('re_unit_queue as q').innerJoin('products as p', 'p.id', 'q.product_id').leftJoin('contacts as c', 'c.id', 'q.contact_id').leftJoin('users as u', 'u.id', 'q.requested_by')
    .leftJoin('re_projects as pr', 'pr.id', 'p.project_id')
    .select(['q.id', 'q.product_id', 'p.name as product_name', 'p.sku', 'p.project_id', 'pr.name as project_name', 'q.contact_id', 'c.full_name as contact_name', 'q.requested_by', 'u.full_name as requested_by_name',
      'q.position', 'q.status', 'q.offered_at', 'q.offer_expires_at', 'q.note', 'q.end_reason', 'q.created_at', 'q.ended_at'])
    .orderBy('p.name').orderBy('q.position').orderBy('q.created_at').limit(500);
  if (f.status === 'open') q = q.where('q.status', 'in', ['waiting', 'offered']);
  else if (f.status === 'ended') q = q.where('q.status', 'not in', ['waiting', 'offered']);
  if (f.productId) q = q.where('q.product_id', '=', f.productId);
  if (f.projectId) q = q.where('p.project_id', '=', f.projectId);
  if (f.mine === 'true' && access) q = q.where('q.requested_by', '=', access.userId);
  const rows = await q.execute();
  const rank = new Map<string, number>();
  const counter = new Map<string, number>();
  for (const r of rows) {
    if (r.status !== 'waiting' && r.status !== 'offered') continue;
    const n = (counter.get(r.product_id) ?? 0) + 1;
    counter.set(r.product_id, n);
    rank.set(r.id, n);
  }
  return rows.map((r) => {
    const own = !access || r.requested_by === access.userId;
    return { ...r, rank: rank.get(r.id) ?? null, ...(opts.seeAll || own ? {} : { contact_id: null, contact_name: null, note: null }) };
  });
}

export const ReorderQueueInput = z.object({ ids: z.array(z.string().uuid()).min(1).max(200) });
/** Quản lý sắp lại thứ tự người đang chờ (người đang được mời giữ nguyên lượt). */
export async function reorderUnitQueue(tx: Tx, tenantId: string, productId: string, raw: unknown, actor: Actor) {
  const { ids } = ReorderQueueInput.parse(raw);
  const waiting = await tx.selectFrom('re_unit_queue').select(['id', 'position']).where('product_id', '=', productId).where('status', '=', 'waiting').forUpdate().execute();
  const have = new Set(waiting.map((w) => w.id));
  if (ids.length !== have.size || ids.some((id) => !have.has(id))) throw invalid('Danh sách sắp xếp phải gồm đúng những người đang chờ của căn này');
  const before = [...waiting].sort((a, b) => a.position - b.position).map((w) => w.id);
  for (const [i, id] of ids.entries()) await tx.updateTable('re_unit_queue').set({ position: i + 1 }).where('id', '=', id).execute();
  await audit(tx, tenantId, actor, 'unit.queue_reorder', 'product', productId, { order: before }, { order: ids });
  return listUnitQueue(tx, { productId }, undefined, { seeAll: true });
}

export const CancelQueueInput = z.object({ reason: z.string().trim().max(300).optional() });
/** Rời hàng chờ (người xếp hàng) hoặc bỏ khỏi hàng chờ (người duyệt). Đang được mời thì chuyển lượt cho người kế tiếp. */
export async function cancelQueueEntry(tx: Tx, tenantId: string, id: string, raw: unknown, actor: Actor, opts: { approver: boolean }) {
  const { reason } = CancelQueueInput.parse(raw ?? {});
  const q = await tx.selectFrom('re_unit_queue').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
  if (!q) throw notFound('lượt chờ');
  if (!['waiting', 'offered'].includes(q.status)) throw invalid('Lượt chờ này đã kết thúc');
  if (!opts.approver && (actor.type !== 'user' || q.requested_by !== actor.id)) throw new DomainError('forbidden', 'Chỉ người xếp hàng hoặc quản lý mới bỏ được lượt chờ này');
  const own = actor.type === 'user' && q.requested_by === actor.id;
  await tx.updateTable('re_unit_queue').set({ status: 'cancelled', ended_at: new Date(), end_reason: reason || (own ? 'Rời hàng chờ' : 'Quản lý bỏ khỏi hàng chờ') }).where('id', '=', id).execute();
  const p = await unitInfo(tx, q.product_id);
  if (!own && q.requested_by) await notifyUsers(tx, tenantId, [q.requested_by], { title: `Đã bị bỏ khỏi hàng chờ căn ${p?.name ?? ''}`, body: reason ?? undefined, link: '/projects/transactions?tab=queue' });
  await addTimeline(tx, tenantId, q.contact_id, 'unit.queue_left', `Rời hàng chờ ráp căn ${p?.name ?? ''}${reason ? `: ${reason}` : ''}`, actor, id);
  await audit(tx, tenantId, actor, 'unit.queue_cancel', 're_unit_queue', id, { status: q.status }, { status: 'cancelled', reason: reason ?? null });
  if (q.status === 'offered') await offerNextInQueue(tx, tenantId, q.product_id);
  return { ok: true as const };
}

/** Gửi kèm khi căn được trả: dùng chung cho giữ chỗ hết hạn, trả căn, huỷ giao dịch, đổi căn. */
export async function unitFreed(tx: Tx, tenantId: string, productIds: string[]) {
  for (const id of [...new Set(productIds)]) await offerNextInQueue(tx, tenantId, id);
}

/** Giữ chỗ của một giao dịch kết thúc ngoài ý (hết hạn): huỷ giao dịch đang ở pha giữ chỗ, báo sale và tạo việc hoàn booking nếu đã thu. */
export async function cancelTxnForLostHold(tx: Tx, tenantId: string, hold: { id: string; txn_id: string | null; product_id: string }, reason: string) {
  if (!hold.txn_id) return;
  const t = await tx.selectFrom('re_transactions').selectAll().where('id', '=', hold.txn_id).forUpdate().executeTakeFirst();
  if (!t || t.status !== 'active' || t.stock_state !== 'none') return;
  const paid = Number(t.paid_vnd);
  const outcome = paid > 0 ? 'refund' : 'release';
  await tx.updateTable('re_transactions').set({ status: 'cancelled', cancel_outcome: outcome, cancel_reason: reason, cancelled_at: new Date(), updated_at: new Date(), cancel_request: null }).where('id', '=', t.id).execute();
  await tx.updateTable('products').set({ unit_status: null }).where('id', '=', t.product_id).execute();
  await tx.insertInto('re_txn_events').values({ tenant_id: tenantId, id: newId(), txn_id: t.id, kind: 'cancel', from_value: t.milestone, to_value: 'cancelled', note: reason, data: json({ outcome, auto: true }), actor_type: 'system', actor_id: SWEEPER.id }).execute();
  await addTimeline(tx, tenantId, t.contact_id, 're_txn.cancelled', `Giao dịch ${t.code} tự huỷ: ${reason}`, SWEEPER, t.id);
  const name = (await unitInfo(tx, t.product_id))?.name ?? '';
  const fmt = (n: number) => `${n.toLocaleString('vi-VN')}đ`;
  if (t.owner_id) {
    await notifyUsers(tx, tenantId, [t.owner_id], { title: `Giao dịch ${t.code} (${name}) đã tự huỷ`, body: `${reason}${paid > 0 ? `. Khách đã đóng ${fmt(paid)}, cần hoàn theo chính sách booking.` : ''}`, link: `/projects/transactions?open=${t.id}` });
  }
  if (paid > 0) {
    await tx.insertInto('tasks').values({
      tenant_id: tenantId, id: newId(), title: `Hoàn ${fmt(paid)} booking giao dịch ${t.code} (${name}): ${reason}`.slice(0, 200), contact_id: t.contact_id, assignee_id: t.owner_id,
      due_at: new Date(Date.now() + 24 * 3_600_000), status: 'open', created_by_type: 'system', source: 'system', priority: 'high', kind: 'txn_refund', ref_type: 're_transaction', ref_id: t.id,
    }).onConflict((oc) => oc.columns(['tenant_id', 'kind', 'ref_id']).doNothing()).execute();
  }
  await enqueue(tx, Topics.ReTxnChanged, createEvent({ type: Topics.ReTxnChanged, tenantId, actor: SWEEPER, data: { txnId: t.id, code: t.code, productId: t.product_id, contactId: t.contact_id, change: 'cancelled', reason } }));
}
