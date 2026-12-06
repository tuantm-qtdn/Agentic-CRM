import { createEvent, Topics, type Actor } from '@crm/contracts';
import { newId, sql, type Tx } from '@crm/db';
import { enqueue } from '@crm/kafka';
import { z } from 'zod';
import { audit } from './audit';
import { createOrder } from './orders';
import { addTimeline } from './contacts';
import { assertStageFields, carryCustom, checkCustomFilter, customRedactor, customWhere, CustomFilter, resolveCustom, type CustomEntity, trustedWrite } from './custom-fields';
import { DomainError, invalid, notFound } from './errors';
import { json } from './json';
import { getSalesSettings } from './leads';
import { checkQuantity, getCommerceSettings } from './products';
import { contactScope, type DataAccess } from './scope';

// ---------- M3 bước 2: pipeline và cơ hội (LP-07 đến LP-09, L01, L03, L04, L06) ----------

const uuid = z.string().uuid();
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Ngày dạng YYYY-MM-DD');
/** Cột Thắng/Thua trên Kanban chỉ hiện cơ hội chốt trong số ngày này. */
const CLOSED_VISIBLE_DAYS = 30;

/** Q5: pipeline mặc định cho cửa hàng mới. */
export const DEFAULT_STAGES: { name: string; probability: number; kind: 'open' | 'won' | 'lost'; rotDays?: number }[] = [
  { name: 'Mới', probability: 10, kind: 'open', rotDays: 7 }, { name: 'Đã tư vấn', probability: 30, kind: 'open', rotDays: 7 },
  { name: 'Đã báo giá', probability: 50, kind: 'open', rotDays: 10 }, { name: 'Đàm phán', probability: 70, kind: 'open', rotDays: 14 },
  { name: 'Thắng', probability: 100, kind: 'won' }, { name: 'Thua', probability: 0, kind: 'lost' },
];
export async function seedDefaultPipeline(tx: Tx, tenantId: string, name = 'Bán hàng') {
  const pipelineId = newId();
  await tx.insertInto('pipelines').values({ tenant_id: tenantId, id: pipelineId, name, position: 0 }).execute();
  await tx.insertInto('pipeline_stages').values(DEFAULT_STAGES.map((s, i) => ({
    tenant_id: tenantId, id: newId(), pipeline_id: pipelineId, name: s.name, position: i, probability: s.probability, rot_days: s.rotDays ?? null,
    is_won: s.kind === 'won', is_lost: s.kind === 'lost',
  }))).execute();
  return pipelineId;
}

// ---------- Phạm vi dữ liệu (L02) ----------

/** Sale thấy cơ hội mình phụ trách (hoặc của khách mình phụ trách); trưởng nhóm thấy của nhóm; quản lý thấy cả chi nhánh. */
export function dealScope(a: DataAccess | undefined) {
  return (eb: any) => {
    if (!a || a.scope === 'all') return eb.lit(true);
    const own = a.scope === 'branch' && a.branchId ? eb('deals.branch_id', '=', a.branchId)
      : a.scope === 'team' && a.teamId ? eb('deals.owner_id', 'in', eb.selectFrom('users').select('users.id').where('users.team_id', '=', a.teamId))
        : eb('deals.owner_id', '=', a.userId);
    return eb.or([own, contactScope(a)(eb)]);
  };
}
async function scopedDeal(tx: Tx, id: string, access?: DataAccess, lock = false) {
  let q = tx.selectFrom('deals').innerJoin('contacts', 'contacts.id', 'deals.contact_id').selectAll('deals').where('deals.id', '=', id).where(dealScope(access));
  if (lock) q = q.forUpdate();
  const d = await q.executeTakeFirst();
  if (!d) throw notFound('cơ hội');
  return d;
}

// ---------- Pipeline và giai đoạn (LP-07) ----------

export const StageInput = z.object({
  id: uuid.optional(),
  name: z.string().trim().min(1, 'Nhập tên giai đoạn').max(60),
  probability: z.number().int().min(0).max(100),
  rotDays: z.number().int().min(1).max(365).nullish(),
  kind: z.enum(['open', 'won', 'lost']).default('open'),
});
export const PipelineInput = z.object({
  name: z.string().trim().min(2, 'Nhập tên từ 2 ký tự').max(80),
  active: z.boolean().default(true),
  stages: z.array(StageInput).min(3, 'Cần ít nhất 1 giai đoạn đang xử lý, 1 Thắng, 1 Thua').max(15),
}).superRefine((p, ctx) => {
  const n = (k: string) => p.stages.filter((s) => s.kind === k).length;
  if (n('won') !== 1) ctx.addIssue({ code: 'custom', path: ['stages'], message: 'Cần đúng một giai đoạn Thắng' });
  if (n('lost') !== 1) ctx.addIssue({ code: 'custom', path: ['stages'], message: 'Cần đúng một giai đoạn Thua' });
  if (n('open') < 1) ctx.addIssue({ code: 'custom', path: ['stages'], message: 'Cần ít nhất một giai đoạn đang xử lý' });
  const names = p.stages.map((s) => s.name.toLowerCase());
  if (new Set(names).size !== names.length) ctx.addIssue({ code: 'custom', path: ['stages'], message: 'Tên giai đoạn bị trùng' });
});

