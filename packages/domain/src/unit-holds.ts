import { createEvent, Topics, type Actor } from '@crm/contracts';
import { newId, sql, type Tx } from '@crm/db';
import { enqueue } from '@crm/kafka';
import { z } from 'zod';
import { audit } from './audit';
import { addTimeline } from './contacts';
import { invalid, notFound } from './errors';
import { getCommerceSettings } from './products';
import { contactScope, type DataAccess } from './scope';
import { notifyUsers } from './workflow-engine';
import { effectiveUnitStatus, phaseOf, type UnitPhase } from './unit-status';
import { cancelTxnForLostHold, claimQueueTurn, unitFreed } from './re-queue';

/**
 * Giữ chỗ căn, lô (gói bất động sản, Q2): sản phẩm tồn 1 được giữ cho một khách trong thời hạn.
 * Trạng thái căn: Còn → Đang giữ chỗ (có hạn) → Đã cọc (đơn đã xác nhận giữ hàng) → Đã bán (đã xuất kho).
 * Giữ chỗ không đụng tồn kho; chỉ chặn đơn của khách khác xác nhận căn đó cho đến khi trả hoặc hết hạn.
 */

const SWEEPER: Actor = { type: 'system', id: 'unit-hold-sweeper' };
const HOLD_REMINDER_KIND = 'hold_expiry';
/** Nhắc trước hạn giữ chỗ (taskTypes.hold_expiry của gói: 240 phút) */
const REMIND_BEFORE_MS = 4 * 3_600_000;
/** Nhân viên được gia hạn tối đa số lần này; chủ, quản lý không giới hạn */
const MAX_EXTENSIONS = 2;

const vnTime = (d: Date) => new Date(d.getTime() + 7 * 3_600_000).toISOString().replace(/^(\d{4})-(\d\d)-(\d\d)T(\d\d:\d\d).*$/, '$4 $3/$2');

export type UnitState = 'available' | 'held' | 'deposited' | 'sold';
export const UNIT_STATE_LABEL: Record<UnitState, string> = { available: 'Còn', held: 'Đang giữ chỗ', deposited: 'Đã cọc', sold: 'Đã bán' };

async function holdSettings(tx: Tx) {
  const s = (await getCommerceSettings(tx)).unitHold;
  if (!s.enabled) throw invalid('Cửa hàng chưa bật giữ chỗ căn. Bật trong Cài đặt bán hàng > Sản phẩm & kho.');
  return s;
}

const holdEvent = (tx: Tx, tenantId: string, actor: Actor, data: { holdId: string; productId: string; contactId: string; change: 'held' | 'extended' | 'released' | 'expired' | 'converted'; expiresAt?: Date }) =>
  enqueue(tx, Topics.UnitHoldChanged, createEvent({ type: Topics.UnitHoldChanged, tenantId, actor, data: { ...data, expiresAt: data.expiresAt?.toISOString() } }));

/** Giữ chỗ kết thúc: bỏ trạng thái tay chỉ dùng cho pha giữ chỗ (Booking) để lần giữ sau không hiện nhầm. */
async function clearHeldStatus(tx: Tx, productIds: string[]) {
  if (!productIds.length) return;
  const held = (await getCommerceSettings(tx)).unitStatuses.filter((x) => x.phases.length === 1 && x.phases[0] === 'held').map((x) => x.key);
  if (held.length) await tx.updateTable('products').set({ unit_status: null }).where('id', 'in', productIds).where('unit_status', 'in', held).execute();
}

/** Căn đang ở trạng thái không bán được (Chưa mở bán, CĐT khoá): báo tên trạng thái. Chỉ xét khi căn còn trong giỏ. */
export async function assertSellable(tx: Tx, productIds: string[]) {
  if (!productIds.length) return;
  // BĐS 4: căn đang có giao dịch chạy thì không giữ chỗ, không lên đơn cho khách khác
  const busy = await tx.selectFrom('re_transactions as t').innerJoin('products as p', 'p.id', 't.product_id').select(['p.name', 't.code'])
    .where('t.product_id', 'in', productIds).where('t.status', '=', 'active').executeTakeFirst();
  if (busy) throw invalid(`${busy.name} đang có giao dịch ${busy.code}; vào hàng chờ ráp căn nếu khách muốn căn này`);
  const list = (await getCommerceSettings(tx)).unitStatuses;
  const blocked = list.filter((x) => x.phases.includes('open') && !x.sellable).map((x) => x.key);
  if (!blocked.length) return;
  const rows = await tx.selectFrom('products').select(['name', 'unit_status']).where('id', 'in', productIds).where('unit_status', 'in', blocked).execute();
  if (rows.length) {
    const r = rows[0]!;
    throw invalid(`${r.name} đang ở trạng thái "${list.find((x) => x.key === r.unit_status)?.label}", chưa giữ chỗ hay cọc được`);
  }
}

