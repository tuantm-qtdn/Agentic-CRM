import { createEvent, Topics, type Actor } from '@crm/contracts';
import { newId, sql, type Tx } from '@crm/db';
import { enqueue } from '@crm/kafka';
import { z } from 'zod';
import { deleteAttachment } from './attachments';
import { audit } from './audit';
import { addTimeline } from './contacts';
import { assertStageFields, customRedactor, resolveCustom } from './custom-fields';
import { DomainError, invalid, notFound } from './errors';
import { json } from './json';
import { orderCode } from './orders';
import { defaultBranchId, getCommerceSettings, stockForOrder } from './products';
import { addDays, vnToday } from './quotes';
import { assertSheetUsable, getPriceSheet } from './re-pricing';
import { claimQueueTurn, projectTxnConfig, unitFreed } from './re-queue';
import { normalizeMilestones, phaseRank, ReTxnSettings, TXN_PHASE_LABEL, type TxnMilestoneDef, type TxnPhase } from './re-txn-config';
import { contactScope, type DataAccess } from './scope';
import { assertSellable, endHoldForTxn, holdUnit, setHoldExpiry } from './unit-holds';
import { notifyUsers } from './workflow-engine';

/**
 * Giao dịch căn (BĐS 4, B3): thay cho đơn hàng trong gói bất động sản. Một giao dịch gắn một căn, một khách
 * (và người đồng sở hữu), một phương án giá (phiếu tính giá BĐS 3), đi qua các mốc cấu hình được theo dự án.
 * Mỗi mốc có giấy tờ cần nộp; thiếu thì không chuyển mốc được trừ khi người duyệt (quyền unit:approve) cho qua có lý do.
 * Tồn căn: pha giữ chỗ dùng unit_holds; vào pha đã cọc thì giữ tồn; vào pha bàn giao thì xuất kho.
 * Tình huống phát sinh: huỷ cọc (mất hoặc hoàn theo chính sách, cần duyệt), đổi căn (giữ tiền đã đóng, tính lại chênh lệch),
 * chuyển nhượng (đổi người mua, giữ lịch sử).
 */

const fmt = (n: number) => `${new Intl.NumberFormat('vi-VN').format(n)}đ`;
export const TXN_STATUS_LABEL: Record<string, string> = { active: 'Đang chạy', completed: 'Hoàn tất', cancelled: 'Đã huỷ' };
export const TXN_CANCEL_LABEL: Record<string, string> = { forfeit: 'Mất cọc', refund: 'Hoàn tiền', release: 'Trả căn (chưa thu tiền)' };
export const TXN_PAYMENT_PURPOSE_LABEL: Record<string, string> = { booking: 'Tiền booking', deposit: 'Tiền cọc', installment: 'Thanh toán đợt', transfer_fee: 'Phí chuyển nhượng', other: 'Khác' };
const PAY_METHODS = ['transfer', 'cash', 'card', 'other'] as const;
const DOC_OTHER = 'khac';

type TxnRow = Awaited<ReturnType<typeof lockTxn>>;

const milestonesOf = (t: { milestones: unknown }) => (t.milestones as TxnMilestoneDef[]) ?? [];
const milestoneOf = (t: { milestones: unknown; milestone: string }) => milestonesOf(t).find((m) => m.key === t.milestone);
const phaseOfTxn = (t: { milestones: unknown; milestone: string }): TxnPhase => milestoneOf(t)?.phase ?? 'held';

/** Người có quyền duyệt giao dịch căn: Chủ, Quản lý và vai trò tùy chỉnh có unit:approve */
async function approverIds(tx: Tx) {
  const custom = (await tx.selectFrom('roles').select('key').where(sql<boolean>`'unit:approve' = ANY(permissions)`).execute()).map((r) => r.key);
  return (await tx.selectFrom('users').select('id').where('role', 'in', ['owner', 'manager', ...custom]).where('status', 'not in', ['locked', 'left', 'expired']).execute()).map((u) => u.id);
}

/** Sale phạm vi "của mình" thấy giao dịch mình phụ trách hoặc của khách mình; còn lại thấy hết. */
function txnScope(access?: DataAccess) {
  return (eb: any) => {
    if (!access || access.scope === 'all') return eb.val(true);
    return eb.or([eb('t.owner_id', '=', access.userId), eb('t.contact_id', 'in', eb.selectFrom('contacts').select('id').where(contactScope(access)))]);
  };
}

async function lockTxn(tx: Tx, id: string, access?: DataAccess) {
  const t = await tx.selectFrom('re_transactions as t').selectAll('t').where('t.id', '=', id).where(txnScope(access)).forUpdate('t' as any).executeTakeFirst();
  if (!t) throw notFound('giao dịch');
  return t;
}

async function logEvent(tx: Tx, tenantId: string, txnId: string, actor: Actor, e: { kind: string; from?: string | null; to?: string | null; note?: string | null; data?: Record<string, unknown> }) {
  await tx.insertInto('re_txn_events').values({
    tenant_id: tenantId, id: newId(), txn_id: txnId, kind: e.kind, from_value: e.from ?? null, to_value: e.to ?? null, note: e.note ?? null, data: json(e.data ?? {}),
    actor_type: actor.type, actor_id: actor.id ?? null,
  }).execute();
}

const txnEvent = (tx: Tx, tenantId: string, actor: Actor, t: { id: string; code: string; product_id: string; contact_id: string }, change: string, extra: Record<string, unknown> = {}) =>
  enqueue(tx, Topics.ReTxnChanged, createEvent({ type: Topics.ReTxnChanged, tenantId, actor, data: { txnId: t.id, code: t.code, productId: t.product_id, contactId: t.contact_id, change, ...extra } }));

/** Trạng thái căn (BĐS 2) theo mốc: dùng trạng thái của mốc nếu nó hợp với pha, không thì để tự động. */
async function applyUnitStatus(tx: Tx, productId: string, m: TxnMilestoneDef | undefined) {
  const list = (await getCommerceSettings(tx)).unitStatuses;
  const unitPhase = m?.phase === 'held' ? 'held' : m?.phase === 'sold' ? 'sold' : 'deposited';
  const st = m?.unitStatus ? list.find((s) => s.key === m.unitStatus && (s.phases as string[]).includes(unitPhase)) : undefined;
  await tx.updateTable('products').set({ unit_status: st?.key ?? null, updated_at: new Date() }).where('id', '=', productId).execute();
}

/** Kho đang có căn (tồn còn trống); không có thì kho mặc định. */
async function unitBranch(tx: Tx, productId: string) {
  const lv = await tx.selectFrom('stock_levels').select('branch_id').where('product_id', '=', productId).where(sql<boolean>`on_hand - reserved > 0`).orderBy('on_hand', 'desc').executeTakeFirst();
  return lv?.branch_id ?? defaultBranchId(tx);
}

async function unitStock(tx: Tx, tenantId: string, t: { code: string; stock_branch_id?: string | null }, productId: string, name: string, kind: 'reserve' | 'release' | 'ship' | 'return', actor: Actor) {
  const branchId = t.stock_branch_id ?? (await unitBranch(tx, productId));
  await stockForOrder(tx, tenantId, { orderId: null, orderCode: t.code, branchId, kind, lines: [{ productId, name, quantity: 1, trackStock: true }], reason: `Giao dịch ${t.code}` }, actor);
  return branchId;
}

// ---------- Giá ----------