const kindOf = (s: { is_won: boolean; is_lost: boolean }) => (s.is_won ? 'won' : s.is_lost ? 'lost' : 'open') as 'open' | 'won' | 'lost';

export async function listPipelines(tx: Tx, includeInactive = false) {
  let q = tx.selectFrom('pipelines').selectAll().orderBy('position').orderBy('created_at');
  if (!includeInactive) q = q.where('active', '=', true);
  const pipelines = await q.execute();
  if (!pipelines.length) return [];
  const [stages, counts, limit] = await Promise.all([
    tx.selectFrom('pipeline_stages').selectAll().where('pipeline_id', 'in', pipelines.map((p) => p.id)).orderBy('position').execute(),
    tx.selectFrom('deals').select(['stage_id', sql<string>`count(*)`.as('n')]).where('pipeline_id', 'in', pipelines.map((p) => p.id)).groupBy('stage_id').execute(),
    tx.selectFrom('tenants').select('pipeline_max').executeTakeFirst(),
  ]);
  const n = new Map(counts.map((c) => [c.stage_id, Number(c.n)]));
  return pipelines.map((p) => ({
    id: p.id, name: p.name, active: p.active, position: p.position, maxPipelines: limit?.pipeline_max ?? null,
    stages: stages.filter((s) => s.pipeline_id === p.id).map((s) => ({ id: s.id, name: s.name, position: s.position, probability: s.probability, rot_days: s.rot_days, kind: kindOf(s), deal_count: n.get(s.id) ?? 0 })),
  }));
}

/** Thêm hoặc sửa pipeline cùng danh sách giai đoạn theo thứ tự. Giai đoạn còn cơ hội thì không xóa, không đổi loại. */
export async function savePipeline(tx: Tx, tenantId: string, id: string | null, input: z.infer<typeof PipelineInput>, actor: Actor) {
  // Thứ tự hiển thị: các giai đoạn đang xử lý theo thứ tự nhập, rồi Thắng, rồi Thua
  const ordered = [...input.stages.filter((s) => s.kind === 'open'), ...input.stages.filter((s) => s.kind === 'won'), ...input.stages.filter((s) => s.kind === 'lost')];
  const limit = (await tx.selectFrom('tenants').select('pipeline_max').executeTakeFirst())?.pipeline_max ?? null;
  const activeCount = async () => Number((await tx.selectFrom('pipelines').select(sql<string>`count(*)`.as('n')).where('active', '=', true).$if(!!id, (q) => q.where('id', '<>', id!)).executeTakeFirst())?.n ?? 0);
  if (input.active && limit != null && (await activeCount()) >= limit) throw new DomainError('conflict', `Gói hiện tại cho dùng tối đa ${limit} pipeline`);
  let before: unknown = null;
  if (id) {
    const cur = await tx.selectFrom('pipelines').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
    if (!cur) throw notFound('pipeline');
    if (!input.active && cur.active && (await activeCount()) === 0) throw invalid('Cửa hàng cần ít nhất một pipeline đang dùng');
    const old = await tx.selectFrom('pipeline_stages').selectAll().where('pipeline_id', '=', id).execute();
    before = { name: cur.name, active: cur.active, stages: old.map((s) => ({ name: s.name, probability: s.probability, kind: kindOf(s) })) };
    const counts = new Map((await tx.selectFrom('deals').select(['stage_id', sql<string>`count(*)`.as('n')]).where('pipeline_id', '=', id).groupBy('stage_id').execute()).map((c) => [c.stage_id, Number(c.n)]));
    for (const s of ordered) if (s.id && !old.some((o) => o.id === s.id)) throw invalid(`Giai đoạn "${s.name}" không thuộc pipeline này`);
    for (const o of old) {
      const next = ordered.find((s) => s.id === o.id);
      const n = counts.get(o.id) ?? 0;
      if (!next && n) throw invalid(`Giai đoạn "${o.name}" còn ${n} cơ hội, hãy chuyển sang giai đoạn khác trước khi xóa`);
      if (next && n && next.kind !== kindOf(o)) throw invalid(`Giai đoạn "${o.name}" còn ${n} cơ hội, không đổi được loại giai đoạn`);
    }
    await tx.updateTable('pipelines').set({ name: input.name, active: input.active }).where('id', '=', id).execute();
    const removed = old.filter((o) => !ordered.some((s) => s.id === o.id)).map((o) => o.id);
    if (removed.length) await tx.deleteFrom('pipeline_stages').where('id', 'in', removed).execute();
  } else {
    id = newId();
    const pos = Number((await tx.selectFrom('pipelines').select(sql<string>`coalesce(max(position), -1)`.as('m')).executeTakeFirst())?.m ?? -1) + 1;
    await tx.insertInto('pipelines').values({ tenant_id: tenantId, id, name: input.name, active: input.active, position: pos }).execute();
  }
  for (const [i, s] of ordered.entries()) {
    const values = { name: s.name, position: i, probability: s.kind === 'won' ? 100 : s.kind === 'lost' ? 0 : s.probability, rot_days: s.kind === 'open' ? s.rotDays ?? null : null, is_won: s.kind === 'won', is_lost: s.kind === 'lost' };
    if (s.id) await tx.updateTable('pipeline_stages').set(values).where('id', '=', s.id).execute();
    else await tx.insertInto('pipeline_stages').values({ tenant_id: tenantId, id: newId(), pipeline_id: id, ...values }).execute();
  }
  await audit(tx, tenantId, actor, before ? 'pipeline.update' : 'pipeline.create', 'pipelines', id, before, { name: input.name, active: input.active, stages: ordered.map((s) => ({ name: s.name, probability: s.probability, kind: s.kind })) });
  return (await listPipelines(tx, true)).find((p) => p.id === id)!;
}