async function productName(tx: Tx, id: string) {
  return (await tx.selectFrom('products').select('name').where('id', '=', id).executeTakeFirst())?.name ?? 'căn';
}

/** Việc nhắc hạn cho người giữ (một việc mỗi lần giữ; gia hạn thì dời hạn việc). */
async function upsertReminder(tx: Tx, tenantId: string, hold: { id: string; contact_id: string; held_by: string | null; expires_at: Date }, name: string) {
  const due = new Date(Math.max(Date.now(), hold.expires_at.getTime() - REMIND_BEFORE_MS));
  const title = `Hết hạn giữ chỗ ${name} lúc ${vnTime(hold.expires_at)}: chốt cọc, gia hạn hoặc trả căn`.slice(0, 200);
  await tx.insertInto('tasks').values({
    tenant_id: tenantId, id: newId(), title, contact_id: hold.contact_id, assignee_id: hold.held_by, due_at: due, status: 'open', created_by_type: 'system', source: 'system', priority: 'high',
    kind: HOLD_REMINDER_KIND, ref_type: 'unit_hold', ref_id: hold.id,
  }).onConflict((oc) => oc.columns(['tenant_id', 'kind', 'ref_id']).doUpdateSet({ title, due_at: due, status: 'open' })).execute();
}
async function closeReminder(tx: Tx, holdId: string) {
  await tx.updateTable('tasks').set({ status: 'done', completed_at: new Date() }).where('kind', '=', HOLD_REMINDER_KIND).where('ref_id', '=', holdId).where('status', 'in', ['open', 'in_progress']).execute();
}

/** Hết hạn mà cửa hàng bật tự trả: chuyển sang "hết hạn", báo người giữ. Gọi trước mọi thao tác giữ, xác nhận đơn và từ bộ quét. */
export async function expireStaleHolds(tx: Tx, tenantId: string, now = new Date()) {
  const s = (await getCommerceSettings(tx)).unitHold;
  if (!s.autoReleaseOnExpire) return [];
  const stale = await tx.updateTable('unit_holds').set({ status: 'expired', ended_at: now, end_reason: 'Hết hạn giữ chỗ' })
    .where('tenant_id', '=', tenantId).where('status', '=', 'active').where('expires_at', '<=', now).returningAll().execute();
  await clearHeldStatus(tx, stale.map((h) => h.product_id));
  for (const h of stale) {
    const name = await productName(tx, h.product_id);
    await closeReminder(tx, h.id);
    // BĐS 4: giữ chỗ của giao dịch (chưa cọc) hết hạn thì giao dịch tự huỷ
    await cancelTxnForLostHold(tx, tenantId, h, h.txn_id ? 'Hết hạn giữ chỗ hoặc booking mà chưa đặt cọc' : '');
    await addTimeline(tx, tenantId, h.contact_id, 'unit.hold_expired', `Hết hạn giữ chỗ ${name}, căn đã trả về giỏ hàng`, SWEEPER, h.id);
    if (h.held_by) await notifyUsers(tx, tenantId, [h.held_by], { title: `Hết hạn giữ chỗ ${name}`, body: 'Căn đã trả về giỏ hàng', link: `/products?open=${h.product_id}` });
    await holdEvent(tx, tenantId, SWEEPER, { holdId: h.id, productId: h.product_id, contactId: h.contact_id, change: 'expired' });
  }
  // Ráp căn: căn trống thì mời người đầu hàng chờ
  await unitFreed(tx, tenantId, stale.map((h) => h.product_id));
  return stale;
}

export const HoldUnitInput = z.object({
  productId: z.string().uuid(),
  contactId: z.string({ error: 'Chọn khách giữ chỗ' }).uuid('Chọn khách giữ chỗ'),
  dealId: z.string().uuid().optional().nullable(),
  hours: z.number().int().min(1).max(720).optional(),
  note: z.string().trim().max(500).optional(),
});

/**
 * Giữ chỗ một căn cho khách. Căn phải là hàng theo dõi tồn, còn có thể bán và chưa ai giữ.
 * Nhân viên giữ tối đa `maxHoldsPerSales` căn cùng lúc; `unlimited` (chủ, quản lý) không giới hạn.
 */