async function pricing(tx: Tx, productId: string, contactId: string, sheetId: string | null | undefined, cfg: { depositVnd: number | null; depositPct: number; bookingVnd: number }, access?: DataAccess) {
  const p = await tx.selectFrom('products').select(['price_vnd', 'name']).where('id', '=', productId).executeTakeFirstOrThrow();
  let price = Number(p.price_vnd), discount = 0, total = price, depositFromPlan: number | null = null;
  if (sheetId) {
    const s = await getPriceSheet(tx, sheetId, access);
    assertSheetUsable(s);
    if (s.product_id !== productId) throw invalid(`Phiếu ${s.code} lập cho căn khác`);
    if (s.contact_id && s.contact_id !== contactId) throw invalid(`Phiếu ${s.code} lập cho khách khác`);
    price = s.price_vnd; discount = s.discount_vnd; total = s.net_vnd;
    // Đợt đầu của phương án là tiền cọc (ví dụ "Đặt cọc 100 triệu") thì dùng làm số tiền cọc
    const first = s.snapshot.calc.schedule[0];
    if (first && /cọc/i.test(first.label)) depositFromPlan = first.amountVnd;
  }
  const deposit = depositFromPlan ?? cfg.depositVnd ?? Math.round((total * cfg.depositPct) / 100 / 1_000_000) * 1_000_000;
  return { price, discount, total, deposit, booking: cfg.bookingVnd, name: p.name };
}

// ---------- Tạo ----------

export const CoOwner = z.object({
  name: z.string().trim().min(1, 'Nhập tên người đồng sở hữu').max(120),
  phone: z.string().trim().max(20).nullish().transform((v) => v || null),
  idNumber: z.string().trim().max(20).nullish().transform((v) => v || null),
  relation: z.string().trim().max(60).nullish().transform((v) => v || null),
  contactId: z.string().uuid().nullish().transform((v) => v ?? null),
});

export const CreateTxnInput = z.object({
  productId: z.string({ error: 'Chọn căn' }).uuid('Chọn căn'),
  contactId: z.string({ error: 'Chọn khách' }).uuid('Chọn khách'),
  dealId: z.string().uuid().nullish(),
  priceSheetId: z.string().uuid().nullish(),
  ownerId: z.string().uuid().nullish(),
  coOwners: z.array(CoOwner).max(5).default([]),
  note: z.string().trim().max(1000).nullish(),
  custom: z.record(z.string(), z.unknown()).optional(),
  /** Mốc bắt đầu (chỉ người duyệt, để nhập giao dịch đang chạy từ trước); mặc định mốc đầu */
  startMilestone: z.string().max(40).optional(),
});

export async function createTransaction(tx: Tx, tenantId: string, raw: unknown, actor: Actor, opts: { access?: DataAccess; approver?: boolean; unlimited?: boolean } = {}) {
  const input = CreateTxnInput.parse(raw);
  const contact = await tx.selectFrom('contacts').select(['id', 'full_name']).where('id', '=', input.contactId).where('deleted_at', 'is', null).where(contactScope(opts.access)).executeTakeFirst();
  if (!contact) throw notFound('khách hàng');
  const unit = await tx.selectFrom('products').select(['id', 'name', 'sku', 'project_id', 'track_stock', 'active']).where('id', '=', input.productId).forUpdate().executeTakeFirst();
  if (!unit) throw notFound('căn');
  if (!unit.project_id) throw invalid(`${unit.name} chưa gắn dự án; gắn căn vào dự án ở trang Dự án trước`);
  if (!unit.track_stock || !unit.active) throw invalid(`${unit.name} không còn bán`);
  const busy = await tx.selectFrom('re_transactions').select('code').where('product_id', '=', unit.id).where('status', '=', 'active').executeTakeFirst();
  if (busy) throw invalid(`${unit.name} đang có giao dịch ${busy.code}`);
  const cfg = await projectTxnConfig(tx, unit.project_id);
  const milestones = cfg.milestones;
  const start = input.startMilestone ? milestones.find((m) => m.key === input.startMilestone) : milestones[0];
  if (!start) throw invalid('Mốc bắt đầu không có trong cấu hình dự án');
  if (start.key !== milestones[0]!.key && !opts.approver) throw new DomainError('forbidden', 'Chỉ người duyệt giao dịch mới tạo giao dịch bắt đầu từ mốc sau');
  if (input.dealId) {
    const d = await tx.selectFrom('deals').select('contact_id').where('id', '=', input.dealId).executeTakeFirst();
    if (!d || d.contact_id !== contact.id) throw invalid('Cơ hội không thuộc khách này');
  }
  const ownerId = input.ownerId ?? (actor.type === 'user' ? actor.id : null);
  if (input.ownerId && input.ownerId !== actor.id && !opts.approver) throw new DomainError('forbidden', 'Chỉ người duyệt mới giao giao dịch cho nhân viên khác');
  const price = await pricing(tx, unit.id, contact.id, input.priceSheetId, cfg, opts.access);
  const id = newId();
  const code = orderCode(new Date(), 'GD');

  // Căn: pha giữ chỗ thì giữ chỗ (nhận giữ chỗ sẵn có của khách này); pha cọc trở đi thì giữ tồn
  const hold = await tx.selectFrom('unit_holds').selectAll().where('product_id', '=', unit.id).where('status', '=', 'active').executeTakeFirst();
  if (hold && hold.contact_id !== contact.id) throw invalid(`${unit.name} đang được giữ chỗ cho khách khác; vào hàng chờ ráp căn`);
  let holdId: string | null = null;
  let stockState: 'none' | 'reserved' | 'shipped' = 'none';
  let branchId: string | null = null;
  if (start.phase === 'held') {
    if (hold) holdId = hold.id;
    else holdId = (await holdUnit(tx, tenantId, { productId: unit.id, contactId: contact.id, dealId: input.dealId ?? null, note: `Giao dịch ${code}` }, actor, { access: opts.access, unlimited: opts.unlimited, txnId: id })).id;
  } else {
    await assertSellable(tx, [unit.id]);
    if (!hold) await claimQueueTurn(tx, tenantId, unit.id, contact.id);
    branchId = await unitStock(tx, tenantId, { code }, unit.id, unit.name, 'reserve', actor);
    stockState = 'reserved';
    if (start.phase === 'sold') { await unitStock(tx, tenantId, { code, stock_branch_id: branchId }, unit.id, unit.name, 'ship', actor); stockState = 'shipped'; }
  }
  const custom = input.custom ? await resolveCustom(tx, 'transaction', input.custom, {}, { access: opts.access, creating: true, checkRequired: true }) : {};
  const bookingUntil = start.money === 'booking' ? addDays(vnToday(), cfg.bookingRefundDays) : null;
  const row = await tx.insertInto('re_transactions').values({
    tenant_id: tenantId, id, code, project_id: unit.project_id, product_id: unit.id, contact_id: contact.id, deal_id: input.dealId ?? null, owner_id: ownerId,
    price_sheet_id: input.priceSheetId ?? null, hold_id: holdId, co_owners: json(input.coOwners), price_vnd: price.price, discount_vnd: price.discount, total_vnd: price.total,
    booking_vnd: price.booking, deposit_vnd: price.deposit, milestones: json(milestones), milestone: start.key, stock_state: stockState, stock_branch_id: branchId,
    booking_until: bookingUntil, custom: json(custom), note: input.note ?? null, created_by: actor.type === 'user' ? actor.id : null,
  }).returningAll().executeTakeFirstOrThrow();
  if (hold) {
    await tx.updateTable('unit_holds').set({ txn_id: id }).where('id', '=', hold.id).execute();
    if (start.phase !== 'held') await endHoldForTxn(tx, tenantId, hold.id, row, 'converted', actor);
  }
  if (bookingUntil && holdId) await setHoldExpiry(tx, tenantId, holdId, endOfVnDay(bookingUntil));
  await applyUnitStatus(tx, unit.id, start);
  await logEvent(tx, tenantId, id, actor, { kind: 'created', to: start.key, note: input.note ?? null, data: { total: price.total, priceSheetId: input.priceSheetId ?? null } });
  await addTimeline(tx, tenantId, contact.id, 're_txn.created', `Tạo giao dịch ${code} căn ${unit.name} (${start.label}), giá trị ${fmt(price.total)}`, actor, id);
  await audit(tx, tenantId, actor, 're.txn_create', 're_transactions', id, null, { code, productId: unit.id, contactId: contact.id, milestone: start.key, total: price.total });
  await txnEvent(tx, tenantId, actor, row, 'created', { milestone: start.key });
  return getTransaction(tx, id, opts.access);
}