/** Xóa pipeline chưa có cơ hội nào; có cơ hội thì chỉ ẩn được. */
export async function deletePipeline(tx: Tx, tenantId: string, id: string, actor: Actor) {
  const p = await tx.selectFrom('pipelines').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
  if (!p) throw notFound('pipeline');
  if (await tx.selectFrom('deals').select('id').where('pipeline_id', '=', id).executeTakeFirst()) throw invalid('Pipeline đã có cơ hội, chỉ ẩn được (tắt "Đang dùng")');
  const others = await tx.selectFrom('pipelines').select('id').where('active', '=', true).where('id', '<>', id).executeTakeFirst();
  if (!others) throw invalid('Cửa hàng cần ít nhất một pipeline đang dùng');
  await tx.deleteFrom('pipeline_stages').where('pipeline_id', '=', id).execute();
  await tx.deleteFrom('pipelines').where('id', '=', id).execute();
  await audit(tx, tenantId, actor, 'pipeline.delete', 'pipelines', id, { name: p.name }, null);
  return { ok: true as const };
}

// ---------- Cơ hội (LP-08) ----------

export const CreateDealInput = z.object({
  title: z.string().trim().min(1, 'Nhập tên cơ hội').max(200),
  contactId: uuid,
  pipelineId: uuid,
  amountVnd: z.number().int().nonnegative().max(1e15).default(0),
  expectedCloseDate: isoDate.optional(),
  ownerId: uuid.optional(),
  note: z.string().trim().max(2000).optional(),
  custom: z.record(z.string(), z.unknown()).optional(),
});

export async function createDeal(tx: Tx, tenantId: string, input: z.input<typeof CreateDealInput>, actor: Actor, opts: {
  ownerId?: string | null; leadId?: string | null; branchId?: string | null; note?: string | null; access?: DataAccess;
  /** Chép trường cùng mã từ lead (A4) */
  carryFrom?: { entity: CustomEntity; custom: unknown };
} = {}) {
  const v = CreateDealInput.parse(input);
  const pipeline = await tx.selectFrom('pipelines').select(['id', 'active']).where('id', '=', v.pipelineId).executeTakeFirst();
  if (!pipeline) throw notFound('pipeline');
  if (!pipeline.active) throw invalid('Pipeline đã ẩn');
  const first = await tx.selectFrom('pipeline_stages').select(['id']).where('pipeline_id', '=', v.pipelineId).where('is_won', '=', false).where('is_lost', '=', false).orderBy('position').executeTakeFirst();
  if (!first) throw notFound('giai đoạn đầu của pipeline');
  const contact = await tx.selectFrom('contacts').select(['id', 'branch_id']).where('id', '=', v.contactId).executeTakeFirst();
  if (!contact) throw notFound('khách hàng');
  const ownerId = v.ownerId ?? (opts.ownerId !== undefined ? opts.ownerId : actor.type === 'user' ? actor.id : null);
  const branchId = opts.branchId ?? (ownerId ? (await tx.selectFrom('users').select('branch_id').where('id', '=', ownerId).executeTakeFirst())?.branch_id : null) ?? contact.branch_id ?? null;
  let custom = await resolveCustom(tx, 'deal', v.custom, {}, { creating: true, checkRequired: !!opts.access && actor.type === 'user' && !opts.carryFrom, access: opts.access, trusted: trustedWrite(actor, opts.access) });
  if (opts.carryFrom) custom = await carryCustom(tx, opts.carryFrom.entity, 'deal', opts.carryFrom.custom, custom);
  if (opts.access && actor.type === 'user') await assertStageFields(tx, 'deal', custom, first.id, { pipelineId: v.pipelineId });
  const deal = await tx.insertInto('deals').values({
    custom: json(custom),
    tenant_id: tenantId, id: newId(), title: v.title, contact_id: v.contactId, pipeline_id: v.pipelineId, stage_id: first.id, amount_vnd: String(v.amountVnd),
    owner_id: ownerId, lost_reason: null, expected_close_date: v.expectedCloseDate ?? null, note: v.note ?? opts.note ?? null, lead_id: opts.leadId ?? null, branch_id: branchId,
  }).returningAll().executeTakeFirstOrThrow();
  await tx.insertInto('deal_stage_history').values({ tenant_id: tenantId, id: newId(), deal_id: deal.id, pipeline_id: v.pipelineId, from_stage_id: null, to_stage_id: first.id, seconds_in_from: null, actor_type: actor.type, actor_id: actor.id ?? null }).execute();
  await addTimeline(tx, tenantId, v.contactId, 'deal.created', `Tạo cơ hội "${v.title}"`, actor, deal.id);
  await audit(tx, tenantId, actor, 'deal.create', 'deals', deal.id, null, { title: v.title, amountVnd: v.amountVnd, pipelineId: v.pipelineId });
  await enqueue(tx, Topics.DealCreated, createEvent({ type: Topics.DealCreated, tenantId, actor, data: { dealId: deal.id, contactId: v.contactId, pipelineId: v.pipelineId, stageId: first.id, amountVnd: v.amountVnd, leadId: opts.leadId ?? null } }));
  return deal;
}