export async function holdUnit(tx: Tx, tenantId: string, raw: z.input<typeof HoldUnitInput>, actor: Actor, opts: { access?: DataAccess; unlimited?: boolean; txnId?: string; skipLimit?: boolean } = {}) {
  const input = HoldUnitInput.parse(raw);
  const s = await holdSettings(tx);
  await expireStaleHolds(tx, tenantId);
  const contact = await tx.selectFrom('contacts').select(['id', 'full_name']).where('id', '=', input.contactId).where('deleted_at', 'is', null).where(contactScope(opts.access)).executeTakeFirst();
  if (!contact) throw notFound('khách hàng');
  // Khóa dòng sản phẩm để hai người không giữ cùng một căn
  const p = await tx.selectFrom('products').select(['id', 'name', 'track_stock', 'active']).where('id', '=', input.productId).forUpdate().executeTakeFirst();
  if (!p) throw notFound('căn');
  if (!p.active) throw invalid(`${p.name} đã ngừng bán`);
  if (!p.track_stock) throw invalid(`${p.name} không theo dõi tồn kho nên không giữ chỗ được`);
  await assertSellable(tx, [p.id]);
  const lv = await tx.selectFrom('stock_levels').select(sql<number>`coalesce(sum(on_hand - reserved), 0)`.as('available')).where('product_id', '=', p.id).executeTakeFirst();
  if (Number(lv?.available ?? 0) <= 0) throw invalid(`${p.name} đã cọc hoặc đã bán`);
  const cur = await tx.selectFrom('unit_holds').select(['contact_id', 'expires_at']).where('product_id', '=', p.id).where('status', '=', 'active').executeTakeFirst();
  if (cur) {
    throw invalid(cur.contact_id === contact.id
      ? `${p.name} đang được giữ cho khách này đến ${vnTime(cur.expires_at)}; muốn thêm thời gian hãy gia hạn`
      : `${p.name} đang được giữ chỗ cho khách khác đến ${vnTime(cur.expires_at)}; vào hàng chờ ráp căn để được báo khi căn trống`);
  }
  // Ráp căn: căn đang tới lượt người trong hàng chờ thì chỉ khách của người đó giữ được
  await claimQueueTurn(tx, tenantId, p.id, contact.id);
  const holder = actor.type === 'user' ? actor.id : null;
  if (holder && !opts.unlimited && !opts.skipLimit) {
    const n = await tx.selectFrom('unit_holds').select((eb) => eb.fn.countAll<string>().as('n')).where('held_by', '=', holder).where('status', '=', 'active').executeTakeFirst();
    if (Number(n?.n ?? 0) >= s.maxHoldsPerSales) throw invalid(`Mỗi nhân viên giữ tối đa ${s.maxHoldsPerSales} căn cùng lúc. Trả bớt căn đang giữ hoặc nhờ quản lý.`);
  }
  if (input.dealId) {
    const d = await tx.selectFrom('deals').select('contact_id').where('id', '=', input.dealId).executeTakeFirst();
    if (!d || d.contact_id !== contact.id) throw invalid('Giao dịch không thuộc khách này');
  }
  const expires = new Date(Date.now() + (input.hours ?? s.defaultHoldHours) * 3_600_000);
  const hold = await tx.insertInto('unit_holds').values({
    tenant_id: tenantId, id: newId(), product_id: p.id, contact_id: contact.id, deal_id: input.dealId ?? null, held_by: holder, expires_at: expires, note: input.note ?? null,
    txn_id: opts.txnId ?? null,
  }).returningAll().executeTakeFirstOrThrow();
  await upsertReminder(tx, tenantId, hold, p.name);
  await addTimeline(tx, tenantId, contact.id, 'unit.held', `Giữ chỗ ${p.name} đến ${vnTime(expires)}`, actor, hold.id);
  await audit(tx, tenantId, actor, 'unit.hold', 'unit_holds', hold.id, null, { productId: p.id, contactId: contact.id, expiresAt: expires.toISOString() });
  await holdEvent(tx, tenantId, actor, { holdId: hold.id, productId: p.id, contactId: contact.id, change: 'held', expiresAt: expires });
  return { ...hold, product_name: p.name, contact_name: contact.full_name };
}