/** 23:59 giờ Việt Nam của một ngày YYYY-MM-DD */
function endOfVnDay(date: string) {
  return new Date(`${date}T23:59:00+07:00`);
}

// ---------- Chuyển mốc ----------

/** Những gì còn thiếu để vào một mốc: giấy tờ bắt buộc chưa nộp, tiền chưa thu đủ. */
async function missingFor(tx: Tx, t: TxnRow, target: TxnMilestoneDef) {
  const docs = await tx.selectFrom('re_txn_documents').select('doc_key').where('txn_id', '=', t.id).where('milestone', '=', target.key).execute();
  const have = new Set(docs.map((d) => d.doc_key));
  const missingDocs = target.docs.filter((d) => d.required && !have.has(d.key)).map((d) => d.label);
  const paid = Number(t.paid_vnd);
  const need = target.money === 'booking' ? Number(t.booking_vnd) : target.money === 'deposit' ? Number(t.deposit_vnd) : 0;
  const money = need > paid ? { need, paid, short: need - paid, label: target.money === 'booking' ? 'tiền booking' : 'tiền cọc' } : null;
  return { docs: missingDocs, money };
}

export const AdvanceTxnInput = z.object({
  to: z.string({ error: 'Chọn mốc' }).min(1).max(40),
  /** Người duyệt cho qua khi thiếu giấy tờ hoặc chưa thu đủ tiền */
  override: z.boolean().default(false),
  overrideReason: z.string().trim().max(500).nullish(),
  note: z.string().trim().max(1000).nullish(),
});

export async function advanceTransaction(tx: Tx, tenantId: string, id: string, raw: unknown, actor: Actor, opts: { access?: DataAccess; approver?: boolean } = {}) {
  const v = AdvanceTxnInput.parse(raw);
  const t = await lockTxn(tx, id, opts.access);
  if (t.status !== 'active') throw invalid(`Giao dịch ${t.code} ${TXN_STATUS_LABEL[t.status]?.toLowerCase()}, không chuyển mốc được`);
  if (t.cancel_request) throw invalid(`Giao dịch ${t.code} đang chờ duyệt huỷ; duyệt hoặc từ chối đề nghị huỷ trước`);
  const list = milestonesOf(t);
  const fromIdx = list.findIndex((m) => m.key === t.milestone);
  const toIdx = list.findIndex((m) => m.key === v.to);
  if (toIdx < 0) throw invalid('Mốc không có trong giao dịch này');
  if (toIdx <= fromIdx) throw invalid('Chỉ chuyển được tới mốc sau mốc hiện tại');
  const from = list[fromIdx]!, target = list[toIdx]!;
  // Trường tùy chỉnh bắt buộc theo mốc (A3), ví dụ CCCD người mua khi sang Đặt cọc
  await assertStageFields(tx, 'transaction', t.custom, target.key, { flow: list.map((m) => ({ key: m.key, label: m.label })) });
  const miss = await missingFor(tx, t, target);
  const problems = [...miss.docs.map((d) => `thiếu ${d}`), ...(miss.money ? [`chưa thu đủ ${miss.money.label} (đã thu ${fmt(miss.money.paid)}/${fmt(miss.money.need)})`] : [])];
  if (problems.length) {
    if (!v.override) throw invalid(`Chưa vào được mốc "${target.label}": ${problems.join('; ')}. Nộp đủ hoặc nhờ quản lý cho qua.`);
    if (!opts.approver) throw new DomainError('forbidden', 'Chỉ quản lý (quyền duyệt giao dịch căn) mới cho qua giấy tờ hoặc tiền còn thiếu');
    if (!v.overrideReason || v.overrideReason.length < 3) throw invalid('Ghi lý do cho qua');
  }
  const unit = await tx.selectFrom('products').select(['id', 'name']).where('id', '=', t.product_id).executeTakeFirstOrThrow();
  const set: Record<string, unknown> = { milestone: target.key, milestone_at: new Date(), updated_at: new Date() };
  // Đổi pha: giữ chỗ → đã cọc (giữ tồn, kết thúc giữ chỗ); → bàn giao (xuất kho)
  if (phaseRank(target.phase) >= phaseRank('deposited') && t.stock_state === 'none') {
    const branchId = await unitStock(tx, tenantId, t, unit.id, unit.name, 'reserve', actor);
    if (t.hold_id) await endHoldForTxn(tx, tenantId, t.hold_id, t, 'converted', actor);
    set.stock_state = 'reserved'; set.stock_branch_id = branchId;
    t.stock_branch_id = branchId;
  }
  if (target.phase === 'sold' && (set.stock_state ?? t.stock_state) === 'reserved') {
    await unitStock(tx, tenantId, t, unit.id, unit.name, 'ship', actor);
    set.stock_state = 'shipped';
  }
  if (target.money === 'booking' && target.phase === 'held') {
    const cfg = await projectTxnConfig(tx, t.project_id);
    const until = addDays(vnToday(), cfg.bookingRefundDays);
    set.booking_until = until;
    if (t.hold_id) await setHoldExpiry(tx, tenantId, t.hold_id, endOfVnDay(until));
  }
  const last = toIdx === list.length - 1;
  if (last) { set.status = 'completed'; set.completed_at = new Date(); }
  await tx.updateTable('re_transactions').set(set).where('id', '=', id).execute();
  await applyUnitStatus(tx, unit.id, target);
  const skipped = list.slice(fromIdx + 1, toIdx).map((m) => m.label);
  await logEvent(tx, tenantId, id, actor, {
    kind: problems.length ? 'override' : 'milestone', from: from.key, to: target.key, note: v.note ?? null,
    data: { ...(problems.length ? { missing: problems, reason: v.overrideReason } : {}), ...(skipped.length ? { skipped } : {}) },
  });
  await addTimeline(tx, tenantId, t.contact_id, 're_txn.milestone', `Giao dịch ${t.code} căn ${unit.name}: ${from.label} → ${target.label}${problems.length ? ' (quản lý cho qua)' : ''}`, actor, id);
  await audit(tx, tenantId, actor, problems.length ? 're.txn_override' : 're.txn_milestone', 're_transactions', id, { milestone: from.key }, { milestone: target.key, ...(problems.length ? { missing: problems, reason: v.overrideReason } : {}) });
  if (t.owner_id && t.owner_id !== actor.id) await notifyUsers(tx, tenantId, [t.owner_id], { title: `Giao dịch ${t.code} sang mốc ${target.label}`, link: `/projects/transactions?open=${id}` });
  await txnEvent(tx, tenantId, actor, t, last ? 'completed' : 'milestone', { from: from.key, to: target.key });
  return getTransaction(tx, id, opts.access);
}

// ---------- Giấy tờ ----------

export const TxnDocumentInput = z.object({
  milestone: z.string().min(1).max(40),
  docKey: z.string().min(1).max(40),
  note: z.string().trim().max(300).nullish(),
});

/** Kiểm mốc và mục giấy tờ trước khi lưu tệp (gọi trước addAttachment). "khac" là giấy tờ khác của mốc. */
export async function assertTxnDocumentSlot(tx: Tx, id: string, raw: unknown, access?: DataAccess) {
  const v = TxnDocumentInput.parse(raw);
  const t = await tx.selectFrom('re_transactions as t').selectAll('t').where('t.id', '=', id).where(txnScope(access)).executeTakeFirst();
  if (!t) throw notFound('giao dịch');
  if (t.status === 'cancelled') throw invalid('Giao dịch đã huỷ, không nộp thêm giấy tờ');
  const m = milestonesOf(t).find((x) => x.key === v.milestone);
  if (!m) throw invalid('Mốc không có trong giao dịch này');
  if (v.docKey !== DOC_OTHER && !m.docs.some((d) => d.key === v.docKey)) throw invalid(`Mốc "${m.label}" không có mục giấy tờ này`);
  return { t, v, label: v.docKey === DOC_OTHER ? 'Giấy tờ khác' : m.docs.find((d) => d.key === v.docKey)!.label, milestoneLabel: m.label };
}