export const UpdateDealInput = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  amountVnd: z.number().int().nonnegative().max(1e15).optional(),
  expectedCloseDate: isoDate.nullish(),
  probability: z.number().int().min(0).max(100).nullish(),
  ownerId: uuid.nullish(),
  note: z.string().trim().max(2000).nullish(),
  custom: z.record(z.string(), z.unknown()).optional(),
});
export async function updateDeal(tx: Tx, tenantId: string, id: string, input: z.infer<typeof UpdateDealInput>, actor: Actor, access?: DataAccess) {
  const d = await scopedDeal(tx, id, access, true);
  const set: Record<string, unknown> = { updated_at: new Date() };
  if (input.title !== undefined) set.title = input.title;
  if (input.amountVnd !== undefined) {
    const hasItems = await tx.selectFrom('deal_items').select('id').where('deal_id', '=', id).executeTakeFirst();
    if (hasItems && input.amountVnd !== Number(d.amount_vnd)) throw invalid('Giá trị cơ hội tính từ sản phẩm; hãy sửa sản phẩm');
    set.amount_vnd = String(input.amountVnd);
  }
  if (input.expectedCloseDate !== undefined) set.expected_close_date = input.expectedCloseDate;
  if (input.probability !== undefined) set.probability = input.probability;
  if (input.note !== undefined) set.note = input.note || null;
  if (input.custom !== undefined) {
    const custom = await resolveCustom(tx, 'deal', input.custom, (d.custom ?? {}) as Record<string, unknown>, { access, recordId: id, trusted: trustedWrite(actor, access) });
    // Đang ở giai đoạn cần trường thì không cho xoá trống trường đó
    if (d.status === 'open') await assertStageFields(tx, 'deal', custom, d.stage_id, { pipelineId: d.pipeline_id });
    set.custom = json(custom);
  }
  if (input.ownerId !== undefined && input.ownerId !== d.owner_id) {
    if (input.ownerId) {
      const u = await tx.selectFrom('users').select(['id', 'branch_id']).where('id', '=', input.ownerId).where('status', 'not in', ['locked', 'left', 'expired']).executeTakeFirst();
      if (!u) throw invalid('Người phụ trách không còn hoạt động');
      set.branch_id = u.branch_id ?? d.branch_id;
    }
    set.owner_id = input.ownerId;
  }
  await tx.updateTable('deals').set(set).where('id', '=', id).execute();
  await audit(tx, tenantId, actor, 'deal.update', 'deals', id, Object.fromEntries(Object.keys(set).filter((k) => k !== 'updated_at').map((k) => [k, (d as any)[k]])), set);
  return getDeal(tx, id, access);
}