async function activeHold(tx: Tx, id: string, actor: Actor, opts: { access?: DataAccess; unlimited?: boolean }) {
  const h = await tx.selectFrom('unit_holds as h').innerJoin('contacts', 'contacts.id', 'h.contact_id').selectAll('h')
    .where('h.id', '=', id).where(contactScope(opts.access)).forUpdate('h' as any).executeTakeFirst();
  if (!h) throw notFound('giữ chỗ');
  if (h.status !== 'active') throw invalid('Giữ chỗ này đã kết thúc');
  if (!opts.unlimited && actor.type === 'user' && h.held_by && h.held_by !== actor.id) throw invalid('Chỉ người giữ chỗ hoặc quản lý mới thao tác được');
  return h;
}

export const ExtendHoldInput = z.object({ hours: z.number().int().min(1).max(720) });
/** Gia hạn: cộng thêm giờ vào hạn hiện tại. Nhân viên gia hạn tối đa 2 lần mỗi lần giữ. */
export async function extendHold(tx: Tx, tenantId: string, id: string, raw: z.input<typeof ExtendHoldInput>, actor: Actor, opts: { access?: DataAccess; unlimited?: boolean } = {}) {
  const { hours } = ExtendHoldInput.parse(raw);
  await holdSettings(tx);
  const h = await activeHold(tx, id, actor, opts);
  if (!opts.unlimited && h.extended >= MAX_EXTENSIONS) throw invalid(`Đã gia hạn ${MAX_EXTENSIONS} lần, cần quản lý gia hạn tiếp`);
  const expires = new Date(Math.max(Date.now(), h.expires_at.getTime()) + hours * 3_600_000);
  const row = await tx.updateTable('unit_holds').set({ expires_at: expires, extended: h.extended + 1 }).where('id', '=', id).returningAll().executeTakeFirstOrThrow();
  const name = await productName(tx, h.product_id);
  await upsertReminder(tx, tenantId, row, name);
  await addTimeline(tx, tenantId, h.contact_id, 'unit.hold_extended', `Gia hạn giữ chỗ ${name} đến ${vnTime(expires)}`, actor, id);
  await audit(tx, tenantId, actor, 'unit.hold_extend', 'unit_holds', id, { expiresAt: h.expires_at.toISOString() }, { expiresAt: expires.toISOString() });
  await holdEvent(tx, tenantId, actor, { holdId: id, productId: h.product_id, contactId: h.contact_id, change: 'extended', expiresAt: expires });
  return row;
}

export const ReleaseHoldInput = z.object({ reason: z.string().trim().max(500).optional() });
/** Trả căn trước hạn (khách không lấy nữa). */
export async function releaseHold(tx: Tx, tenantId: string, id: string, raw: z.input<typeof ReleaseHoldInput>, actor: Actor, opts: { access?: DataAccess; unlimited?: boolean } = {}) {
  const { reason } = ReleaseHoldInput.parse(raw ?? {});
  const h = await activeHold(tx, id, actor, opts);
  if (h.txn_id) {
    const t = await tx.selectFrom('re_transactions').select(['code', 'status']).where('id', '=', h.txn_id).executeTakeFirst();
    if (t?.status === 'active') throw invalid(`Giữ chỗ này thuộc giao dịch ${t.code}; huỷ ở trang giao dịch để xử lý tiền booking theo chính sách`);
  }
  const row = await tx.updateTable('unit_holds').set({ status: 'released', ended_at: new Date(), ended_by: actor.type === 'user' ? actor.id : null, end_reason: reason || 'Trả căn' })
    .where('id', '=', id).returningAll().executeTakeFirstOrThrow();
  const name = await productName(tx, h.product_id);
  await closeReminder(tx, id);
  await clearHeldStatus(tx, [h.product_id]);
  await addTimeline(tx, tenantId, h.contact_id, 'unit.hold_released', `Trả căn ${name}${reason ? `: ${reason}` : ''}`, actor, id);
  await audit(tx, tenantId, actor, 'unit.hold_release', 'unit_holds', id, { status: 'active' }, { status: 'released', reason: reason ?? null });
  await holdEvent(tx, tenantId, actor, { holdId: id, productId: h.product_id, contactId: h.contact_id, change: 'released' });
  await unitFreed(tx, tenantId, [h.product_id]);
  return row;
}

/**
 * BĐS 4: giữ chỗ kết thúc theo giao dịch. 'converted': giao dịch vào pha đã cọc (giữ tồn thay cho giữ chỗ);
 * 'released': giao dịch huỷ hoặc đổi căn khi còn ở pha giữ chỗ. Không mời hàng chờ ở đây (giao dịch tự gọi khi căn thật sự trống).
 */