export async function addTxnDocument(tx: Tx, tenantId: string, id: string, raw: unknown, attachmentId: string, actor: Actor, access?: DataAccess) {
  const { t, v, label, milestoneLabel } = await assertTxnDocumentSlot(tx, id, raw, access);
  const row = await tx.insertInto('re_txn_documents').values({
    tenant_id: tenantId, id: newId(), txn_id: t.id, milestone: v.milestone, doc_key: v.docKey, attachment_id: attachmentId, note: v.note ?? null, uploaded_by: actor.type === 'user' ? actor.id : null,
  }).returningAll().executeTakeFirstOrThrow();
  await logEvent(tx, tenantId, t.id, actor, { kind: 'document', to: v.docKey, note: `${milestoneLabel}: ${label}`, data: { milestone: v.milestone, attachmentId } });
  return row;
}

export async function removeTxnDocument(tx: Tx, tenantId: string, id: string, docId: string, actor: Actor, opts: { access?: DataAccess; approver?: boolean } = {}) {
  const t = await lockTxn(tx, id, opts.access);
  const d = await tx.selectFrom('re_txn_documents').selectAll().where('id', '=', docId).where('txn_id', '=', id).executeTakeFirst();
  if (!d) throw notFound('giấy tờ');
  const list = milestonesOf(t);
  const passed = list.findIndex((m) => m.key === d.milestone) <= list.findIndex((m) => m.key === t.milestone);
  if (passed && !opts.approver) throw new DomainError('forbidden', 'Giấy tờ của mốc đã qua chỉ quản lý mới gỡ được');
  if (!opts.approver && d.uploaded_by !== actor.id) throw new DomainError('forbidden', 'Chỉ người nộp hoặc quản lý mới gỡ được giấy tờ này');
  await tx.deleteFrom('re_txn_documents').where('id', '=', docId).execute();
  await deleteAttachment(tx, tenantId, d.attachment_id, actor);
  await logEvent(tx, tenantId, id, actor, { kind: 'document_removed', from: d.doc_key, data: { milestone: d.milestone, attachmentId: d.attachment_id } });
  return { ok: true as const };
}

// ---------- Tiền ----------

export const TxnPaymentInput = z.object({
  purpose: z.enum(['booking', 'deposit', 'installment', 'transfer_fee', 'other']).default('other'),
  amountVnd: z.number({ error: 'Nhập số tiền' }).int().positive('Số tiền phải lớn hơn 0').max(1_000_000_000_000),
  method: z.enum(PAY_METHODS).default('transfer'),
  paidAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  reference: z.string().trim().max(100).nullish(),
  note: z.string().trim().max(500).nullish(),
});

/** Ghi thu tiền của giao dịch (kế toán, sale có quyền ghi thu). Không cho thu vượt quá giá trị giao dịch. */
export async function recordTxnPayment(tx: Tx, tenantId: string, id: string, raw: unknown, actor: Actor, opts: { access?: DataAccess } = {}) {
  const v = TxnPaymentInput.parse(raw);
  const t = await lockTxn(tx, id, opts.access);
  if (t.status === 'cancelled') throw invalid('Giao dịch đã huỷ, chỉ ghi hoàn tiền được');
  const paid = Number(t.paid_vnd) + v.amountVnd;
  // Tổng giá trị + kinh phí bảo trì (~2%) là trần
  const cap = Math.ceil(Number(t.total_vnd) * 1.03);
  if (v.purpose !== 'transfer_fee' && paid > cap) throw invalid(`Số đã thu sẽ là ${fmt(paid)}, vượt giá trị giao dịch ${fmt(Number(t.total_vnd))}`);
  await tx.insertInto('re_txn_payments').values({
    tenant_id: tenantId, id: newId(), txn_id: id, kind: 'payment', purpose: v.purpose, amount_vnd: v.amountVnd, method: v.method, paid_at: v.paidAt ?? vnToday(),
    reference: v.reference ?? null, note: v.note ?? null, recorded_by: actor.type === 'user' ? actor.id : null,
  }).execute();
  if (v.purpose !== 'transfer_fee') await tx.updateTable('re_transactions').set({ paid_vnd: paid, updated_at: new Date() }).where('id', '=', id).execute();
  await logEvent(tx, tenantId, id, actor, { kind: 'payment', note: `${TXN_PAYMENT_PURPOSE_LABEL[v.purpose]} ${fmt(v.amountVnd)}`, data: { amount: v.amountVnd, purpose: v.purpose } });
  await addTimeline(tx, tenantId, t.contact_id, 're_txn.payment', `Giao dịch ${t.code} thu ${fmt(v.amountVnd)} (${TXN_PAYMENT_PURPOSE_LABEL[v.purpose]})`, actor, id);
  await audit(tx, tenantId, actor, 're.txn_payment', 're_transactions', id, { paid: Number(t.paid_vnd) }, { paid, amount: v.amountVnd, purpose: v.purpose });
  await txnEvent(tx, tenantId, actor, t, 'payment', { amountVnd: v.amountVnd });
  return getTransaction(tx, id, opts.access);
}

export const TxnRefundInput = z.object({
  amountVnd: z.number({ error: 'Nhập số tiền' }).int().positive('Số tiền phải lớn hơn 0'),
  method: z.enum(PAY_METHODS).default('transfer'),
  paidAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  note: z.string({ error: 'Ghi lý do hoàn' }).trim().min(3, 'Ghi lý do hoàn').max(500),
});

/** Ghi hoàn tiền cho khách (kế toán): sau khi huỷ có hoàn, hoặc thu dư. Không hoàn quá số đang giữ của khách. */
export async function refundTxnPayment(tx: Tx, tenantId: string, id: string, raw: unknown, actor: Actor, opts: { access?: DataAccess } = {}) {
  const v = TxnRefundInput.parse(raw);
  const t = await lockTxn(tx, id, opts.access);
  const forfeited = Number((await tx.selectFrom('re_txn_payments').select(sql<string>`coalesce(sum(amount_vnd), 0)`.as('s')).where('txn_id', '=', id).where('kind', '=', 'forfeit').executeTakeFirst())?.s ?? 0);
  const holding = Number(t.paid_vnd) - forfeited;
  if (v.amountVnd > holding) throw invalid(`Chỉ hoàn được tối đa ${fmt(Math.max(holding, 0))} (đã thu ${fmt(Number(t.paid_vnd))}${forfeited ? `, mất cọc ${fmt(forfeited)}` : ''})`);
  await tx.insertInto('re_txn_payments').values({
    tenant_id: tenantId, id: newId(), txn_id: id, kind: 'refund', purpose: 'other', amount_vnd: v.amountVnd, method: v.method, paid_at: v.paidAt ?? vnToday(),
    reference: null, note: v.note, recorded_by: actor.type === 'user' ? actor.id : null,
  }).execute();
  await tx.updateTable('re_transactions').set({ paid_vnd: Number(t.paid_vnd) - v.amountVnd, updated_at: new Date() }).where('id', '=', id).execute();
  await tx.updateTable('tasks').set({ status: 'done', completed_at: new Date() }).where('kind', '=', 'txn_refund').where('ref_id', '=', id).where('status', 'in', ['open', 'in_progress']).execute();
  await logEvent(tx, tenantId, id, actor, { kind: 'refund', note: `Hoàn ${fmt(v.amountVnd)}: ${v.note}`, data: { amount: v.amountVnd } });
  await addTimeline(tx, tenantId, t.contact_id, 're_txn.refund', `Giao dịch ${t.code} hoàn ${fmt(v.amountVnd)} cho khách`, actor, id);
  await audit(tx, tenantId, actor, 're.txn_refund', 're_transactions', id, { paid: Number(t.paid_vnd) }, { paid: Number(t.paid_vnd) - v.amountVnd, amount: v.amountVnd });
  return getTransaction(tx, id, opts.access);
}

// ---------- Huỷ ----------

export const CancelTxnInput = z.object({
  outcome: z.enum(['forfeit', 'refund', 'release']),
  /** Số tiền hoàn cho khách khi outcome = refund (mặc định toàn bộ đã thu) */
  refundVnd: z.number().int().min(0).nullish(),
  reason: z.string({ error: 'Ghi lý do huỷ' }).trim().min(3, 'Ghi lý do huỷ').max(500),
});

