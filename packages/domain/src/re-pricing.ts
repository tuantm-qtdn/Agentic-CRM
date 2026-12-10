import type { Actor } from '@crm/contracts';
import { newId, sql, type Tx } from '@crm/db';
import { z } from 'zod';
import { audit, auditable } from './audit';
import { addTimeline } from './contacts';
import { customRedactor } from './custom-fields';
import { DomainError, invalid, notFound } from './errors';
import { json } from './json';
import { orderCode } from './orders';
import { addDays, vnToday } from './quotes';
import { getCommerceSettings } from './products';
import { contactScope, type DataAccess } from './scope';
import { unitStates } from './unit-holds';

/**
 * Gói bất động sản BĐS 3 (đặc tả B2): chính sách thanh toán theo dự án (nhiều phương án, mỗi phương án là danh sách đợt),
 * chiết khấu có điều kiện, phiếu tính giá (giá sau chiết khấu, lịch đợt có ngày và số tiền, khoản vay ước tính).
 * Giá căn, điều kiện chiết khấu (số căn khách đang giữ, khách quen) đều lấy và kiểm từ DB, không tin sale hay AI.
 * Chiết khấu thêm của sale vượt ngưỡng thì chờ duyệt hai cấp: quản lý tới ngưỡng 2, trên ngưỡng 2 chỉ chủ.
 */

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const dateStr = (msg = 'Ngày dạng YYYY-MM-DD') => z.string().regex(DATE, msg);
const uuid = z.string().uuid();

// ---------- Cài đặt duyệt chiết khấu (trong commerce_settings.rePricing) ----------

export { RePricingSettings } from './products';
import type { RePricingSettings } from './products';

// ---------- Phương án thanh toán ----------

export const PLAN_KINDS = ['standard', 'fast', 'loan', 'other'] as const;
export const PLAN_KIND_LABEL: Record<(typeof PLAN_KINDS)[number], string> = { standard: 'Chuẩn theo tiến độ', fast: 'Thanh toán nhanh', loan: 'Vay ngân hàng', other: 'Khác' };

export const InstallmentDue = z.discriminatedUnion('type', [
  z.object({ type: z.literal('days'), days: z.number().int().min(0, 'Số ngày từ 0').max(3650, 'Tối đa 3650 ngày') }),
  z.object({ type: z.literal('milestone'), milestone: z.string().trim().min(1, 'Nhập tên mốc, ví dụ Cất nóc').max(100) }),
  z.object({ type: z.literal('date'), date: dateStr() }),
]);
export type InstallmentDue = z.infer<typeof InstallmentDue>;

export const Installment = z.object({
  label: z.string().trim().min(1, 'Nhập tên đợt').max(100),
  /** % giá sau chiết khấu (chưa gồm phí bảo trì) */
  percent: z.number().gt(0, 'Tỷ lệ đợt phải lớn hơn 0').max(100).nullish().transform((v) => v ?? null),
  /** Số tiền cố định (vd tiền cọc 100 triệu); trừ vào đợt tính theo % ngay sau nó */
  amountVnd: z.number().int().positive('Số tiền đợt phải lớn hơn 0').max(1e13).nullish().transform((v) => v ?? null),
  due: InstallmentDue,
  /** Đợt do ngân hàng giải ngân (phương án vay) */
  loan: z.boolean().default(false),
}).refine((i) => (i.percent === null) !== (i.amountVnd === null), { message: 'Mỗi đợt nhập % hoặc số tiền (một trong hai)' });
export type Installment = z.infer<typeof Installment>;

export const LoanTerms = z.object({
  bank: z.string().trim().max(100).nullish().transform((v) => v || null),
  /** Tỷ lệ vay tối đa trên giá sau chiết khấu */
  maxPct: z.number().min(1).max(90).default(70),
  /** Lãi suất năm (%) dùng để ước tính */
  ratePct: z.number().min(0).max(30).default(9),
  months: z.number().int().min(12).max(420).default(240),
  /** Số tháng chủ đầu tư hỗ trợ lãi suất 0% và ân hạn nợ gốc (khách chưa phải trả ngân hàng) */
  graceMonths: z.number().int().min(0).max(60).default(0),
});
export type LoanTerms = z.infer<typeof LoanTerms>;

export const PaymentPlanInput = z.object({
  name: z.string().trim().min(1, 'Nhập tên phương án').max(100),
  kind: z.enum(PLAN_KINDS).default('standard'),
  installments: z.array(Installment).min(1, 'Phương án cần ít nhất một đợt').max(30),
  loan: LoanTerms.nullish().transform((v) => v ?? null),
  note: z.string().trim().max(2000).nullish().transform((v) => v || null),
  active: z.boolean().default(true),
  position: z.number().int().min(0).max(1000).optional(),
}).superRefine((p, ctx) => {
  const pct = p.installments.reduce((a, i) => a + (i.percent ?? 0), 0);
  if (Math.abs(pct - 100) > 0.001) ctx.addIssue({ code: 'custom', path: ['installments'], message: `Tổng % các đợt phải bằng 100% (đang ${Math.round(pct * 1000) / 1000}%)` });
  p.installments.forEach((i, idx) => {
    if (i.amountVnd !== null && !p.installments.slice(idx + 1).some((n) => n.percent !== null)) {
      ctx.addIssue({ code: 'custom', path: ['installments', idx], message: `Đợt "${i.label}" là số tiền cố định nên phải có đợt tính theo % phía sau để trừ vào` });
    }
  });
  const hasLoan = p.installments.some((i) => i.loan);
  if (hasLoan && !p.loan) ctx.addIssue({ code: 'custom', path: ['loan'], message: 'Có đợt ngân hàng giải ngân thì nhập điều kiện vay (tỷ lệ, lãi suất, thời hạn)' });
  if (p.loan && !hasLoan) ctx.addIssue({ code: 'custom', path: ['installments'], message: 'Phương án vay cần đánh dấu ít nhất một đợt do ngân hàng giải ngân' });
});

const planRow = (r: Record<string, any>) => ({
  id: r.id as string, project_id: r.project_id as string, name: r.name as string, kind: r.kind as (typeof PLAN_KINDS)[number],
  installments: (r.installments ?? []) as Installment[], loan: (r.loan ?? null) as LoanTerms | null, note: r.note as string | null,
  active: r.active as boolean, position: r.position as number,
});
export type PaymentPlan = ReturnType<typeof planRow>;

async function assertProject(tx: Tx, projectId: string) {
  const p = await tx.selectFrom('re_projects').select(['id', 'name', 'code']).where('id', '=', projectId).executeTakeFirst();
  if (!p) throw notFound('dự án');
  return p;
}

export async function listPaymentPlans(tx: Tx, projectId: string, opts: { activeOnly?: boolean } = {}) {
  let q = tx.selectFrom('re_payment_plans').selectAll().where('project_id', '=', projectId);
  if (opts.activeOnly) q = q.where('active', '=', true);
  return (await q.orderBy('position').orderBy('created_at').execute()).map(planRow);
}