export const DealItemsInput = z.object({
  items: z.array(z.object({
    productId: uuid,
    quantity: z.number().positive().max(1_000_000),
    discountPct: z.number().min(0).max(100).default(0),
  })).max(50),
});
/** Thay danh sách sản phẩm: đơn giá lấy từ danh mục (L01), chiết khấu trong giới hạn cửa hàng; giá trị cơ hội tính lại. */
export async function setDealItems(tx: Tx, tenantId: string, id: string, raw: z.input<typeof DealItemsInput>, actor: Actor, opts: { access?: DataAccess; unlimitedDiscount?: boolean } = {}) {
  const input = DealItemsInput.parse(raw);
  const d = await scopedDeal(tx, id, opts.access, true);
  if (d.status !== 'open') throw invalid('Cơ hội đã chốt, hãy mở lại trước khi sửa sản phẩm');
  const s = await getSalesSettings(tx);
  const ids = [...new Set(input.items.map((i) => i.productId))];
  if (ids.length !== input.items.length) throw invalid('Mỗi sản phẩm chỉ một dòng');
  const products = ids.length ? await tx.selectFrom('products').select(['id', 'name', 'unit', 'track_stock', 'price_vnd', 'active']).where('id', 'in', ids).execute() : [];
  const cs = await getCommerceSettings(tx);
  let total = 0;
  const rows = input.items.map((i) => {
    const p = products.find((x) => x.id === i.productId);
    if (!p || !p.active) throw notFound(`sản phẩm ${i.productId}`);
    if (!opts.unlimitedDiscount && i.discountPct > s.deals.maxDiscountPct) throw invalid(`Chiết khấu tối đa ${s.deals.maxDiscountPct}% (${p.name})`);
    const price = Number(p.price_vnd);
    const quantity = checkQuantity(cs, p, i.quantity);
    total += Math.round(price * quantity * (1 - i.discountPct / 100));
    return { tenant_id: tenantId, id: newId(), deal_id: id, product_id: p.id, quantity, unit_price_vnd: price, discount_pct: i.discountPct };
  });
  const before = await tx.selectFrom('deal_items').select(['product_id', 'quantity', 'unit_price_vnd', 'discount_pct']).where('deal_id', '=', id).execute();
  await tx.deleteFrom('deal_items').where('deal_id', '=', id).execute();
  if (rows.length) await tx.insertInto('deal_items').values(rows).execute();
  await tx.updateTable('deals').set({ amount_vnd: String(rows.length ? total : d.amount_vnd), updated_at: new Date() }).where('id', '=', id).execute();
  await audit(tx, tenantId, actor, 'deal.items', 'deals', id, { amount_vnd: d.amount_vnd, items: before }, { amount_vnd: total, items: input.items });
  return getDeal(tx, id, opts.access);
}

// ---------- Đổi giai đoạn, thắng, thua, mở lại (L03, L04, L05, L06) ----------

export const MoveDealInput = z.object({
  stageId: uuid,
  /** Bắt buộc khi sang giai đoạn Thua: lý do từ danh mục */
  reasonId: uuid.optional(),
  note: z.string().trim().max(1000).optional(),
  /** Tương thích bản cũ: lý do thua dạng chữ */
  lostReason: z.string().trim().max(500).optional(),
});

async function writeHistory(tx: Tx, tenantId: string, d: { id: string; pipeline_id: string; stage_id: string; stage_changed_at: Date }, toStageId: string, actor: Actor, now: Date) {
  await tx.insertInto('deal_stage_history').values({
    tenant_id: tenantId, id: newId(), deal_id: d.id, pipeline_id: d.pipeline_id, from_stage_id: d.stage_id, to_stage_id: toStageId,
    seconds_in_from: Math.max(0, Math.round((now.getTime() - new Date(d.stage_changed_at).getTime()) / 1000)), actor_type: actor.type, actor_id: actor.id ?? null,
  }).execute();
}