export async function endHoldForTxn(tx: Tx, tenantId: string, holdId: string, txn: { id: string; code: string }, how: 'converted' | 'released', actor: Actor, reason?: string) {
  const h = await tx.selectFrom('unit_holds').selectAll().where('id', '=', holdId).forUpdate().executeTakeFirst();
  if (!h || h.status !== 'active') return;
  await tx.updateTable('unit_holds').set({ status: how, txn_id: txn.id, ended_at: new Date(), ended_by: actor.type === 'user' ? actor.id : null, end_reason: reason ?? (how === 'converted' ? `Đặt cọc theo giao dịch ${txn.code}` : `Huỷ theo giao dịch ${txn.code}`) })
    .where('id', '=', holdId).execute();
  await closeReminder(tx, holdId);
  await clearHeldStatus(tx, [h.product_id]);
  await holdEvent(tx, tenantId, actor, { holdId, productId: h.product_id, contactId: h.contact_id, change: how });
}

/** BĐS 4: booking kéo dài giữ chỗ tới hết hạn hoàn booking (không tính vào số lần gia hạn của sale). */
export async function setHoldExpiry(tx: Tx, tenantId: string, holdId: string, expires: Date) {
  const row = await tx.updateTable('unit_holds').set({ expires_at: expires }).where('id', '=', holdId).where('status', '=', 'active').returningAll().executeTakeFirst();
  if (row) await upsertReminder(tx, tenantId, row, await productName(tx, row.product_id));
}

/**
 * Gọi khi xác nhận đơn (khách cọc): căn đang giữ cho khách khác thì không xác nhận được;
 * giữ chỗ của chính khách này chuyển thành "đã cọc" gắn với đơn.
 */
export async function claimHoldsForOrder(tx: Tx, tenantId: string, order: { id: string; code: string; contact_id: string }, productIds: string[], actor: Actor) {
  if (!productIds.length) return;
  await expireStaleHolds(tx, tenantId);
  await assertSellable(tx, productIds);
  const holds = await tx.selectFrom('unit_holds as h').innerJoin('products as p', 'p.id', 'h.product_id')
    .select(['h.id', 'h.product_id', 'h.contact_id', 'h.expires_at', 'p.name']).where('h.status', '=', 'active').where('h.product_id', 'in', productIds).forUpdate('h' as any).execute();
  const other = holds.find((h) => h.contact_id !== order.contact_id);
  if (other) throw invalid(`${other.name} đang được giữ chỗ cho khách khác đến ${vnTime(other.expires_at)}`);
  for (const h of holds) {
    await tx.updateTable('unit_holds').set({ status: 'converted', order_id: order.id, ended_at: new Date(), ended_by: actor.type === 'user' ? actor.id : null, end_reason: `Cọc theo đơn ${order.code}` })
      .where('id', '=', h.id).execute();
    await closeReminder(tx, h.id);
    await holdEvent(tx, tenantId, actor, { holdId: h.id, productId: h.product_id, contactId: h.contact_id, change: 'converted' });
  }
  await clearHeldStatus(tx, holds.map((h) => h.product_id));
}

export const HoldFilter = z.object({
  status: z.enum(['active', 'ended', 'all']).default('active'),
  productId: z.string().uuid().optional(),
  contactId: z.string().uuid().optional(),
  mine: z.enum(['true', 'false']).optional(),
});
/** Danh sách giữ chỗ trong phạm vi khách người xem thấy, sắp hết hạn lên trước. */
/** Tên khách của căn đang giữ chỉ người giữ, quản lý và chủ (seeAll) được thấy; người khác thấy ai đang giữ */
const canSeeHoldCustomer = (heldBy: string | null, access?: DataAccess, seeAll?: boolean) => seeAll || !access || heldBy === access.userId;