export async function savePaymentPlan(tx: Tx, tenantId: string, projectId: string, id: string | null, raw: unknown, actor: Actor) {
  const v = PaymentPlanInput.parse(raw);
  await assertProject(tx, projectId);
  const dup = await tx.selectFrom('re_payment_plans').select('id').where('project_id', '=', projectId).where(sql<boolean>`lower(name) = lower(${v.name})`).executeTakeFirst();
  if (dup && dup.id !== id) throw new DomainError('conflict', `Dự án đã có phương án "${v.name}"`);
  const values = { name: v.name, kind: v.kind, installments: json(v.installments), loan: json(v.loan), note: v.note, active: v.active };
  if (id) {
    const before = await tx.selectFrom('re_payment_plans').selectAll().where('id', '=', id).where('project_id', '=', projectId).executeTakeFirst();
    if (!before) throw notFound('phương án thanh toán');
    const row = await tx.updateTable('re_payment_plans').set({ ...values, ...(v.position !== undefined ? { position: v.position } : {}), updated_at: new Date() })
      .where('id', '=', id).returningAll().executeTakeFirstOrThrow();
    await audit(tx, tenantId, actor, 're.plan_update', 're_payment_plans', id, auditable(before), auditable(row));
    return planRow(row);
  }
  const pos = v.position ?? Number((await tx.selectFrom('re_payment_plans').select(sql<number>`coalesce(max(position) + 1, 0)`.as('n')).where('project_id', '=', projectId).executeTakeFirstOrThrow()).n);
  const row = await tx.insertInto('re_payment_plans').values({ tenant_id: tenantId, id: newId(), project_id: projectId, ...values, position: pos }).returningAll().executeTakeFirstOrThrow();
  await audit(tx, tenantId, actor, 're.plan_create', 're_payment_plans', row.id, null, auditable(row));
  return planRow(row);
}

/** Phương án đã dùng trong phiếu tính giá thì chỉ tắt, không xoá (phiếu cũ còn tham chiếu). */
export async function deletePaymentPlan(tx: Tx, tenantId: string, projectId: string, id: string, actor: Actor) {
  const before = await tx.selectFrom('re_payment_plans').selectAll().where('id', '=', id).where('project_id', '=', projectId).executeTakeFirst();
  if (!before) throw notFound('phương án thanh toán');
  const used = await tx.selectFrom('re_price_sheets').select('id').where('plan_id', '=', id).executeTakeFirst();
  if (used) {
    await tx.updateTable('re_payment_plans').set({ active: false, updated_at: new Date() }).where('id', '=', id).execute();
    await audit(tx, tenantId, actor, 're.plan_deactivate', 're_payment_plans', id, auditable(before), null);
    return { ok: true, deactivated: true };
  }
  await tx.deleteFrom('re_payment_plans').where('id', '=', id).execute();
  await audit(tx, tenantId, actor, 're.plan_delete', 're_payment_plans', id, auditable(before), null);
  return { ok: true, deactivated: false };
}

// ---------- Chiết khấu ----------

export const DiscountConditions = z.object({
  /** Chỉ áp khi chọn một trong các phương án này (vd chiết khấu thanh toán nhanh) */
  planIds: z.array(uuid).max(20).optional(),
  /** Khách mua (đang giữ chỗ hoặc có phiếu tính giá) từ N căn của dự án trở lên */
  minUnits: z.number().int().min(2).max(100).optional(),
  /** Khách đã từng mua (có đơn đã xác nhận) */
  returningCustomer: z.boolean().optional(),
  validFrom: dateStr().optional(),
  validTo: dateStr().optional(),
  /** Chỉ áp cho các block này */
  blockIds: z.array(uuid).max(50).optional(),
}).refine((c) => !c.validFrom || !c.validTo || c.validFrom <= c.validTo, { message: 'Ngày bắt đầu phải trước ngày kết thúc', path: ['validTo'] });
export type DiscountConditions = z.infer<typeof DiscountConditions>;

export const DiscountInput = z.object({
  name: z.string().trim().min(1, 'Nhập tên chiết khấu').max(100),
  kind: z.enum(['percent', 'amount']),
  value: z.number().positive('Giá trị chiết khấu phải lớn hơn 0'),
  /** Cộng dồn được với chiết khấu khác hay không */
  stackable: z.boolean().default(true),
  conditions: DiscountConditions.default({}),
  /** Cần quản lý xác nhận điều kiện khi áp (vd khách VIP, nhân viên nội bộ) */
  needsApproval: z.boolean().default(false),
  active: z.boolean().default(true),
  position: z.number().int().min(0).max(1000).optional(),
}).superRefine((d, ctx) => {
  if (d.kind === 'percent' && d.value > 50) ctx.addIssue({ code: 'custom', path: ['value'], message: 'Chiết khấu theo % tối đa 50%' });
  if (d.kind === 'amount' && !Number.isInteger(d.value)) ctx.addIssue({ code: 'custom', path: ['value'], message: 'Số tiền chiết khấu là số nguyên (đồng)' });
});

const discountRow = (r: Record<string, any>) => ({
  id: r.id as string, project_id: r.project_id as string, name: r.name as string, kind: r.kind as 'percent' | 'amount', value: Number(r.value),
  stackable: r.stackable as boolean, conditions: (r.conditions ?? {}) as DiscountConditions, needs_approval: r.needs_approval as boolean,
  active: r.active as boolean, position: r.position as number,
});
export type Discount = ReturnType<typeof discountRow>;

export async function listDiscounts(tx: Tx, projectId: string, opts: { activeOnly?: boolean } = {}) {
  let q = tx.selectFrom('re_discounts').selectAll().where('project_id', '=', projectId);
  if (opts.activeOnly) q = q.where('active', '=', true);
  return (await q.orderBy('position').orderBy('created_at').execute()).map(discountRow);
}

export async function saveDiscount(tx: Tx, tenantId: string, projectId: string, id: string | null, raw: unknown, actor: Actor) {
  const v = DiscountInput.parse(raw);
  await assertProject(tx, projectId);
  const dup = await tx.selectFrom('re_discounts').select('id').where('project_id', '=', projectId).where(sql<boolean>`lower(name) = lower(${v.name})`).executeTakeFirst();
  if (dup && dup.id !== id) throw new DomainError('conflict', `Dự án đã có chiết khấu "${v.name}"`);
  if (v.conditions.planIds?.length) {
    const n = await tx.selectFrom('re_payment_plans').select('id').where('project_id', '=', projectId).where('id', 'in', v.conditions.planIds).execute();
    if (n.length !== new Set(v.conditions.planIds).size) throw invalid('Phương án trong điều kiện không thuộc dự án');
  }
  if (v.conditions.blockIds?.length) {
    const n = await tx.selectFrom('re_blocks').select('id').where('project_id', '=', projectId).where('id', 'in', v.conditions.blockIds).execute();
    if (n.length !== new Set(v.conditions.blockIds).size) throw invalid('Block trong điều kiện không thuộc dự án');
  }
  const values = { name: v.name, kind: v.kind, value: v.value, stackable: v.stackable, conditions: json(v.conditions), needs_approval: v.needsApproval, active: v.active };
  if (id) {
    const before = await tx.selectFrom('re_discounts').selectAll().where('id', '=', id).where('project_id', '=', projectId).executeTakeFirst();
    if (!before) throw notFound('chiết khấu');
    const row = await tx.updateTable('re_discounts').set({ ...values, ...(v.position !== undefined ? { position: v.position } : {}), updated_at: new Date() })
      .where('id', '=', id).returningAll().executeTakeFirstOrThrow();
    await audit(tx, tenantId, actor, 're.discount_update', 're_discounts', id, auditable(before), auditable(row));
    return discountRow(row);
  }
  const pos = v.position ?? Number((await tx.selectFrom('re_discounts').select(sql<number>`coalesce(max(position) + 1, 0)`.as('n')).where('project_id', '=', projectId).executeTakeFirstOrThrow()).n);
  const row = await tx.insertInto('re_discounts').values({ tenant_id: tenantId, id: newId(), project_id: projectId, ...values, position: pos }).returningAll().executeTakeFirstOrThrow();
  await audit(tx, tenantId, actor, 're.discount_create', 're_discounts', row.id, null, auditable(row));
  return discountRow(row);
}