/**
 * Chính sách: chưa cọc mà chưa thu tiền thì trả căn ngay. Booking còn trong hạn hoàn thì hoàn 100%, quá hạn thì mất booking.
 * Đã cọc thì mặc định mất cọc; mọi hoàn cọc và mọi lựa chọn khác chính sách cần người duyệt (quản lý).
 */
function cancelPolicy(t: TxnRow, v: z.infer<typeof CancelTxnInput>) {
  const phase = phaseOfTxn(t);
  const paid = Number(t.paid_vnd);
  if (phase === 'sold') throw invalid('Căn đã bàn giao, không huỷ giao dịch được; dùng chuyển nhượng nếu đổi người mua');
  if (v.outcome === 'release' && paid > 0) throw invalid(`Khách đã đóng ${fmt(paid)}; chọn hoàn tiền hoặc mất cọc`);
  if (v.outcome !== 'release' && paid === 0) throw invalid('Khách chưa đóng tiền; chọn "Trả căn"');
  const refund = v.outcome === 'refund' ? Math.min(v.refundVnd ?? paid, paid) : 0;
  if (v.outcome === 'refund' && refund <= 0) throw invalid('Nhập số tiền hoàn');
  let policy: 'release' | 'refund' | 'forfeit';
  if (paid === 0) policy = 'release';
  else if (phase === 'held') policy = t.booking_until && vnToday() <= t.booking_until ? 'refund' : 'forfeit';
  else policy = 'forfeit';
  const matches = v.outcome === policy && (v.outcome !== 'refund' || refund === paid);
  return { needsApproval: phase !== 'held' || !matches, refund, policy };
}

export async function cancelTransaction(tx: Tx, tenantId: string, id: string, raw: unknown, actor: Actor, opts: { access?: DataAccess; approver?: boolean } = {}) {
  const v = CancelTxnInput.parse(raw);
  const t = await lockTxn(tx, id, opts.access);
  if (t.status !== 'active') throw invalid(`Giao dịch ${t.code} ${TXN_STATUS_LABEL[t.status]?.toLowerCase()}`);
  const pol = cancelPolicy(t, v);
  if (pol.needsApproval && !opts.approver) {
    if (t.cancel_request) throw invalid('Đã có đề nghị huỷ đang chờ duyệt');
    const req = { outcome: v.outcome, refundVnd: pol.refund, reason: v.reason, requestedBy: actor.id, requestedAt: new Date().toISOString(), policy: pol.policy };
    await tx.updateTable('re_transactions').set({ cancel_request: json(req), updated_at: new Date() }).where('id', '=', id).execute();
    await logEvent(tx, tenantId, id, actor, { kind: 'cancel_requested', to: v.outcome, note: v.reason, data: req });
    const unit = await tx.selectFrom('products').select('name').where('id', '=', t.product_id).executeTakeFirst();
    const who = actor.type === 'user' ? (await tx.selectFrom('users').select('full_name').where('id', '=', actor.id).executeTakeFirst())?.full_name : null;
    await notifyUsers(tx, tenantId, (await approverIds(tx)).filter((u) => u !== actor.id), {
      title: `Duyệt huỷ giao dịch ${t.code} (${unit?.name ?? ''})`,
      body: `${who ?? 'Nhân viên'} đề nghị ${TXN_CANCEL_LABEL[v.outcome]!.toLowerCase()}${pol.refund ? ` ${fmt(pol.refund)}` : ''}: ${v.reason}`, link: `/projects/transactions?open=${id}`,
    });
    await audit(tx, tenantId, actor, 're.txn_cancel_request', 're_transactions', id, null, req);
    return getTransaction(tx, id, opts.access);
  }
  await executeCancel(tx, tenantId, t, { outcome: v.outcome, refund: pol.refund, reason: v.reason }, actor);
  return getTransaction(tx, id, opts.access);
}

async function executeCancel(tx: Tx, tenantId: string, t: TxnRow, c: { outcome: 'forfeit' | 'refund' | 'release'; refund: number; reason: string }, actor: Actor) {
  const unit = await tx.selectFrom('products').select(['id', 'name']).where('id', '=', t.product_id).executeTakeFirstOrThrow();
  if (t.stock_state === 'reserved') await unitStock(tx, tenantId, t, unit.id, unit.name, 'release', actor);
  if (t.hold_id) await endHoldForTxn(tx, tenantId, t.hold_id, t, 'released', actor, `Huỷ giao dịch ${t.code}: ${c.reason}`);
  const paid = Number(t.paid_vnd);
  const retained = c.outcome === 'release' ? 0 : paid - c.refund;
  if (retained > 0) {
    await tx.insertInto('re_txn_payments').values({
      tenant_id: tenantId, id: newId(), txn_id: t.id, kind: 'forfeit', purpose: 'other', amount_vnd: retained, method: 'other', paid_at: vnToday(), reference: null,
      note: `Khách mất ${fmt(retained)} khi huỷ: ${c.reason}`, recorded_by: actor.type === 'user' ? actor.id : null,
    }).execute();
  }
  await tx.updateTable('re_transactions').set({
    status: 'cancelled', cancel_outcome: c.outcome, cancel_reason: c.reason, cancelled_at: new Date(), cancel_request: null, stock_state: 'none', updated_at: new Date(),
  }).where('id', '=', t.id).execute();
  await tx.updateTable('products').set({ unit_status: null, updated_at: new Date() }).where('id', '=', unit.id).execute();
  if (c.refund > 0) {
    await tx.insertInto('tasks').values({
      tenant_id: tenantId, id: newId(), title: `Hoàn ${fmt(c.refund)} cho khách, giao dịch ${t.code} (${unit.name})`.slice(0, 200), contact_id: t.contact_id, assignee_id: t.owner_id,
      due_at: new Date(Date.now() + 2 * 24 * 3_600_000), status: 'open', created_by_type: 'system', source: 'system', priority: 'high', kind: 'txn_refund', ref_type: 're_transaction', ref_id: t.id,
    }).onConflict((oc) => oc.columns(['tenant_id', 'kind', 'ref_id']).doUpdateSet({ status: 'open' })).execute();
  }
  await logEvent(tx, tenantId, t.id, actor, { kind: 'cancel', from: t.milestone, to: c.outcome, note: c.reason, data: { refund: c.refund, retained } });
  await addTimeline(tx, tenantId, t.contact_id, 're_txn.cancelled', `Huỷ giao dịch ${t.code} căn ${unit.name}: ${TXN_CANCEL_LABEL[c.outcome]}${c.refund ? ` ${fmt(c.refund)}` : ''}${retained ? `, giữ lại ${fmt(retained)}` : ''} (${c.reason})`, actor, t.id);
  await audit(tx, tenantId, actor, 're.txn_cancel', 're_transactions', t.id, { status: 'active', milestone: t.milestone }, { status: 'cancelled', outcome: c.outcome, refund: c.refund, retained });
  if (t.owner_id && t.owner_id !== actor.id) await notifyUsers(tx, tenantId, [t.owner_id], { title: `Giao dịch ${t.code} đã huỷ`, body: `${TXN_CANCEL_LABEL[c.outcome]}: ${c.reason}`, link: `/projects/transactions?open=${t.id}` });
  await txnEvent(tx, tenantId, actor, t, 'cancelled', { outcome: c.outcome });
  await unitFreed(tx, tenantId, [unit.id]);
}

export const DecideCancelInput = z.object({ approve: z.boolean(), note: z.string().trim().max(500).nullish() })
  .refine((v) => v.approve || !!v.note, { message: 'Từ chối cần ghi lý do', path: ['note'] });