export async function moveDealStage(tx: Tx, tenantId: string, dealId: string, stageIdOrInput: string | z.infer<typeof MoveDealInput>, actor: Actor, opts: { access?: DataAccess } = {}) {
  const input = typeof stageIdOrInput === 'string' ? { stageId: stageIdOrInput } as z.infer<typeof MoveDealInput> : stageIdOrInput;
  const d = await scopedDeal(tx, dealId, opts.access, true);
  if (d.status !== 'open') throw invalid('Cơ hội đã chốt, hãy bấm "Mở lại" trước khi đổi giai đoạn');
  const stage = await tx.selectFrom('pipeline_stages').selectAll().where('id', '=', input.stageId).where('pipeline_id', '=', d.pipeline_id).executeTakeFirst();
  if (!stage) throw invalid('Giai đoạn không thuộc pipeline của cơ hội');
  if (stage.id === d.stage_id) return getDeal(tx, dealId, opts.access);
  if (actor.type !== 'system') await assertStageFields(tx, 'deal', d.custom, stage.id, { pipelineId: d.pipeline_id });
  const now = new Date();
  const set: Record<string, unknown> = { stage_id: stage.id, stage_changed_at: now, updated_at: now };
  let reasonLabel: string | null = null;
  if (stage.is_lost) {
    if (!input.reasonId) throw invalid('Chọn lý do thua');
    const r = await tx.selectFrom('sales_reasons').selectAll().where('id', '=', input.reasonId).where('kind', '=', 'deal_lost').where('active', '=', true).executeTakeFirst();
    if (!r) throw invalid('Lý do thua không hợp lệ');
    if (r.needs_note && !input.note) throw invalid(`Lý do "${r.label}" cần ghi chú thêm`);
    reasonLabel = r.label;
    Object.assign(set, { status: 'lost', closed_at: now, lost_reason_id: r.id, lost_note: input.note ?? null, lost_reason: r.label });
  } else if (stage.is_won) {
    Object.assign(set, { status: 'won', closed_at: now });
  }
  await tx.updateTable('deals').set(set).where('id', '=', dealId).execute();
  await writeHistory(tx, tenantId, d, stage.id, actor, now);
  const summary = stage.is_won ? `Thắng cơ hội "${d.title}"` : stage.is_lost ? `Thua cơ hội "${d.title}": ${reasonLabel}${input.note ? ` (${input.note})` : ''}` : `Cơ hội "${d.title}" chuyển sang ${stage.name}`;
  await addTimeline(tx, tenantId, d.contact_id, stage.is_won ? 'deal.won' : stage.is_lost ? 'deal.lost' : 'deal.stage_changed', summary, actor, dealId);
  await enqueue(tx, Topics.DealStageChanged, createEvent({ type: Topics.DealStageChanged, tenantId, actor, data: { dealId, contactId: d.contact_id, pipelineId: d.pipeline_id, from: d.stage_id, to: stage.id } }));
  if (stage.is_won || stage.is_lost) {
    const status = stage.is_won ? 'won' : 'lost';
    await audit(tx, tenantId, actor, `deal.${status}`, 'deals', dealId, { stage_id: d.stage_id, status: d.status }, { stage_id: stage.id, status, reasonId: input.reasonId ?? null, note: input.note ?? null });
    await enqueue(tx, Topics.DealClosed, createEvent({ type: Topics.DealClosed, tenantId, actor, data: { dealId, contactId: d.contact_id, status, amountVnd: Number(d.amount_vnd), reasonId: input.reasonId ?? null } }));
  }
  return getDeal(tx, dealId, opts.access);
}

async function closingStage(tx: Tx, pipelineId: string, kind: 'won' | 'lost') {
  const s = await tx.selectFrom('pipeline_stages').select('id').where('pipeline_id', '=', pipelineId).where(kind === 'won' ? 'is_won' : 'is_lost', '=', true).executeTakeFirst();
  if (!s) throw invalid(`Pipeline chưa có giai đoạn ${kind === 'won' ? 'Thắng' : 'Thua'}`);
  return s.id;
}
export async function winDeal(tx: Tx, tenantId: string, dealId: string, actor: Actor, access?: DataAccess) {
  const d = await scopedDeal(tx, dealId, access);
  return moveDealStage(tx, tenantId, dealId, { stageId: await closingStage(tx, d.pipeline_id, 'won') }, actor, { access });
}
export const LoseDealInput = z.object({ reasonId: uuid, note: z.string().trim().max(1000).optional() });
export async function loseDeal(tx: Tx, tenantId: string, dealId: string, input: z.infer<typeof LoseDealInput>, actor: Actor, access?: DataAccess) {
  const d = await scopedDeal(tx, dealId, access);
  return moveDealStage(tx, tenantId, dealId, { stageId: await closingStage(tx, d.pipeline_id, 'lost'), ...input }, actor, { access });
}

/** L04: mở lại cơ hội đã chốt, về giai đoạn ngay trước khi chốt; có nhật ký. */
export async function reopenDeal(tx: Tx, tenantId: string, dealId: string, actor: Actor, access?: DataAccess) {
  const d = await scopedDeal(tx, dealId, access, true);
  if (d.status === 'open') throw invalid('Cơ hội đang mở');
  if (d.order_id) throw invalid('Cơ hội đã tạo đơn, không mở lại được');
  const last = await tx.selectFrom('deal_stage_history as h').innerJoin('pipeline_stages as s', 's.id', 'h.from_stage_id')
    .select('s.id').where('h.deal_id', '=', dealId).where('h.to_stage_id', '=', d.stage_id).where('s.is_won', '=', false).where('s.is_lost', '=', false)
    .orderBy('h.changed_at', 'desc').executeTakeFirst();
  const target = last?.id ?? (await tx.selectFrom('pipeline_stages').select('id').where('pipeline_id', '=', d.pipeline_id).where('is_won', '=', false).where('is_lost', '=', false).orderBy('position').executeTakeFirstOrThrow()).id;
  const now = new Date();
  await tx.updateTable('deals').set({ status: 'open', stage_id: target, stage_changed_at: now, closed_at: null, lost_reason_id: null, lost_note: null, lost_reason: null, updated_at: now }).where('id', '=', dealId).execute();
  await writeHistory(tx, tenantId, d, target, actor, now);
  await addTimeline(tx, tenantId, d.contact_id, 'deal.reopened', `Mở lại cơ hội "${d.title}"`, actor, dealId);
  await audit(tx, tenantId, actor, 'deal.reopen', 'deals', dealId, { status: d.status, stage_id: d.stage_id }, { status: 'open', stage_id: target });
  await enqueue(tx, Topics.DealStageChanged, createEvent({ type: Topics.DealStageChanged, tenantId, actor, data: { dealId, contactId: d.contact_id, pipelineId: d.pipeline_id, from: d.stage_id, to: target } }));
  await enqueue(tx, Topics.DealClosed, createEvent({ type: Topics.DealClosed, tenantId, actor, data: { dealId, contactId: d.contact_id, status: 'open', amountVnd: Number(d.amount_vnd), reasonId: null } }));
  return getDeal(tx, dealId, access);
}