export async function deleteDiscount(tx: Tx, tenantId: string, projectId: string, id: string, actor: Actor) {
  const before = await tx.selectFrom('re_discounts').selectAll().where('id', '=', id).where('project_id', '=', projectId).executeTakeFirst();
  if (!before) throw notFound('chiết khấu');
  const used = await tx.selectFrom('re_price_sheets').select('id').where(sql<boolean>`${id}::uuid = ANY(discount_ids)`).executeTakeFirst();
  if (used) {
    await tx.updateTable('re_discounts').set({ active: false, updated_at: new Date() }).where('id', '=', id).execute();
    await audit(tx, tenantId, actor, 're.discount_deactivate', 're_discounts', id, auditable(before), null);
    return { ok: true, deactivated: true };
  }
  await tx.deleteFrom('re_discounts').where('id', '=', id).execute();
  await audit(tx, tenantId, actor, 're.discount_delete', 're_discounts', id, auditable(before), null);
  return { ok: true, deactivated: false };
}

// ---------- Tính giá (thuần, không chạm DB) ----------

export const fmtDate = (d: string) => d.replace(/^(\d{4})-(\d\d)-(\d\d)$/, '$3/$2/$1');

export interface DiscountContext { planId: string | null; unitsCount: number; returningCustomer: boolean; today: string; blockId: string | null }
/** Lý do chiết khấu chưa áp được (null = áp được) */
export function discountBlocker(d: Pick<Discount, 'conditions' | 'active' | 'name'>, c: DiscountContext): string | null {
  if (!d.active) return 'Chiết khấu đã tắt';
  const k = d.conditions;
  if (k.validFrom && c.today < k.validFrom) return `Áp dụng từ ${fmtDate(k.validFrom)}`;
  if (k.validTo && c.today > k.validTo) return `Đã hết hạn ngày ${fmtDate(k.validTo)}`;
  if (k.planIds?.length && (!c.planId || !k.planIds.includes(c.planId))) return 'Chỉ áp cho phương án thanh toán được chọn trong điều kiện';
  if (k.blockIds?.length && (!c.blockId || !k.blockIds.includes(c.blockId))) return 'Không áp cho block của căn này';
  if (k.minUnits && c.unitsCount < k.minUnits) return `Khách cần mua từ ${k.minUnits} căn (đang có ${c.unitsCount} căn giữ chỗ hoặc tính giá trong dự án)`;
  if (k.returningCustomer && !c.returningCustomer) return 'Chỉ áp cho khách đã từng mua';
  return null;
}

export interface ScheduleRow {
  no: number; label: string; percent: number | null; amountVnd: number; customerVnd: number; bankVnd: number;
  dueDate: string | null; dueText: string; note?: string; kind: 'installment' | 'maintenance';
}
export interface LoanEstimate {
  bank: string | null; loanVnd: number; loanPct: number; ratePct: number; months: number; graceMonths: number;
  firstPaymentVnd: number; lastPaymentVnd: number; totalInterestVnd: number;
}
export interface SheetCalc {
  priceVnd: number; maintenanceVnd: number; baseVnd: number;
  discounts: { id: string; name: string; kind: 'percent' | 'amount'; value: number; amountVnd: number }[];
  extraDiscountVnd: number; discountVnd: number; netVnd: number; discountPct: number; extraPct: number;
  totalPayableVnd: number; schedule: ScheduleRow[]; loan: LoanEstimate | null;
}

/**
 * Tính phiếu: chiết khấu áp lần lượt theo thứ tự trên giá đã gồm VAT, chưa gồm kinh phí bảo trì (KPBT không chiết khấu,
 * đóng khi nhận bàn giao). Lịch đợt tính trên giá sau chiết khấu; đợt số tiền cố định trừ vào đợt % kế sau.
 * Phương án vay: đợt ngân hàng giải ngân chia theo khoản vay (dư nợ giảm dần, gốc trả đều sau thời gian ân hạn).
 */