export async function decideTxnCancel(tx: Tx, tenantId: string, id: string, raw: unknown, actor: Actor, opts: { access?: DataAccess } = {}) {
  const v = DecideCancelInput.parse(raw);
  const t = await lockTxn(tx, id, opts.access);
  const req = t.cancel_request as { outcome: 'forfeit' | 'refund' | 'release'; refundVnd: number; reason: string; requestedBy: string } | null;
  if (!req || t.status !== 'active') throw invalid('Không có đề nghị huỷ đang chờ duyệt');
  if (v.approve) {
    await executeCancel(tx, tenantId, t, { outcome: req.outcome, refund: req.refundVnd, reason: `${req.reason}${v.note ? ` (duyệt: ${v.note})` : ''}` }, actor);
  } else {
    await tx.updateTable('re_transactions').set({ cancel_request: null, updated_at: new Date() }).where('id', '=', id).execute();
    await logEvent(tx, tenantId, id, actor, { kind: 'cancel_rejected', note: v.note ?? null, data: req });
    await audit(tx, tenantId, actor, 're.txn_cancel_reject', 're_transactions', id, req, { note: v.note });
  }
  if (req.requestedBy && req.requestedBy !== actor.id) {
    await notifyUsers(tx, tenantId, [req.requestedBy], { title: `Đề nghị huỷ giao dịch ${t.code} ${v.approve ? 'đã được duyệt' : 'bị từ chối'}`, body: v.note ?? undefined, link: `/projects/transactions?open=${id}` });
  }
  return getTransaction(tx, id, opts.access);
}

// ---------- Đổi căn ----------

export const ChangeUnitInput = z.object({
  productId: z.string({ error: 'Chọn căn mới' }).uuid('Chọn căn mới'),
  priceSheetId: z.string().uuid().nullish(),
  reason: z.string({ error: 'Ghi lý do đổi căn' }).trim().min(3, 'Ghi lý do đổi căn').max(500),
});

/** Đổi căn: giữ tiền khách đã đóng, tính lại giá theo căn mới (hoặc phiếu tính giá của căn mới), ghi chênh lệch. */
export async function changeTxnUnit(tx: Tx, tenantId: string, id: string, raw: unknown, actor: Actor, opts: { access?: DataAccess; approver?: boolean; unlimited?: boolean } = {}) {
  const v = ChangeUnitInput.parse(raw);
  const t = await lockTxn(tx, id, opts.access);
  if (t.status !== 'active') throw invalid('Chỉ đổi căn được khi giao dịch đang chạy');
  if (t.cancel_request) throw invalid('Giao dịch đang chờ duyệt huỷ');
  const phase = phaseOfTxn(t);
  if (phase === 'sold') throw invalid('Căn đã bàn giao, không đổi căn được');
  if (phase === 'deposited' && !opts.approver) throw new DomainError('forbidden', 'Giao dịch đã cọc: đổi căn cần quản lý (quyền duyệt giao dịch căn) thực hiện');
  if (v.productId === t.product_id) throw invalid('Chọn căn khác căn hiện tại');
  const old = await tx.selectFrom('products').select(['id', 'name']).where('id', '=', t.product_id).executeTakeFirstOrThrow();
  const nu = await tx.selectFrom('products').select(['id', 'name', 'project_id', 'track_stock', 'active']).where('id', '=', v.productId).forUpdate().executeTakeFirst();
  if (!nu) throw notFound('căn mới');
  if (!nu.project_id) throw invalid(`${nu.name} chưa gắn dự án`);
  if (!nu.track_stock || !nu.active) throw invalid(`${nu.name} không còn bán`);
  await assertSellable(tx, [nu.id]);
  const hold = await tx.selectFrom('unit_holds').selectAll().where('product_id', '=', nu.id).where('status', '=', 'active').executeTakeFirst();
  if (hold && hold.contact_id !== t.contact_id) throw invalid(`${nu.name} đang được giữ chỗ cho khách khác`);
  const cfg = await projectTxnConfig(tx, nu.project_id);
  const price = await pricing(tx, nu.id, t.contact_id, v.priceSheetId, cfg, opts.access);
  // Căn cũ: nhả tồn hoặc kết thúc giữ chỗ
  if (t.stock_state === 'reserved') await unitStock(tx, tenantId, t, old.id, old.name, 'release', actor);
  if (t.hold_id) await endHoldForTxn(tx, tenantId, t.hold_id, t, 'released', actor, `Đổi sang căn ${nu.name}`);
  await tx.updateTable('products').set({ unit_status: null, updated_at: new Date() }).where('id', '=', old.id).execute();
  // Căn mới
  let holdId: string | null = null, branchId: string | null = null;
  if (phase === 'held') {
    if (hold) { holdId = hold.id; await tx.updateTable('unit_holds').set({ txn_id: t.id }).where('id', '=', hold.id).execute(); }
    else holdId = (await holdUnit(tx, tenantId, { productId: nu.id, contactId: t.contact_id, note: `Giao dịch ${t.code} (đổi căn)` }, actor, { access: opts.access, unlimited: true, txnId: t.id, skipLimit: true })).id;
    if (t.booking_until) await setHoldExpiry(tx, tenantId, holdId, endOfVnDay(t.booking_until));
  } else {
    if (!hold) await claimQueueTurn(tx, tenantId, nu.id, t.contact_id);
    if (hold) await endHoldForTxn(tx, tenantId, hold.id, t, 'converted', actor);
    branchId = await unitStock(tx, tenantId, { code: t.code }, nu.id, nu.name, 'reserve', actor);
  }
  const oldTotal = Number(t.total_vnd);
  await tx.updateTable('re_transactions').set({
    product_id: nu.id, project_id: nu.project_id, price_sheet_id: v.priceSheetId ?? null, price_vnd: price.price, discount_vnd: price.discount, total_vnd: price.total,
    deposit_vnd: price.deposit, hold_id: holdId, stock_branch_id: branchId, updated_at: new Date(),
  }).where('id', '=', id).execute();
  await applyUnitStatus(tx, nu.id, milestoneOf(t));
  const diff = price.total - oldTotal;
  const data = { fromProductId: old.id, fromName: old.name, toProductId: nu.id, toName: nu.name, oldTotal, newTotal: price.total, diff, paid: Number(t.paid_vnd) };
  await logEvent(tx, tenantId, id, actor, { kind: 'change_unit', from: old.name, to: nu.name, note: v.reason, data });
  const diffText = diff === 0 ? 'giá không đổi' : diff > 0 ? `khách đóng thêm ${fmt(diff)}` : `giảm ${fmt(-diff)}`;
  await addTimeline(tx, tenantId, t.contact_id, 're_txn.change_unit', `Giao dịch ${t.code} đổi căn ${old.name} → ${nu.name}: ${diffText}, giữ ${fmt(Number(t.paid_vnd))} đã đóng`, actor, id);
  await audit(tx, tenantId, actor, 're.txn_change_unit', 're_transactions', id, { productId: old.id, total: oldTotal }, { productId: nu.id, total: price.total, reason: v.reason });
  await txnEvent(tx, tenantId, actor, { ...t, product_id: nu.id }, 'unit_changed', { fromProductId: old.id });
  await unitFreed(tx, tenantId, [old.id]);
  return getTransaction(tx, id, opts.access);
}

// ---------- Chuyển nhượng ----------

export const TransferTxnInput = z.object({
  contactId: z.string({ error: 'Chọn người nhận chuyển nhượng' }).uuid('Chọn người nhận chuyển nhượng'),
  coOwners: z.array(CoOwner).max(5).default([]),
  feeVnd: z.number().int().min(0).max(100_000_000_000).default(0),
  note: z.string({ error: 'Ghi nội dung chuyển nhượng' }).trim().min(3, 'Ghi nội dung chuyển nhượng').max(1000),
});