export async function listHolds(tx: Tx, raw: z.input<typeof HoldFilter>, access?: DataAccess, opts: { seeAll?: boolean } = {}) {
  const f = HoldFilter.parse(raw ?? {});
  let q = tx.selectFrom('unit_holds as h').innerJoin('contacts', 'contacts.id', 'h.contact_id').innerJoin('products as p', 'p.id', 'h.product_id').leftJoin('users as u', 'u.id', 'h.held_by')
    .select(['h.id', 'h.product_id', 'p.name as product_name', 'p.sku', 'h.contact_id', 'contacts.full_name as contact_name', 'h.deal_id', 'h.held_by', 'u.full_name as held_by_name',
      'h.expires_at', 'h.status', 'h.note', 'h.extended', 'h.order_id', 'h.created_at', 'h.ended_at', 'h.end_reason'])
    .where(contactScope(access)).limit(500);
  if (f.status === 'active') q = q.where('h.status', '=', 'active').orderBy('h.expires_at');
  else q = (f.status === 'ended' ? q.where('h.status', '!=', 'active') : q).orderBy('h.created_at', 'desc');
  if (f.productId) q = q.where('h.product_id', '=', f.productId);
  if (f.contactId) q = q.where('h.contact_id', '=', f.contactId);
  if (f.mine === 'true' && access) q = q.where('h.held_by', '=', access.userId);
  const rows = await q.execute();
  return rows.map((h) => (canSeeHoldCustomer(h.held_by, access, opts.seeAll) ? h : { ...h, contact_id: null, contact_name: null, deal_id: null, note: null }));
}

/**
 * Trạng thái từng căn: Đã bán (không còn tồn), Đã cọc (tồn đang được đơn giữ), Đang giữ chỗ, Còn.
 * Thông tin người, khách giữ chỉ trả khi khách nằm trong phạm vi người xem.
 */
export type UnitStateInfo = {
  state: UnitState; label: string; phase: UnitPhase;
  /** BĐS 2: trạng thái hiển thị theo cấu hình (tên, màu), có thể là trạng thái chủ sàn đặt tay */
  status: { key: string; label: string; color: string; sellable: boolean; manual: boolean };
  hold?: { id: string; contactId: string | null; contactName: string | null; heldBy: string | null; heldByName: string | null; expiresAt: Date };
};
export async function unitStates(tx: Tx, productIds: string[], access?: DataAccess, opts: { seeAll?: boolean } = {}) {
  const out = new Map<string, UnitStateInfo>();
  if (!productIds.length) return out;
  const statuses = (await getCommerceSettings(tx)).unitStatuses;
  const stored = new Map((await tx.selectFrom('products').select(['id', 'unit_status']).where('id', 'in', productIds).execute()).map((p) => [p.id, p.unit_status]));
  const levels = await tx.selectFrom('stock_levels').select(['product_id', sql<number>`sum(on_hand)`.as('on_hand'), sql<number>`sum(reserved)`.as('reserved')])
    .where('product_id', 'in', productIds).groupBy('product_id').execute();
  const holds = await tx.selectFrom('unit_holds as h').leftJoin('contacts', (j) => j.onRef('contacts.id', '=', 'h.contact_id')).leftJoin('users as u', 'u.id', 'h.held_by')
    .select(['h.id', 'h.product_id', 'h.contact_id', 'h.held_by', 'h.expires_at', 'u.full_name as held_by_name', 'contacts.full_name as contact_name'])
    .where('h.status', '=', 'active').where('h.product_id', 'in', productIds).execute();
  const ids = [...new Set(holds.map((h) => h.contact_id))];
  const visible = new Set(ids.length ? (await tx.selectFrom('contacts').select('id').where('id', 'in', ids).where(contactScope(access)).execute()).map((c) => c.id) : []);
  for (const id of productIds) {
    const lv = levels.find((l) => l.product_id === id);
    const onHand = Number(lv?.on_hand ?? 0), reserved = Number(lv?.reserved ?? 0);
    const found = holds.find((x) => x.product_id === id);
    // K2: khách của căn đang giữ chỉ hiện với người giữ, quản lý, chủ (và phải trong phạm vi khách người xem thấy)
    const h = found && { ...found, visible: canSeeHoldCustomer(found.held_by, access, opts.seeAll) && (visible.has(found.contact_id) || (!!access && found.held_by === access.userId)) };
    const state: UnitState = onHand <= 0 ? 'sold' : onHand - reserved <= 0 ? 'deposited' : h ? 'held' : 'available';
    const phase = phaseOf(state);
    const st = effectiveUnitStatus(statuses, phase, stored.get(id));
    out.set(id, {
      state, label: st.label, phase,
      status: { key: st.key, label: st.label, color: st.color, sellable: phase === 'open' ? st.sellable : false, manual: st.key === stored.get(id) },
      ...(state === 'held' && h ? { hold: { id: h.id, contactId: h.visible ? h.contact_id : null, contactName: h.visible ? h.contact_name : null, heldBy: h.held_by, heldByName: h.held_by_name, expiresAt: h.expires_at } } : {}),
    });
  }
  return out;
}