export function computeSheet(input: {
  priceVnd: number; maintenanceVnd?: number | null; discounts: Pick<Discount, 'id' | 'name' | 'kind' | 'value'>[]; extraDiscountVnd: number;
  plan: Pick<PaymentPlan, 'installments' | 'loan'> | null; depositDate: string; loanPct?: number | null; loanRatePct?: number | null; loanMonths?: number | null;
}): SheetCalc {
  const price = Math.round(input.priceVnd);
  const maint = input.maintenanceVnd && input.maintenanceVnd > 0 && input.maintenanceVnd < price ? Math.round(input.maintenanceVnd) : 0;
  const base = price - maint;
  let running = base;
  const applied = input.discounts.map((d) => {
    const amount = d.kind === 'percent' ? Math.round(running * d.value / 100) : Math.round(d.value);
    running -= amount;
    return { id: d.id, name: d.name, kind: d.kind, value: d.value, amountVnd: amount };
  });
  const extra = Math.round(input.extraDiscountVnd || 0);
  running -= extra;
  if (running <= 0) throw invalid('Chiết khấu lớn hơn giá căn');
  const net = running;
  const discount = base - net;
  const pct = (x: number) => Math.round(x / base * 100_000) / 1000;

  const schedule: ScheduleRow[] = [];
  let loan: LoanEstimate | null = null;
  if (input.plan) {
    const inst = input.plan.installments;
    // Số tiền từng đợt: đợt % tính trên giá sau chiết khấu, đợt cuối nhận phần lẻ; đợt cố định trừ vào đợt % kế sau
    const pctRows = inst.map((i, idx) => ({ i, idx })).filter((x) => x.i.percent !== null);
    const amounts = new Map<number, number>();
    let assigned = 0;
    pctRows.forEach((x, k) => {
      const a = k === pctRows.length - 1 ? net - assigned : Math.round(net * x.i.percent! / 100);
      amounts.set(x.idx, a); assigned += a;
    });
    let carry = 0;
    const notes = new Map<number, string>();
    inst.forEach((i, idx) => {
      if (i.amountVnd !== null) { amounts.set(idx, i.amountVnd); carry += i.amountVnd; return; }
      if (carry) {
        const a = amounts.get(idx)! - carry;
        if (a < 0) throw invalid(`Đợt "${i.label}" nhỏ hơn số tiền đã đóng trước đó (${new Intl.NumberFormat('vi-VN').format(carry)} ₫); xem lại phương án`);
        amounts.set(idx, a); notes.set(idx, `Đã trừ ${new Intl.NumberFormat('vi-VN').format(carry)} ₫ đóng trước`); carry = 0;
      }
    });
    // Khoản vay
    const loanIdx = inst.map((i, idx) => (i.loan ? idx : -1)).filter((x) => x >= 0);
    let loanVnd = 0;
    if (input.plan.loan && loanIdx.length) {
      const t = input.plan.loan;
      // K3 (sau thử BĐS 3): vượt tỷ lệ vay tối đa thì báo, không tự hạ
      if (input.loanPct != null && input.loanPct > t.maxPct) throw invalid(`Phương án này cho vay tối đa ${t.maxPct}% giá trị căn; đang nhập ${input.loanPct}%`);
      const lp = input.loanPct ?? t.maxPct;
      if (lp < 0) throw invalid('Tỷ lệ vay không hợp lệ');
      const loanable = loanIdx.reduce((a, idx) => a + amounts.get(idx)!, 0);
      loanVnd = Math.min(Math.round(net * lp / 100), loanable);
      const rate = input.loanRatePct ?? t.ratePct;
      const months = input.loanMonths ?? t.months;
      if (months < 12 || months > 420) throw invalid('Thời hạn vay từ 12 đến 420 tháng');
      if (rate < 0 || rate > 30) throw invalid('Lãi suất từ 0 đến 30%/năm');
      const grace = Math.min(t.graceMonths, months - 1);
      const n = months - grace;
      const principal = loanVnd / n;
      const r = rate / 100 / 12;
      loan = {
        bank: t.bank, loanVnd, loanPct: Math.round(loanVnd / net * 10_000) / 100, ratePct: rate, months, graceMonths: grace,
        firstPaymentVnd: Math.round(principal + loanVnd * r), lastPaymentVnd: Math.round(principal + principal * r), totalInterestVnd: Math.round(r * principal * n * (n + 1) / 2),
      };
    }
    let bankLeft = loanVnd;
    inst.forEach((i, idx) => {
      const amount = amounts.get(idx)!;
      let bank = 0;
      if (i.loan && bankLeft > 0) { bank = Math.min(amount, bankLeft); bankLeft -= bank; }
      const dueDate = i.due.type === 'days' ? addDays(input.depositDate, i.due.days) : i.due.type === 'date' ? i.due.date : null;
      const dueText = i.due.type === 'days' ? (i.due.days === 0 ? 'Ngay khi đặt cọc' : `${i.due.days} ngày sau cọc`) : i.due.type === 'date' ? fmtDate(i.due.date) : `Khi ${i.due.milestone.toLowerCase()}`;
      schedule.push({ no: idx + 1, label: i.label, percent: i.percent, amountVnd: amount, customerVnd: amount - bank, bankVnd: bank, dueDate, dueText, ...(notes.get(idx) ? { note: notes.get(idx) } : {}), kind: 'installment' });
    });
    if (maint) {
      const last = schedule[schedule.length - 1]!;
      schedule.push({ no: schedule.length + 1, label: 'Kinh phí bảo trì', percent: null, amountVnd: maint, customerVnd: maint, bankVnd: 0, dueDate: last.dueDate, dueText: 'Khi nhận bàn giao', kind: 'maintenance' });
    }
  }
  return {
    priceVnd: price, maintenanceVnd: maint, baseVnd: base, discounts: applied, extraDiscountVnd: extra, discountVnd: discount, netVnd: net,
    discountPct: pct(discount), extraPct: pct(extra), totalPayableVnd: net + maint, schedule, loan,
  };
}

/** Mức duyệt cần cho phiếu: null = không cần duyệt */
export function approvalLevel(calc: Pick<SheetCalc, 'extraPct'>, needsApprovalDiscounts: string[], s: RePricingSettings): { level: 'manager' | 'owner' | null; reason: string | null } {
  const reasons: string[] = [];
  let level: 'manager' | 'owner' | null = null;
  if (calc.extraPct > s.managerMaxExtraPct) { level = 'owner'; reasons.push(`Chiết khấu thêm ${calc.extraPct}% vượt ${s.managerMaxExtraPct}% (chủ duyệt)`); }
  else if (calc.extraPct > s.freeExtraPct) { level = 'manager'; reasons.push(`Chiết khấu thêm ${calc.extraPct}% vượt ${s.freeExtraPct}% (quản lý duyệt)`); }
  if (needsApprovalDiscounts.length) { level = level ?? 'manager'; reasons.push(`Chiết khấu cần xác nhận: ${needsApprovalDiscounts.join(', ')}`); }
  return { level, reason: reasons.length ? reasons.join('; ') : null };
}

// ---------- Phiếu tính giá ----------

export const PriceSheetInput = z.object({
  productId: uuid,
  planId: uuid.nullish().transform((v) => v ?? null),
  discountIds: z.array(uuid).max(20).default([]),
  extraDiscountVnd: z.number().int().min(0).max(1e13).default(0),
  extraReason: z.string().trim().max(500).nullish().transform((v) => v || null),
  contactId: uuid.nullish().transform((v) => v ?? null),
  depositDate: dateStr().nullish().transform((v) => v ?? null),
  loanPct: z.number().min(0).max(90).nullish().transform((v) => v ?? null),
  loanRatePct: z.number().min(0).max(30).nullish().transform((v) => v ?? null),
  loanMonths: z.number().int().min(12).max(420).nullish().transform((v) => v ?? null),
}).refine((v) => !v.extraDiscountVnd || !!v.extraReason, { message: 'Chiết khấu thêm cần ghi lý do để người duyệt xem', path: ['extraReason'] });

interface Prepared {
  project: { id: string; name: string; code: string; developer: string | null };
  unit: { id: string; sku: string; name: string; floor: string | null; block_id: string | null; block_name: string | null; custom: Record<string, unknown> };
  plan: PaymentPlan | null; discounts: Discount[]; calc: SheetCalc; depositDate: string; unitsCount: number; returningCustomer: boolean;
  approval: { level: 'manager' | 'owner' | null; reason: string | null }; settings: RePricingSettings;
}

async function rePricingSettings(tx: Tx): Promise<RePricingSettings> {
  return (await getCommerceSettings(tx)).rePricing;
}

/** Số căn khách đang giữ chỗ hoặc có phiếu tính giá còn hiệu lực trong dự án (gồm căn đang tính), để xét chiết khấu mua nhiều căn */
async function unitsOfContact(tx: Tx, projectId: string, contactId: string | null, productId: string) {
  if (!contactId) return 1;
  const held = await tx.selectFrom('unit_holds as h').innerJoin('products as p', 'p.id', 'h.product_id').select('h.product_id')
    .where('h.contact_id', '=', contactId).where('h.status', '=', 'active').where('p.project_id', '=', projectId).execute();
  const sheets = await tx.selectFrom('re_price_sheets').select('product_id').where('contact_id', '=', contactId).where('project_id', '=', projectId)
    .where('status', 'in', ['ready', 'approved', 'pending']).where((eb) => eb.or([eb('valid_until', 'is', null), eb('valid_until', '>=', vnToday())])).execute();
  return new Set([productId, ...held.map((h) => h.product_id), ...sheets.map((s) => s.product_id)]).size;
}