/** Chuyển nhượng: đổi người mua, giữ toàn bộ lịch sử, tiền đã đóng, giấy tờ. Chỉ người duyệt thực hiện. */
export async function transferTransaction(tx: Tx, tenantId: string, id: string, raw: unknown, actor: Actor, opts: { access?: DataAccess } = {}) {
  const v = TransferTxnInput.parse(raw);
  const t = await lockTxn(tx, id, opts.access);
  if (t.status === 'cancelled') throw invalid('Giao dịch đã huỷ');
  if (v.contactId === t.contact_id) throw invalid('Người nhận chuyển nhượng phải khác người mua hiện tại');
  const to = await tx.selectFrom('contacts').select(['id', 'full_name']).where('id', '=', v.contactId).where('deleted_at', 'is', null).where(contactScope(opts.access)).executeTakeFirst();
  if (!to) throw notFound('khách nhận chuyển nhượng');
  const from = await tx.selectFrom('contacts').select(['id', 'full_name']).where('id', '=', t.contact_id).executeTakeFirst();
  const unit = await tx.selectFrom('products').select('name').where('id', '=', t.product_id).executeTakeFirstOrThrow();
  await tx.updateTable('re_transactions').set({ contact_id: to.id, co_owners: json(v.coOwners), deal_id: null, updated_at: new Date() }).where('id', '=', id).execute();
  if (t.hold_id) await tx.updateTable('unit_holds').set({ contact_id: to.id }).where('id', '=', t.hold_id).where('status', '=', 'active').execute();
  if (v.feeVnd > 0) {
    await tx.insertInto('re_txn_payments').values({
      tenant_id: tenantId, id: newId(), txn_id: id, kind: 'payment', purpose: 'transfer_fee', amount_vnd: v.feeVnd, method: 'transfer', paid_at: vnToday(), reference: null,
      note: `Phí chuyển nhượng từ ${from?.full_name ?? ''} sang ${to.full_name}`, recorded_by: actor.type === 'user' ? actor.id : null,
    }).execute();
  }
  const data = { fromContactId: t.contact_id, fromName: from?.full_name ?? null, toContactId: to.id, toName: to.full_name, feeVnd: v.feeVnd, oldCoOwners: t.co_owners };
  await logEvent(tx, tenantId, id, actor, { kind: 'transfer', from: from?.full_name ?? null, to: to.full_name, note: v.note, data });
  await addTimeline(tx, tenantId, t.contact_id, 're_txn.transferred_out', `Chuyển nhượng giao dịch ${t.code} căn ${unit.name} cho ${to.full_name}`, actor, id);
  await addTimeline(tx, tenantId, to.id, 're_txn.transferred_in', `Nhận chuyển nhượng giao dịch ${t.code} căn ${unit.name} từ ${from?.full_name ?? ''}`, actor, id);
  await audit(tx, tenantId, actor, 're.txn_transfer', 're_transactions', id, { contactId: t.contact_id }, { contactId: to.id, feeVnd: v.feeVnd });
  await txnEvent(tx, tenantId, actor, { ...t, contact_id: to.id }, 'transferred', { fromContactId: t.contact_id });
  return getTransaction(tx, id, opts.access);
}

// ---------- Sửa thông tin ----------

export const UpdateTxnInput = z.object({
  coOwners: z.array(CoOwner).max(5).optional(),
  note: z.string().trim().max(1000).nullish(),
  custom: z.record(z.string(), z.unknown()).optional(),
  ownerId: z.string().uuid().nullish(),
  bookingVnd: z.number().int().min(0).max(100_000_000_000).optional(),
  depositVnd: z.number().int().min(0).max(100_000_000_000).optional(),
});

export async function updateTransaction(tx: Tx, tenantId: string, id: string, raw: unknown, actor: Actor, opts: { access?: DataAccess; approver?: boolean } = {}) {
  const v = UpdateTxnInput.parse(raw);
  const t = await lockTxn(tx, id, opts.access);
  if (t.status === 'cancelled') throw invalid('Giao dịch đã huỷ, không sửa được');
  if ((v.ownerId !== undefined || v.bookingVnd !== undefined || v.depositVnd !== undefined) && !opts.approver) {
    throw new DomainError('forbidden', 'Đổi người phụ trách hoặc số tiền booking, cọc cần quyền duyệt giao dịch căn');
  }
  const set: Record<string, unknown> = { updated_at: new Date() };
  if (v.coOwners) set.co_owners = json(v.coOwners);
  if (v.note !== undefined) set.note = v.note ?? null;
  if (v.ownerId !== undefined) set.owner_id = v.ownerId ?? null;
  if (v.bookingVnd !== undefined) set.booking_vnd = v.bookingVnd;
  if (v.depositVnd !== undefined) set.deposit_vnd = v.depositVnd;
  if (v.custom) set.custom = json(await resolveCustom(tx, 'transaction', v.custom, (t.custom ?? {}) as Record<string, unknown>, { access: opts.access }));
  await tx.updateTable('re_transactions').set(set).where('id', '=', id).execute();
  const before = { ownerId: t.owner_id, bookingVnd: Number(t.booking_vnd), depositVnd: Number(t.deposit_vnd) };
  await audit(tx, tenantId, actor, 're.txn_update', 're_transactions', id, before, { ...v, custom: v.custom ? '(trường tùy chỉnh)' : undefined });
  if (v.ownerId && v.ownerId !== t.owner_id) {
    await logEvent(tx, tenantId, id, actor, { kind: 'owner', data: { from: t.owner_id, to: v.ownerId } });
    if (v.ownerId !== actor.id) await notifyUsers(tx, tenantId, [v.ownerId], { title: `Bạn phụ trách giao dịch ${t.code}`, link: `/projects/transactions?open=${id}` });
  }
  return getTransaction(tx, id, opts.access);
}

// ---------- Xem ----------

export const TxnFilter = z.object({
  projectId: z.string().uuid().optional(),
  productId: z.string().uuid().optional(),
  contactId: z.string().uuid().optional(),
  milestone: z.string().max(40).optional(),
  status: z.enum(['active', 'completed', 'cancelled', 'cancel_pending', 'all']).default('active'),
  mine: z.enum(['true', 'false']).optional(),
  q: z.string().trim().max(100).optional(),
});

export async function listTransactions(tx: Tx, raw: unknown, access?: DataAccess) {
  const f = TxnFilter.parse(raw ?? {});
  let q = tx.selectFrom('re_transactions as t').innerJoin('products as p', 'p.id', 't.product_id').innerJoin('contacts as c', 'c.id', 't.contact_id')
    .leftJoin('re_projects as pj', 'pj.id', 't.project_id').leftJoin('users as u', 'u.id', 't.owner_id')
    .select(['t.id', 't.code', 't.project_id', 'pj.name as project_name', 't.product_id', 'p.name as unit_name', 'p.sku', 't.contact_id', 'c.full_name as contact_name', 'c.phone as contact_phone',
      't.owner_id', 'u.full_name as owner_name', 't.milestone', 't.milestones', 't.milestone_at', 't.status', 't.total_vnd', 't.paid_vnd', 't.booking_until', 't.cancel_request',
      't.cancel_outcome', 't.created_at', 't.updated_at'])
    .where(txnScope(access)).orderBy('t.updated_at', 'desc').limit(500);
  if (f.status === 'cancel_pending') q = q.where('t.status', '=', 'active').where('t.cancel_request', 'is not', null);
  else if (f.status !== 'all') q = q.where('t.status', '=', f.status);
  if (f.projectId) q = q.where('t.project_id', '=', f.projectId);
  if (f.productId) q = q.where('t.product_id', '=', f.productId);
  if (f.contactId) q = q.where('t.contact_id', '=', f.contactId);
  if (f.milestone) q = q.where('t.milestone', '=', f.milestone);
  if (f.mine === 'true' && access) q = q.where('t.owner_id', '=', access.userId);
  if (f.q) {
    const like = `%${f.q.replace(/[%_\\]/g, (m) => `\\${m}`)}%`;
    q = q.where((eb) => eb.or([eb('t.code', 'ilike', like), eb('p.name', 'ilike', like), eb('p.sku', 'ilike', like), eb('c.full_name', 'ilike', like), eb('c.phone', 'ilike', like)]));
  }
  const rows = await q.execute();
  return rows.map((r) => {
    const list = (r.milestones as TxnMilestoneDef[]) ?? [];
    const idx = list.findIndex((m) => m.key === r.milestone);
    const { milestones: _m, ...rest } = r;
    return {
      ...rest, total_vnd: Number(r.total_vnd), paid_vnd: Number(r.paid_vnd), milestone_label: list[idx]?.label ?? r.milestone, milestone_index: idx + 1, milestone_count: list.length,
      phase: list[idx]?.phase ?? 'held', cancel_pending: !!r.cancel_request,
    };
  });
}