/** Cơ hội thắng thì tạo đơn từ sản phẩm trong cơ hội (M5). Đơn tính lại giá theo danh mục, giữ chiết khấu dòng. */
export async function orderFromDeal(tx: Tx, tenantId: string, dealId: string, actor: Actor, opts: { access?: DataAccess; branchId?: string | null } = {}) {
  const d = await scopedDeal(tx, dealId, opts.access, true);
  if (d.status !== 'won') throw invalid('Chỉ tạo đơn từ cơ hội đã thắng');
  if (d.order_id) throw invalid('Cơ hội đã có đơn');
  const items = await tx.selectFrom('deal_items').select(['product_id', 'quantity', 'discount_pct']).where('deal_id', '=', dealId).execute();
  if (!items.length) throw invalid('Cơ hội chưa có sản phẩm; thêm sản phẩm hoặc tạo đơn ở màn Đơn hàng');
  // Chiết khấu đã được duyệt theo hạn mức khi sửa cơ hội nên không kiểm lại ở đây
  const order = await createOrder(tx, tenantId, { contactId: d.contact_id, items: items.map((i) => ({ productId: i.product_id, quantity: i.quantity, discountPct: Number(i.discount_pct) })) }, actor,
    { branchId: opts.branchId ?? d.branch_id, source: 'deal', dealId, unlimitedDiscount: true, access: opts.access, carryFrom: { entity: 'deal', custom: d.custom } });
  await tx.updateTable('deals').set({ order_id: order.id, updated_at: new Date() }).where('id', '=', dealId).execute();
  await audit(tx, tenantId, actor, 'deal.order', 'deals', dealId, null, { orderId: order.id, code: order.code });
  return { deal: await getDeal(tx, dealId, opts.access), order };
}

// ---------- Xem ----------

export async function getDeal(tx: Tx, id: string, access?: DataAccess) {
  const d = await scopedDeal(tx, id, access);
  const [contact, owner, stages, pipeline, items, history, reason, order] = await Promise.all([
    tx.selectFrom('contacts').select(['id', 'full_name', 'phone', 'email']).where('id', '=', d.contact_id).executeTakeFirst(),
    d.owner_id ? tx.selectFrom('users').select(['id', 'full_name']).where('id', '=', d.owner_id).executeTakeFirst() : undefined,
    tx.selectFrom('pipeline_stages').selectAll().where('pipeline_id', '=', d.pipeline_id).orderBy('position').execute(),
    tx.selectFrom('pipelines').select(['id', 'name']).where('id', '=', d.pipeline_id).executeTakeFirst(),
    tx.selectFrom('deal_items as i').innerJoin('products as p', 'p.id', 'i.product_id')
      .select(['i.id', 'i.product_id', 'p.name', 'p.sku', 'i.quantity', 'i.unit_price_vnd', 'i.discount_pct']).where('i.deal_id', '=', id).orderBy('i.created_at').execute(),
    tx.selectFrom('deal_stage_history as h').leftJoin('pipeline_stages as f', 'f.id', 'h.from_stage_id').leftJoin('pipeline_stages as t', 't.id', 'h.to_stage_id')
      .leftJoin('users as u', (j) => j.on(sql`u.id::text`, '=', sql.ref('h.actor_id')))
      .select(['h.id', 'f.name as from_name', 't.name as to_name', 'h.seconds_in_from', 'h.actor_type', 'u.full_name as actor_name', 'h.changed_at'])
      .where('h.deal_id', '=', id).orderBy('h.changed_at', 'desc').limit(100).execute(),
    d.lost_reason_id ? tx.selectFrom('sales_reasons').select(['id', 'label']).where('id', '=', d.lost_reason_id).executeTakeFirst() : undefined,
    d.order_id ? tx.selectFrom('orders').select(['id', 'code', 'status', 'total_vnd']).where('id', '=', d.order_id).executeTakeFirst() : undefined,
  ]);
  const stage = stages.find((s) => s.id === d.stage_id);
  const probability = d.probability ?? stage?.probability ?? 0;
  const s = await getSalesSettings(tx);
  return {
    ...(await customRedactor(tx, 'deal', access))(d), contact, owner: owner ?? null, pipeline, stage: stage ? { id: stage.id, name: stage.name, kind: kindOf(stage) } : null,
    stages: stages.map((x) => ({ id: x.id, name: x.name, probability: x.probability, kind: kindOf(x) })),
    effective_probability: probability, weighted_vnd: Math.round(Number(d.amount_vnd) * probability / 100),
    items: items.map((i) => ({ ...i, line_total_vnd: Math.round(Number(i.unit_price_vnd) * i.quantity * (1 - Number(i.discount_pct) / 100)) })),
    history, lost_reason_label: reason?.label ?? d.lost_reason ?? null, order: order ?? null, max_discount_pct: s.deals.maxDiscountPct,
  };
}