async function isReturningCustomer(tx: Tx, contactId: string | null) {
  if (!contactId) return false;
  return !!(await tx.selectFrom('orders').select('id').where('contact_id', '=', contactId).where('status', 'in', ['confirmed', 'shipping', 'completed']).executeTakeFirst());
}

async function prepare(tx: Tx, raw: unknown, access?: DataAccess): Promise<Prepared & { input: z.infer<typeof PriceSheetInput> }> {
  const input = PriceSheetInput.parse(raw);
  const u = await tx.selectFrom('products').leftJoin('re_blocks as b', 'b.id', 'products.block_id')
    .select(['products.id', 'products.sku', 'products.name', 'products.price_vnd', 'products.project_id', 'products.block_id', 'products.floor', 'products.custom', 'products.active', 'b.name as block_name'])
    .where('products.id', '=', input.productId).executeTakeFirst();
  if (!u || !u.active) throw notFound('căn');
  if (!u.project_id) throw invalid(`Căn ${u.sku} chưa thuộc dự án nào; gắn căn vào dự án trước khi tính giá`);
  const project = await tx.selectFrom('re_projects').select(['id', 'name', 'code', 'developer']).where('id', '=', u.project_id).executeTakeFirstOrThrow();
  const st = (await unitStates(tx, [u.id], access)).get(u.id);
  if (st && (st.phase === 'deposited' || st.phase === 'sold')) throw invalid(`Căn ${u.sku} đang "${st.status.label}", không tính giá mới được`);
  if (st && st.phase === 'open' && !st.status.sellable) throw invalid(`Căn ${u.sku} đang "${st.status.label}", chưa bán được`);
  if (input.contactId) {
    const ct = await tx.selectFrom('contacts').select('id').where('id', '=', input.contactId).where('deleted_at', 'is', null).where(contactScope(access)).executeTakeFirst();
    if (!ct) throw notFound('khách hàng');
  }
  let plan: PaymentPlan | null = null;
  if (input.planId) {
    const p = await tx.selectFrom('re_payment_plans').selectAll().where('id', '=', input.planId).where('project_id', '=', project.id).executeTakeFirst();
    if (!p) throw notFound('phương án thanh toán');
    plan = planRow(p);
    if (!plan.active) throw invalid(`Phương án "${plan.name}" đã tắt`);
  }
  const ids = [...new Set(input.discountIds)];
  const rows = ids.length ? (await tx.selectFrom('re_discounts').selectAll().where('project_id', '=', project.id).where('id', 'in', ids).execute()).map(discountRow) : [];
  if (rows.length !== ids.length) throw invalid('Có chiết khấu không thuộc dự án của căn');
  const discounts = rows.sort((a, b) => a.position - b.position);
  const today = vnToday();
  const unitsCount = await unitsOfContact(tx, project.id, input.contactId, u.id);
  const returningCustomer = await isReturningCustomer(tx, input.contactId);
  const ctx: DiscountContext = { planId: plan?.id ?? null, unitsCount, returningCustomer, today, blockId: u.block_id };
  for (const d of discounts) {
    const why = discountBlocker(d, ctx);
    if (why) throw invalid(`Chưa áp được "${d.name}": ${why}`);
  }
  if (discounts.length > 1) {
    const solo = discounts.find((d) => !d.stackable);
    if (solo) throw invalid(`"${solo.name}" không cộng dồn với chiết khấu khác`);
  }
  const custom = (u.custom ?? {}) as Record<string, unknown>;
  const depositDate = input.depositDate ?? today;
  if (depositDate < today) throw invalid('Ngày cọc dự kiến không được trước hôm nay');
  const calc = computeSheet({
    priceVnd: Number(u.price_vnd), maintenanceVnd: typeof custom.phi_bao_tri === 'number' ? custom.phi_bao_tri : null,
    discounts, extraDiscountVnd: input.extraDiscountVnd, plan, depositDate, loanPct: input.loanPct, loanRatePct: input.loanRatePct, loanMonths: input.loanMonths,
  });
  const settings = await rePricingSettings(tx);
  const approval = approvalLevel(calc, discounts.filter((d) => d.needs_approval).map((d) => d.name), settings);
  return {
    input, project, unit: { id: u.id, sku: u.sku, name: u.name, floor: u.floor, block_id: u.block_id, block_name: u.block_name, custom },
    plan, discounts, calc, depositDate, unitsCount, returningCustomer, approval, settings,
  };
}

/** Thông tin căn in trên phiếu (đã che trường người xem không được thấy) */
async function unitFacts(tx: Tx, unit: Prepared['unit'], access?: DataAccess) {
  const c = ((await customRedactor(tx, 'product', access))({ custom: unit.custom }) as { custom: Record<string, unknown> }).custom ?? {};
  const num = (k: string) => (typeof c[k] === 'number' ? (c[k] as number) : null);
  const str = (k: string) => (typeof c[k] === 'string' ? (c[k] as string) : Array.isArray(c[k]) ? (c[k] as string[]).join(', ') : null);
  return {
    sku: unit.sku, name: unit.name, block: unit.block_name, floor: unit.floor, type: str('loai_can'), bedrooms: num('so_phong_ngu'), wc: num('so_wc'),
    areaNet: num('dt_thong_thuy'), areaGross: num('dt_tim_tuong'), landArea: num('dt_dat'), direction: str('huong_ban_cong') ?? str('huong_cua'), view: str('view'),
    priceBeforeVat: num('gia_truoc_vat'), vat: num('tien_vat'),
  };
}

/** Xem trước phiếu (không lưu): giá, lịch đợt, khoản vay, cần duyệt hay không. Kèm danh sách chiết khấu áp được hay chưa và lý do. */
export async function previewPriceSheet(tx: Tx, raw: unknown, access?: DataAccess) {
  const p = await prepare(tx, raw, access);
  const all = await listDiscounts(tx, p.project.id, { activeOnly: true });
  const ctx: DiscountContext = { planId: p.plan?.id ?? null, unitsCount: p.unitsCount, returningCustomer: p.returningCustomer, today: vnToday(), blockId: p.unit.block_id };
  return {
    project: p.project, unit: await unitFacts(tx, p.unit, access), plan: p.plan, calc: p.calc, depositDate: p.depositDate,
    approval: p.approval, unitsCount: p.unitsCount, returningCustomer: p.returningCustomer, settings: p.settings,
    availableDiscounts: all.map((d) => ({ ...d, blocker: discountBlocker(d, ctx) })),
    plans: await listPaymentPlans(tx, p.project.id, { activeOnly: true }),
  };
}