/** Mốc dùng để lọc: gộp mốc của các giao dịch đang có và mốc mặc định */
export async function txnMilestoneOptions(tx: Tx) {
  const cfg = (await getCommerceSettings(tx)).reTxn;
  return cfg.milestones.map((m) => ({ key: m.key, label: m.label, phase: m.phase }));
}

export async function getTransaction(tx: Tx, id: string, access?: DataAccess) {
  const t = await tx.selectFrom('re_transactions as t').innerJoin('products as p', 'p.id', 't.product_id').innerJoin('contacts as c', 'c.id', 't.contact_id')
    .leftJoin('re_projects as pj', 'pj.id', 't.project_id').leftJoin('users as u', 'u.id', 't.owner_id').leftJoin('re_blocks as b', 'b.id', 'p.block_id')
    .selectAll('t').select(['p.name as unit_name', 'p.sku', 'p.floor', 'b.name as block_name', 'p.price_vnd as unit_price_vnd', 'pj.name as project_name', 'pj.developer',
      'c.full_name as contact_name', 'c.phone as contact_phone', 'c.email as contact_email', 'u.full_name as owner_name'])
    .where('t.id', '=', id).where(txnScope(access)).executeTakeFirst();
  if (!t) throw notFound('giao dịch');
  const list = milestonesOf(t);
  const curIdx = list.findIndex((m) => m.key === t.milestone);
  const docs = await tx.selectFrom('re_txn_documents as d').innerJoin('attachments as a', 'a.id', 'd.attachment_id').leftJoin('users as u', 'u.id', 'd.uploaded_by')
    .select(['d.id', 'd.milestone', 'd.doc_key', 'd.attachment_id', 'd.note', 'd.uploaded_by', 'u.full_name as uploaded_by_name', 'd.created_at', 'a.file_name', 'a.content_type', 'a.size_bytes'])
    .where('d.txn_id', '=', id).where('a.deleted_at', 'is', null).orderBy('d.created_at').execute();
  const paid = Number(t.paid_vnd);
  const milestones = list.map((m, i) => {
    const mine = docs.filter((d) => d.milestone === m.key);
    const items = [...m.docs.map((d) => ({ ...d, files: mine.filter((x) => x.doc_key === d.key) })), ...(mine.some((x) => x.doc_key === DOC_OTHER) ? [{ key: DOC_OTHER, label: 'Giấy tờ khác', required: false, files: mine.filter((x) => x.doc_key === DOC_OTHER) }] : [])];
    const need = m.money === 'booking' ? Number(t.booking_vnd) : m.money === 'deposit' ? Number(t.deposit_vnd) : 0;
    return {
      ...m, index: i + 1, state: i < curIdx ? 'done' : i === curIdx ? 'current' : 'todo', phaseLabel: TXN_PHASE_LABEL[m.phase],
      docs: items, missingDocs: items.filter((d) => d.required && !d.files.length).map((d) => d.label),
      moneyNeed: need, moneyShort: Math.max(need - paid, 0),
    };
  });
  const events = await tx.selectFrom('re_txn_events as e').leftJoin('users as u', (j) => j.on(sql`u.id::text`, '=', sql.ref('e.actor_id')))
    .select(['e.id', 'e.kind', 'e.from_value', 'e.to_value', 'e.note', 'e.data', 'e.actor_type', 'e.actor_id', 'u.full_name as actor_name', 'e.created_at'])
    .where('e.txn_id', '=', id).orderBy('e.created_at', 'desc').limit(300).execute();
  const payments = await tx.selectFrom('re_txn_payments as x').leftJoin('users as u', 'u.id', 'x.recorded_by')
    .select(['x.id', 'x.kind', 'x.purpose', 'x.amount_vnd', 'x.method', 'x.paid_at', 'x.reference', 'x.note', 'u.full_name as recorded_by_name', 'x.created_at'])
    .where('x.txn_id', '=', id).orderBy('x.paid_at', 'desc').orderBy('x.created_at', 'desc').execute();
  const hold = t.hold_id ? await tx.selectFrom('unit_holds').select(['id', 'status', 'expires_at']).where('id', '=', t.hold_id).executeTakeFirst() : null;
  const sheet = t.price_sheet_id ? await tx.selectFrom('re_price_sheets').select(['id', 'code', 'snapshot', 'status', 'valid_until']).where('id', '=', t.price_sheet_id).executeTakeFirst() : null;
  const redact = await customRedactor(tx, 'transaction', access);
  const cfg = await projectTxnConfig(tx, t.project_id);
  const forfeited = payments.filter((x) => x.kind === 'forfeit').reduce((a, x) => a + Number(x.amount_vnd), 0);
  return {
    ...redact(t as Record<string, unknown>) as typeof t,
    price_vnd: Number(t.price_vnd), discount_vnd: Number(t.discount_vnd), total_vnd: Number(t.total_vnd), booking_vnd: Number(t.booking_vnd), deposit_vnd: Number(t.deposit_vnd),
    paid_vnd: paid, forfeited_vnd: forfeited, remaining_vnd: Math.max(Number(t.total_vnd) - paid, 0), unit_price_vnd: Number(t.unit_price_vnd),
    milestones, milestone_label: list[curIdx]?.label ?? t.milestone, phase: list[curIdx]?.phase ?? 'held',
    events: events.map((e) => ({ ...e, actor_name: e.actor_name ?? (e.actor_type === 'system' ? 'Hệ thống' : null) })),
    payments: payments.map((x) => ({ ...x, amount_vnd: Number(x.amount_vnd) })),
    hold, price_sheet: sheet ? { id: sheet.id, code: sheet.code, status: sheet.status, valid_until: sheet.valid_until, schedule: (sheet.snapshot as any)?.calc?.schedule ?? [], plan: (sheet.snapshot as any)?.plan ?? null, maintenanceVnd: (sheet.snapshot as any)?.calc?.maintenanceVnd ?? 0 } : null,
    policy: { bookingRefundDays: cfg.bookingRefundDays, bookingRefundable: !!t.booking_until && vnToday() <= t.booking_until },
  };
}

// ---------- Cấu hình theo dự án ----------

export async function getProjectTxnConfig(tx: Tx, projectId: string) {
  const p = await tx.selectFrom('re_projects').select(['id', 'txn_config']).where('id', '=', projectId).executeTakeFirst();
  if (!p) throw notFound('dự án');
  const effective = await projectTxnConfig(tx, projectId);
  const statuses = (await getCommerceSettings(tx)).unitStatuses;
  return { custom: !!p.txn_config, config: effective, storeDefault: (await getCommerceSettings(tx)).reTxn, unitStatuses: statuses };
}

/** Lưu cấu hình riêng của dự án (null = dùng mặc định cửa hàng). Giao dịch đang chạy giữ bản chụp mốc cũ. */
export async function saveProjectTxnConfig(tx: Tx, tenantId: string, projectId: string, raw: unknown, actor: Actor) {
  const p = await tx.selectFrom('re_projects').select(['id', 'txn_config']).where('id', '=', projectId).executeTakeFirst();
  if (!p) throw notFound('dự án');
  let value: unknown = null;
  if (raw !== null && raw !== undefined && !(typeof raw === 'object' && (raw as any).useDefault)) {
    const base = (await getCommerceSettings(tx)).reTxn;
    const parsed = ReTxnSettings.parse({ ...base, ...(raw as object) });
    normalizeMilestones(parsed.milestones);
    value = parsed;
  }
  await tx.updateTable('re_projects').set({ txn_config: value === null ? null : json(value), updated_at: new Date() }).where('id', '=', projectId).execute();
  await audit(tx, tenantId, actor, 'project.txn_config', 're_projects', projectId, p.txn_config ?? null, value);
  return getProjectTxnConfig(tx, projectId);
}