export const BoardFilter = z.object({
  /** me = của tôi, none = chưa giao, hoặc id người */
  owner: z.string().max(40).optional(),
  teamId: uuid.optional(),
  /** Ngày dự kiến chốt từ, đến */
  closeFrom: isoDate.optional(),
  closeTo: isoDate.optional(),
  q: z.string().trim().max(100).optional(),
  /** Lọc theo trường tùy chỉnh (JSON) */
  cf: CustomFilter,
});

/** Kanban (LP-09): cột theo giai đoạn, tổng tiền và tổng có trọng số; thẻ nằm yên quá hạn được đánh dấu. */
export async function pipelineBoard(tx: Tx, pipelineId: string, f: z.infer<typeof BoardFilter> = {}, access?: DataAccess) {
  const pipeline = await tx.selectFrom('pipelines').select(['id', 'name', 'active']).where('id', '=', pipelineId).executeTakeFirst();
  if (!pipeline) throw notFound('pipeline');
  const stages = await tx.selectFrom('pipeline_stages').selectAll().where('pipeline_id', '=', pipelineId).orderBy('position').execute();
  let q = tx.selectFrom('deals').innerJoin('contacts', 'contacts.id', 'deals.contact_id').leftJoin('users as o', 'o.id', 'deals.owner_id')
    .select(['deals.id', 'deals.title', 'deals.amount_vnd', 'deals.stage_id', 'deals.status', 'deals.probability', 'deals.expected_close_date', 'deals.stage_changed_at', 'deals.closed_at',
      'deals.owner_id', 'o.full_name as owner_name', 'deals.contact_id', 'contacts.full_name as contact_name', 'deals.updated_at', 'deals.custom'])
    .where('deals.pipeline_id', '=', pipelineId).where(dealScope(access))
    .where((eb) => eb.or([eb('deals.status', '=', 'open'), eb('deals.closed_at', '>', sql<Date>`now() - make_interval(days => ${CLOSED_VISIBLE_DAYS})`)]));
  if (f.owner === 'none') q = q.where('deals.owner_id', 'is', null);
  else if (f.owner === 'me' && access) q = q.where('deals.owner_id', '=', access.userId);
  else if (f.owner && /^[0-9a-f-]{36}$/i.test(f.owner)) q = q.where('deals.owner_id', '=', f.owner);
  if (f.teamId) q = q.where('deals.owner_id', 'in', tx.selectFrom('users').select('id').where('team_id', '=', f.teamId));
  if (f.closeFrom) q = q.where('deals.expected_close_date', '>=', f.closeFrom);
  if (f.closeTo) q = q.where('deals.expected_close_date', '<=', f.closeTo);
  if (f.q) q = q.where((eb) => eb.or([eb('deals.title', 'ilike', `%${f.q}%`), eb('contacts.full_name', 'ilike', `%${f.q}%`)]));
  if (f.cf) q = q.where(customWhere('deals', await checkCustomFilter(tx, 'deal', f.cf, access)));
  const redact = await customRedactor(tx, 'deal', access);
  const deals = (await q.orderBy('deals.stage_changed_at', 'desc').limit(2000).execute()).map(redact);
  const now = Date.now();
  let total = 0, weighted = 0, open = 0;
  const cols = stages.map((s) => {
    const items = deals.filter((d) => d.stage_id === s.id).map((d) => {
      const p = d.probability ?? s.probability;
      const days = Math.floor((now - new Date(d.stage_changed_at).getTime()) / 86_400_000);
      return { ...d, effective_probability: p, days_in_stage: days, rotting: d.status === 'open' && s.rot_days != null && days >= s.rot_days };
    });
    const amount = items.reduce((a, d) => a + Number(d.amount_vnd), 0);
    const w = items.reduce((a, d) => a + Math.round(Number(d.amount_vnd) * d.effective_probability / 100), 0);
    if (kindOf(s) === 'open') { total += amount; weighted += w; open += items.length; }
    return { id: s.id, name: s.name, kind: kindOf(s), probability: s.probability, rot_days: s.rot_days, count: items.length, amount_vnd: amount, weighted_vnd: w, deals: items };
  });
  return { pipeline, stages: cols, totals: { open_count: open, open_amount_vnd: total, weighted_vnd: weighted }, closedVisibleDays: CLOSED_VISIBLE_DAYS };
}