const sheetOut = (r: Record<string, any>) => ({
  id: r.id as string, code: r.code as string, project_id: r.project_id as string, product_id: r.product_id as string, contact_id: r.contact_id as string | null,
  plan_id: r.plan_id as string | null, discount_ids: r.discount_ids as string[], extra_discount_vnd: Number(r.extra_discount_vnd), extra_reason: r.extra_reason as string | null,
  deposit_date: r.deposit_date as string, price_vnd: Number(r.price_vnd), discount_vnd: Number(r.discount_vnd), net_vnd: Number(r.net_vnd), discount_pct: Number(r.discount_pct),
  status: (['ready', 'approved'].includes(r.status) && r.valid_until && r.valid_until < vnToday() ? 'expired' : r.status) as SheetStatus, approval_level: r.approval_level as 'manager' | 'owner' | null, approval_reason: r.approval_reason as string | null,
  decided_by: r.decided_by as string | null, decided_at: r.decided_at as Date | null, decision_note: r.decision_note as string | null,
  sent_at: r.sent_at as Date | null, valid_until: r.valid_until as string | null, created_by: r.created_by as string | null, created_at: r.created_at as Date,
  snapshot: r.snapshot as SheetSnapshot,
  sku: r.sku as string | undefined, project_name: r.project_name as string | undefined, contact_name: r.contact_name as string | null | undefined,
  created_by_name: r.created_by_name as string | null | undefined, decided_by_name: r.decided_by_name as string | null | undefined,
});
/** expired: phiếu dùng được (ready, approved) đã quá hạn hiệu lực, chỉ là trạng thái hiển thị */
export type SheetStatus = 'ready' | 'pending' | 'approved' | 'rejected' | 'cancelled' | 'expired';
export const SHEET_STATUS_LABEL: Record<SheetStatus, string> = { ready: 'Dùng được', pending: 'Chờ duyệt', approved: 'Đã duyệt', rejected: 'Bị từ chối', cancelled: 'Đã huỷ', expired: 'Hết hạn' };
export interface SheetSnapshot {
  project: Prepared['project']; unit: Awaited<ReturnType<typeof unitFacts>>; plan: { id: string; name: string; kind: string; note: string | null } | null;
  calc: SheetCalc; depositDate: string; contactName: string | null; createdByName: string | null;
}

async function approvers(tx: Tx, level: 'manager' | 'owner') {
  return (await tx.selectFrom('users').select('id').where('role', 'in', level === 'owner' ? ['owner'] : ['owner', 'manager'])
    .where('status', 'not in', ['locked', 'left', 'expired']).execute()).map((u) => u.id);
}

/** Lưu phiếu tính giá. Cần duyệt thì vào hàng chờ và báo người duyệt; không cần thì dùng được ngay. */
export async function createPriceSheet(tx: Tx, tenantId: string, raw: unknown, actor: Actor, opts: { access?: DataAccess } = {}) {
  const p = await prepare(tx, raw, opts.access);
  const contactName = p.input.contactId ? (await tx.selectFrom('contacts').select('full_name').where('id', '=', p.input.contactId).executeTakeFirst())?.full_name ?? null : null;
  const createdByName = actor.type === 'user' ? (await tx.selectFrom('users').select('full_name').where('id', '=', actor.id).executeTakeFirst())?.full_name ?? null : null;
  const snapshot: SheetSnapshot = {
    project: p.project, unit: await unitFacts(tx, p.unit, undefined), plan: p.plan && { id: p.plan.id, name: p.plan.name, kind: p.plan.kind, note: p.plan.note },
    calc: p.calc, depositDate: p.depositDate, contactName, createdByName,
  };
  const status: SheetStatus = p.approval.level ? 'pending' : 'ready';
  const row = await tx.insertInto('re_price_sheets').values({
    tenant_id: tenantId, id: newId(), code: orderCode(new Date(), 'PTG'), project_id: p.project.id, product_id: p.unit.id, contact_id: p.input.contactId,
    plan_id: p.plan?.id ?? null, discount_ids: p.discounts.map((d) => d.id), extra_discount_vnd: p.calc.extraDiscountVnd, extra_reason: p.input.extraReason,
    units_count: p.unitsCount, returning_customer: p.returningCustomer, deposit_date: p.depositDate,
    loan_pct: p.calc.loan?.loanPct ?? null, loan_rate_pct: p.calc.loan?.ratePct ?? null, loan_months: p.calc.loan?.months ?? null,
    price_vnd: p.calc.priceVnd, discount_vnd: p.calc.discountVnd, net_vnd: p.calc.netVnd, discount_pct: p.calc.discountPct, snapshot: json(snapshot),
    status, approval_level: p.approval.level, approval_reason: p.approval.reason, valid_until: addDays(vnToday(), p.settings.sheetValidDays),
    created_by: actor.type === 'user' ? actor.id : null,
  }).returningAll().executeTakeFirstOrThrow();
  await audit(tx, tenantId, actor, 're.price_sheet_create', 're_price_sheets', row.id, null, { code: row.code, net: p.calc.netVnd, status });
  if (status === 'pending') {
    const fmt = new Intl.NumberFormat('vi-VN');
    for (const u of await approvers(tx, p.approval.level!)) {
      if (u === actor.id) continue;
      await tx.insertInto('notifications').values({
        tenant_id: tenantId, id: newId(), user_id: u, title: `Duyệt chiết khấu căn ${p.unit.sku} (${row.code})`.slice(0, 200),
        body: `${createdByName ?? 'Nhân viên'} xin chiết khấu thêm ${fmt.format(p.calc.extraDiscountVnd)} ₫. ${p.approval.reason ?? ''}`.slice(0, 1000), link: `/projects/price-sheets?status=pending`,
      }).execute();
    }
  }
  if (p.input.contactId) await addTimeline(tx, tenantId, p.input.contactId, 'price_sheet.created', `Phiếu tính giá ${row.code} căn ${p.unit.sku}: ${new Intl.NumberFormat('vi-VN').format(p.calc.netVnd)} ₫${status === 'pending' ? ' (chờ duyệt chiết khấu)' : ''}`, actor, row.id);
  return sheetOut(row);
}

export const PriceSheetFilter = z.object({
  status: z.enum(['ready', 'pending', 'approved', 'rejected', 'cancelled', 'expired', 'all']).default('all'),
  projectId: uuid.optional(),
  contactId: uuid.optional(),
  productId: uuid.optional(),
  mine: z.enum(['true', 'false']).optional(),
});

/** Người chỉ xem dữ liệu của mình (scope own): thấy phiếu mình lập và phiếu của khách mình phụ trách */
function sheetScope(access?: DataAccess) {
  return (eb: any) => {
    if (!access || access.scope === 'all') return eb.val(true);
    return eb.or([eb('s.created_by', '=', access.userId), eb('s.contact_id', 'in', eb.selectFrom('contacts').select('id').where(contactScope(access)))]);
  };
}

export async function listPriceSheets(tx: Tx, raw: unknown, access?: DataAccess) {
  const f = PriceSheetFilter.parse(raw ?? {});
  let q = tx.selectFrom('re_price_sheets as s').innerJoin('products as p', 'p.id', 's.product_id').innerJoin('re_projects as pj', 'pj.id', 's.project_id')
    .leftJoin('contacts as c', 'c.id', 's.contact_id').leftJoin('users as u', 'u.id', 's.created_by').leftJoin('users as d', 'd.id', 's.decided_by')
    .selectAll('s').select(['p.sku', 'pj.name as project_name', 'c.full_name as contact_name', 'u.full_name as created_by_name', 'd.full_name as decided_by_name'])
    .where(sheetScope(access));
  // K1 (sau thử BĐS 3): phiếu dùng được mà quá hạn hiển thị và lọc là "Hết hạn"
  const today = vnToday();
  if (f.status === 'expired') q = q.where('s.status', 'in', ['ready', 'approved']).where('s.valid_until', '<', today);
  else if (f.status === 'ready' || f.status === 'approved') q = q.where('s.status', '=', f.status).where((eb) => eb.or([eb('s.valid_until', 'is', null), eb('s.valid_until', '>=', today)]));
  else if (f.status !== 'all') q = q.where('s.status', '=', f.status);
  if (f.projectId) q = q.where('s.project_id', '=', f.projectId);
  if (f.contactId) q = q.where('s.contact_id', '=', f.contactId);
  if (f.productId) q = q.where('s.product_id', '=', f.productId);
  if (f.mine === 'true' && access) q = q.where('s.created_by', '=', access.userId);
  const rows = await q.orderBy('s.created_at', 'desc').limit(300).execute();
  return rows.map(sheetOut);
}

export async function getPriceSheet(tx: Tx, id: string, access?: DataAccess) {
  const r = await tx.selectFrom('re_price_sheets as s').innerJoin('products as p', 'p.id', 's.product_id').innerJoin('re_projects as pj', 'pj.id', 's.project_id')
    .leftJoin('contacts as c', 'c.id', 's.contact_id').leftJoin('users as u', 'u.id', 's.created_by').leftJoin('users as d', 'd.id', 's.decided_by')
    .selectAll('s').select(['p.sku', 'pj.name as project_name', 'c.full_name as contact_name', 'u.full_name as created_by_name', 'd.full_name as decided_by_name'])
    .where('s.id', '=', id).where(sheetScope(access)).executeTakeFirst();
  if (!r) throw notFound('phiếu tính giá');
  return sheetOut(r);
}

export const DecideSheetInput = z.object({ approve: z.boolean(), note: z.string().trim().max(500).nullish().transform((v) => v || null) })
  .refine((v) => v.approve || !!v.note, { message: 'Từ chối cần ghi lý do cho sale', path: ['note'] });

/** Duyệt hai cấp: phiếu mức quản lý thì quản lý hoặc chủ duyệt; mức chủ thì chỉ chủ. Người lập không tự duyệt phiếu của mình (trừ chủ). */
export async function decidePriceSheet(tx: Tx, tenantId: string, id: string, raw: unknown, actor: Actor, opts: { role: string }) {
  const v = DecideSheetInput.parse(raw);
  const s = await tx.selectFrom('re_price_sheets').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
  if (!s) throw notFound('phiếu tính giá');
  if (s.status !== 'pending') throw invalid(`Phiếu đang "${SHEET_STATUS_LABEL[s.status as SheetStatus]}", không cần duyệt`);
  const can = opts.role === 'owner' || (opts.role === 'manager' && s.approval_level === 'manager');
  if (!can) throw new DomainError('forbidden', s.approval_level === 'owner' ? 'Chiết khấu vượt ngưỡng quản lý, chỉ Chủ cửa hàng duyệt được' : 'Chỉ Quản lý hoặc Chủ cửa hàng duyệt chiết khấu');
  if (opts.role !== 'owner' && s.created_by === actor.id) throw new DomainError('forbidden', 'Không tự duyệt phiếu mình lập');
  const row = await tx.updateTable('re_price_sheets').set({ status: v.approve ? 'approved' : 'rejected', decided_by: actor.id, decided_at: new Date(), decision_note: v.note })
    .where('id', '=', id).returningAll().executeTakeFirstOrThrow();
  await audit(tx, tenantId, actor, v.approve ? 're.price_sheet_approve' : 're.price_sheet_reject', 're_price_sheets', id, { status: s.status }, { status: row.status, note: v.note });
  if (s.created_by && s.created_by !== actor.id) {
    await tx.insertInto('notifications').values({
      tenant_id: tenantId, id: newId(), user_id: s.created_by, title: `Phiếu ${s.code} ${v.approve ? 'đã được duyệt' : 'bị từ chối'}`,
      body: v.note ?? (v.approve ? 'Đã in và gửi khách được' : ''), link: `/projects/price-sheets/${id}`,
    }).execute();
  }
  if (s.contact_id) await addTimeline(tx, tenantId, s.contact_id, v.approve ? 'price_sheet.approved' : 'price_sheet.rejected', `Phiếu tính giá ${s.code} ${v.approve ? 'được duyệt chiết khấu' : `bị từ chối chiết khấu${v.note ? `: ${v.note}` : ''}`}`, actor, id);
  return sheetOut(row);
}

export async function cancelPriceSheet(tx: Tx, tenantId: string, id: string, actor: Actor, access?: DataAccess) {
  const s = await getPriceSheet(tx, id, access);
  if (s.status === 'cancelled') return s;
  const row = await tx.updateTable('re_price_sheets').set({ status: 'cancelled' }).where('id', '=', id).returningAll().executeTakeFirstOrThrow();
  await audit(tx, tenantId, actor, 're.price_sheet_cancel', 're_price_sheets', id, { status: s.status }, { status: 'cancelled' });
  return sheetOut(row);
}

/** Phiếu in, gửi khách được: dùng được ngay hoặc đã duyệt, còn hạn */
export function assertSheetUsable(s: Pick<ReturnType<typeof sheetOut>, 'status' | 'code' | 'valid_until'>) {
  if (s.status === 'pending') throw invalid(`Phiếu ${s.code} đang chờ duyệt chiết khấu, chưa in hay gửi khách được`);
  if (s.status === 'rejected') throw invalid(`Phiếu ${s.code} bị từ chối chiết khấu; lập phiếu mới`);
  if (s.status === 'cancelled') throw invalid(`Phiếu ${s.code} đã huỷ`);
  if (s.valid_until && s.valid_until < vnToday()) throw invalid(`Phiếu ${s.code} đã hết hạn ngày ${fmtDate(s.valid_until)}; lập phiếu mới theo giá hiện hành`);
}

/** Tin nhắn gửi khách (Zalo, SMS do người dùng dán; kênh ngoài đang giả lập) từ bản chụp phiếu */
export function priceSheetText(s: Pick<ReturnType<typeof sheetOut>, 'code' | 'snapshot' | 'valid_until'>) {
  const f = (n: number) => new Intl.NumberFormat('vi-VN').format(n);
  const ty = (n: number) => `${new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 3 }).format(n / 1e9)} tỷ`;
  const { unit, calc, plan, project } = s.snapshot;
  const lines = [
    `PHIẾU TÍNH GIÁ ${s.code} · Dự án ${project.name}`,
    `Căn ${unit.sku}${unit.block ? ` · Block ${unit.block}` : ''}${unit.floor ? ` · Tầng ${unit.floor}` : ''}${unit.type ? ` · ${unit.type}` : ''}${unit.areaNet ? ` · ${f(unit.areaNet)} m² thông thủy` : ''}`,
    `Giá niêm yết: ${f(calc.priceVnd)} ₫`,
    ...calc.discounts.map((d) => `- ${d.name}${d.kind === 'percent' ? ` (${d.value}%)` : ''}: -${f(d.amountVnd)} ₫`),
    ...(calc.extraDiscountVnd ? [`- Chiết khấu thêm: -${f(calc.extraDiscountVnd)} ₫`] : []),
    `Giá sau chiết khấu: ${f(calc.netVnd)} ₫ (${ty(calc.netVnd)})${calc.maintenanceVnd ? ` + KPBT ${f(calc.maintenanceVnd)} ₫` : ''}`,
    ...(plan ? [`Phương án: ${plan.name}`, ...calc.schedule.map((r) => `${r.no}. ${r.label}: ${f(r.amountVnd)} ₫ · ${r.dueDate ? fmtDate(r.dueDate) : r.dueText}${r.bankVnd ? ` (ngân hàng giải ngân ${f(r.bankVnd)} ₫)` : ''}`)] : []),
    ...(calc.loan ? [`Vay ${f(calc.loan.loanVnd)} ₫, ${calc.loan.months} tháng, lãi ${calc.loan.ratePct}%/năm: trả tháng đầu khoảng ${f(calc.loan.firstPaymentVnd)} ₫${calc.loan.graceMonths ? ` (sau ${calc.loan.graceMonths} tháng ân hạn)` : ''}`] : []),
    `Phiếu có hiệu lực đến ${s.valid_until ? fmtDate(s.valid_until) : '—'}. Số liệu vay là ước tính, theo phê duyệt của ngân hàng.`,
  ];
  return lines.join('\n');
}

/** Gửi khách: ghi lịch sử khách, đánh dấu đã gửi. PDF do bên gọi tạo và lưu vào hồ sơ khách (cần kho tệp). */
export async function markPriceSheetSent(tx: Tx, tenantId: string, id: string, raw: unknown, actor: Actor, access?: DataAccess) {
  const { contactId } = z.object({ contactId: uuid.nullish() }).parse(raw ?? {});
  const s = await getPriceSheet(tx, id, access);
  assertSheetUsable(s);
  const to = contactId ?? s.contact_id;
  if (to) {
    const ct = await tx.selectFrom('contacts').select('id').where('id', '=', to).where('deleted_at', 'is', null).where(contactScope(access)).executeTakeFirst();
    if (!ct) throw notFound('khách hàng');
    if (!s.contact_id) await tx.updateTable('re_price_sheets').set({ contact_id: to }).where('id', '=', id).execute();
    await addTimeline(tx, tenantId, to, 'price_sheet.sent', `Gửi phiếu tính giá ${s.code} căn ${s.snapshot.unit.sku}: ${new Intl.NumberFormat('vi-VN').format(s.net_vnd)} ₫`, actor, id);
  }
  await tx.updateTable('re_price_sheets').set({ sent_at: new Date() }).where('id', '=', id).execute();
  await audit(tx, tenantId, actor, 're.price_sheet_send', 're_price_sheets', id, null, { contactId: to ?? null });
  return { ...(await getPriceSheet(tx, id, access)), text: priceSheetText(s), contactId: to ?? null };
}

export async function getRePricingSettings(tx: Tx) { return rePricingSettings(tx); }

/** Chính sách mẫu của gói bất động sản: ba phương án (tiến độ, thanh toán nhanh, vay) và năm chiết khấu thường gặp */
export async function seedSamplePricing(tx: Tx, tenantId: string, projectId: string, actor: Actor) {
  const days = (d: number) => ({ type: 'days' as const, days: d });
  const ms = (m: string) => ({ type: 'milestone' as const, milestone: m });
  const standard = await savePaymentPlan(tx, tenantId, projectId, null, {
    name: 'Chuẩn theo tiến độ', kind: 'standard', note: 'Thanh toán theo tiến độ xây dựng (mẫu)',
    installments: [
      { label: 'Đặt cọc', amountVnd: 50_000_000, due: days(0) },
      { label: 'Đợt 1: ký HĐMB', percent: 20, due: days(15) },
      { label: 'Đợt 2', percent: 15, due: ms('Xong móng') },
      { label: 'Đợt 3', percent: 15, due: ms('Cất nóc') },
      { label: 'Đợt 4', percent: 15, due: days(270) },
      { label: 'Đợt 5: nhận bàn giao', percent: 30, due: ms('Bàn giao căn hộ') },
      { label: 'Đợt 6: nhận sổ hồng', percent: 5, due: ms('Cấp sổ hồng') },
    ],
  }, actor);
  const fast = await savePaymentPlan(tx, tenantId, projectId, null, {
    name: 'Thanh toán nhanh 95%', kind: 'fast', note: 'Thanh toán 95% trong 30 ngày, hưởng chiết khấu thanh toán nhanh (mẫu)',
    installments: [
      { label: 'Đặt cọc', amountVnd: 50_000_000, due: days(0) },
      { label: 'Đợt 1: thanh toán 95%', percent: 95, due: days(30) },
      { label: 'Đợt 2: nhận sổ hồng', percent: 5, due: ms('Cấp sổ hồng') },
    ],
  }, actor);
  await savePaymentPlan(tx, tenantId, projectId, null, {
    name: 'Vay ngân hàng 65%', kind: 'loan', note: 'Ngân hàng giải ngân 65%, chủ đầu tư hỗ trợ lãi suất 0% và ân hạn nợ gốc 18 tháng (mẫu)',
    loan: { bank: 'Ngân hàng liên kết (mẫu)', maxPct: 65, ratePct: 9.5, months: 300, graceMonths: 18 },
    installments: [
      { label: 'Đặt cọc', amountVnd: 50_000_000, due: days(0) },
      { label: 'Đợt 1: ký HĐMB', percent: 15, due: days(15) },
      { label: 'Đợt 2', percent: 15, due: days(60) },
      { label: 'Đợt 3: ngân hàng giải ngân', percent: 65, due: days(90), loan: true },
      { label: 'Đợt 4: nhận sổ hồng', percent: 5, due: ms('Cấp sổ hồng') },
    ],
  }, actor);
  await saveDiscount(tx, tenantId, projectId, null, { name: 'Thanh toán nhanh', kind: 'percent', value: 8, conditions: { planIds: [fast.id] } }, actor);
  await saveDiscount(tx, tenantId, projectId, null, { name: 'Mở bán đợt 1', kind: 'percent', value: 2, conditions: { validTo: addDays(vnToday(), 60) } }, actor);
  await saveDiscount(tx, tenantId, projectId, null, { name: 'Mua từ 2 căn', kind: 'percent', value: 1, conditions: { minUnits: 2 } }, actor);
  await saveDiscount(tx, tenantId, projectId, null, { name: 'Khách quen', kind: 'amount', value: 30_000_000, conditions: { returningCustomer: true } }, actor);
  await saveDiscount(tx, tenantId, projectId, null, { name: 'Người nhà chủ đầu tư', kind: 'percent', value: 3, stackable: false, needsApproval: true }, actor);
  return { standardId: standard.id, fastId: fast.id };
}
