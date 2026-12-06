import { newId, sql, type Tx } from '@crm/db';
import { z } from 'zod';
import { dealScope } from './deals';
import { invalid } from './errors';
import { leadScope } from './leads';
import { removeVietnameseTones } from './phone';
import { contactScope, taskScope, type DataAccess } from './scope';
import { canViewField, listCustomFields, type CustomEntity } from './custom-fields';

// ===================== M9 Hỏi đáp dữ liệu (A7): câu hỏi tiếng Việt → chỉ số trong danh mục → số liệu từ DB =====================
// LLM (hoặc bộ đọc từ khóa) chỉ chọn chỉ số, kỳ, cách chia nhóm trong danh mục cố định. Không có SQL tự do;
// mọi con số lấy từ DB trong transaction có RLS và phạm vi dữ liệu của người hỏi. Câu trả lời ghép từ số liệu, không để LLM viết số.

export const METRICS = {
  revenue: { label: 'Doanh thu', unit: 'vnd', dims: ['day', 'week', 'month', 'staff', 'source', 'branch', 'product', 'customer', 'custom'], entity: 'order' },
  orders: { label: 'Số đơn', unit: 'count', dims: ['day', 'week', 'month', 'staff', 'source', 'branch', 'product', 'customer', 'custom'], entity: 'order' },
  avg_order: { label: 'Giá trị đơn trung bình', unit: 'vnd', dims: ['day', 'week', 'month', 'staff', 'source', 'branch', 'custom'], entity: 'order' },
  new_contacts: { label: 'Khách hàng mới', unit: 'count', dims: ['day', 'week', 'month', 'staff', 'custom'], entity: 'contact' },
  new_leads: { label: 'Lead mới', unit: 'count', dims: ['day', 'week', 'month', 'staff', 'source', 'custom'], entity: 'lead' },
  won_deals: { label: 'Giá trị cơ hội thắng', unit: 'vnd', dims: ['day', 'week', 'month', 'staff', 'custom'], entity: 'deal' },
  tickets: { label: 'Ticket CSKH', unit: 'count', dims: ['day', 'week', 'month', 'staff', 'kind', 'custom'], entity: 'ticket' },
  invoices: { label: 'Hoá đơn đã phát hành', unit: 'count', dims: ['day', 'week', 'month', 'staff', 'branch', 'custom'], entity: 'order' },
  debt: { label: 'Công nợ phải thu', unit: 'vnd', dims: ['staff', 'customer', 'custom'], entity: 'order' },
} as const;
export type Metric = keyof typeof METRICS;
export const DIMENSIONS = ['none', 'day', 'week', 'month', 'staff', 'source', 'branch', 'product', 'customer', 'kind', 'custom'] as const;
export type Dimension = (typeof DIMENSIONS)[number];
export const DIMENSION_LABEL: Record<Dimension, string> = {
  none: 'Tổng', day: 'Ngày', week: 'Tuần', month: 'Tháng', staff: 'Nhân viên', source: 'Nguồn, kênh', branch: 'Chi nhánh', product: 'Sản phẩm', customer: 'Khách hàng', kind: 'Loại', custom: 'Trường tùy chỉnh',
};
export const PERIODS = ['today', 'yesterday', 'this_week', 'last_week', 'this_month', 'last_month', 'last_7_days', 'last_30_days', 'last_90_days', 'this_quarter', 'this_year', 'custom'] as const;
export type Period = (typeof PERIODS)[number];
const PERIOD_LABEL: Record<Period, string> = {
  today: 'hôm nay', yesterday: 'hôm qua', this_week: 'tuần này', last_week: 'tuần trước', this_month: 'tháng này', last_month: 'tháng trước',
  last_7_days: '7 ngày qua', last_30_days: '30 ngày qua', last_90_days: '90 ngày qua', this_quarter: 'quý này', this_year: 'năm nay', custom: '',
};

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const QueryPlan = z.object({
  metric: z.enum(Object.keys(METRICS) as [Metric, ...Metric[]]),
  period: z.enum(PERIODS).default('this_month'),
  from: isoDate.optional(),
  to: isoDate.optional(),
  groupBy: z.enum(DIMENSIONS).default('none'),
  /** So với kỳ liền trước cùng độ dài */
  compare: z.boolean().default(false),
  limit: z.number().int().min(1).max(50).default(10),
  /** Chia theo trường tùy chỉnh dạng lựa chọn, có/không (BĐS 1): mã trường của đối tượng chính, hoặc "contact.ma" cho trường của khách */
  field: z.string().regex(/^(contact\.)?[a-z][a-z0-9_]{0,39}$/).optional(),
}).superRefine((p, ctx) => {
  if (p.groupBy === 'custom' && !p.field) ctx.addIssue({ code: 'custom', path: ['field'], message: 'Chọn trường để chia nhóm' });
  if (p.groupBy !== 'none' && !(METRICS[p.metric].dims as readonly string[]).includes(p.groupBy)) {
    ctx.addIssue({ code: 'custom', path: ['groupBy'], message: `${METRICS[p.metric].label} không chia theo ${DIMENSION_LABEL[p.groupBy].toLowerCase()}` });
  }
  if (p.period === 'custom' && (!p.from || !p.to)) ctx.addIssue({ code: 'custom', path: ['from'], message: 'Chọn từ ngày, đến ngày' });
});
export type QueryPlan = z.infer<typeof QueryPlan>;

// ---------- Kỳ thời gian (giờ Việt Nam) ----------

const VN = 7 * 3_600_000;
const DAY = 86_400_000;
/** 00:00 giờ VN của ngày chứa `at` (trả về thời điểm UTC). */
const vnMidnight = (at: Date) => { const l = new Date(at.getTime() + VN); return new Date(Date.UTC(l.getUTCFullYear(), l.getUTCMonth(), l.getUTCDate()) - VN); };
const vnParts = (at: Date) => { const l = new Date(at.getTime() + VN); return { y: l.getUTCFullYear(), m: l.getUTCMonth(), d: l.getUTCDate(), dow: (l.getUTCDay() + 6) % 7 }; };
const vnDate = (y: number, m: number, d = 1) => new Date(Date.UTC(y, m, d) - VN);
const fmtDay = (at: Date) => new Date(at.getTime() + VN).toISOString().slice(0, 10);
const viDay = (s: string) => `${s.slice(8, 10)}/${s.slice(5, 7)}/${s.slice(0, 4)}`;

/** Khoảng [start, end) của kỳ, và kỳ liền trước cùng độ dài để so sánh. */
export function periodRange(p: Pick<QueryPlan, 'period' | 'from' | 'to'>, now = new Date()) {
  const today = vnMidnight(now);
  const { y, m, dow } = vnParts(now);
  let start: Date, end: Date, prevStart: Date, prevEnd: Date;
  switch (p.period) {
    case 'today': start = today; end = new Date(today.getTime() + DAY); break;
    case 'yesterday': start = new Date(today.getTime() - DAY); end = today; break;
    case 'this_week': start = new Date(today.getTime() - dow * DAY); end = new Date(today.getTime() + DAY); break;
    case 'last_week': end = new Date(today.getTime() - dow * DAY); start = new Date(end.getTime() - 7 * DAY); break;
    case 'this_month': start = vnDate(y, m); end = new Date(today.getTime() + DAY); prevStart = vnDate(y, m - 1); prevEnd = new Date(prevStart.getTime() + (end.getTime() - start.getTime())); break;
    case 'last_month': start = vnDate(y, m - 1); end = vnDate(y, m); prevStart = vnDate(y, m - 2); prevEnd = start; break;
    case 'last_7_days': end = new Date(today.getTime() + DAY); start = new Date(end.getTime() - 7 * DAY); break;
    case 'last_30_days': end = new Date(today.getTime() + DAY); start = new Date(end.getTime() - 30 * DAY); break;
    case 'last_90_days': end = new Date(today.getTime() + DAY); start = new Date(end.getTime() - 90 * DAY); break;
    case 'this_quarter': start = vnDate(y, m - (m % 3)); end = new Date(today.getTime() + DAY); prevStart = vnDate(y, m - (m % 3) - 3); prevEnd = new Date(prevStart.getTime() + (end.getTime() - start.getTime())); break;
    case 'this_year': start = vnDate(y, 0); end = new Date(today.getTime() + DAY); prevStart = vnDate(y - 1, 0); prevEnd = new Date(prevStart.getTime() + (end.getTime() - start.getTime())); break;
    case 'custom': {
      if (!p.from || !p.to || p.from > p.to) throw invalid('Từ ngày phải trước đến ngày');
      start = new Date(Date.parse(`${p.from}T00:00:00Z`) - VN); end = new Date(Date.parse(`${p.to}T00:00:00Z`) - VN + DAY);
      if (end.getTime() - start.getTime() > 366 * DAY) throw invalid('Chỉ xem tối đa 1 năm mỗi lần');
      break;
    }
  }
  prevEnd ??= start; prevStart ??= new Date(start.getTime() - (end.getTime() - start.getTime()));
  const first = fmtDay(start), last = fmtDay(new Date(end.getTime() - 1));
  const label = p.period === 'custom' ? `từ ${viDay(first)} đến ${viDay(last)}` : PERIOD_LABEL[p.period];
  return { start, end, prevStart, prevEnd: prevEnd!, label, from: first, to: last };
}

// ---------- Chạy truy vấn ----------

export interface QueryRow { key: string; label: string; value: number; count?: number }
export interface QueryResult {
  plan: QueryPlan; metric: string; unit: 'vnd' | 'count'; period: { label: string; from: string; to: string } | null
  total: number; previous: number | null; change: number | null; rows: QueryRow[]; answer: string
}

const n = (v: unknown) => Number(v ?? 0);
const LIVE_ORDER = ['draft', 'cancelled'];

/** Biểu thức nhóm theo thời gian (giờ VN). */
const timeKey = (col: string, dim: 'day' | 'week' | 'month') =>
  sql<string>`to_char(date_trunc(${sql.lit(dim)}, ${sql.ref(col)} at time zone 'Asia/Ho_Chi_Minh'), 'YYYY-MM-DD')`;

/** Một chỉ số trong một khoảng: tổng và các dòng theo nhóm. */
async function measure(tx: Tx, plan: QueryPlan, range: { start: Date; end: Date } | null, access: DataAccess | undefined, withRows: boolean, cf?: BreakdownField): Promise<{ total: number; rows: QueryRow[] }> {
  const dim = withRows ? plan.groupBy : 'none';
  const inRange = (col: string) => (eb: any) => (range ? eb.and([eb(col, '>=', range.start), eb(col, '<', range.end)]) : eb.lit(true));
  let q: any, value: any, count: any = sql<string>`count(*)`, timeCol: string, staffCol: string | null = null;

  switch (plan.metric) {
    case 'revenue': case 'orders': case 'avg_order': case 'debt': {
      q = tx.selectFrom('orders').innerJoin('contacts', 'contacts.id', 'orders.contact_id').where(contactScope(access)).where('orders.status', 'not in', LIVE_ORDER);
      timeCol = 'orders.created_at'; staffCol = 'orders.owner_id';
      if (plan.metric === 'debt') {
        q = q.where(sql<boolean>`orders.total_vnd > orders.paid_vnd`);
        value = sql<string>`coalesce(sum(orders.total_vnd - orders.paid_vnd), 0)`;
      } else {
        q = q.where(inRange('orders.created_at'));
        if (dim === 'product') {
          q = q.innerJoin('order_items as oi', 'oi.order_id', 'orders.id');
          value = plan.metric === 'orders' ? sql<string>`count(distinct orders.id)` : sql<string>`coalesce(sum(oi.line_total_vnd), 0)`;
          count = sql<string>`coalesce(sum(oi.quantity), 0)`;
        } else {
          value = plan.metric === 'orders' ? sql<string>`count(*)` : plan.metric === 'avg_order' ? sql<string>`coalesce(avg(orders.total_vnd), 0)` : sql<string>`coalesce(sum(orders.total_vnd), 0)`;
        }
      }
      break;
    }
    case 'new_contacts':
      q = tx.selectFrom('contacts').where(contactScope(access)).where('contacts.deleted_at', 'is', null).where(inRange('contacts.created_at'));
      value = sql<string>`count(*)`; timeCol = 'contacts.created_at'; staffCol = 'contacts.owner_id';
      break;
    case 'new_leads':
      q = tx.selectFrom('leads').innerJoin('contacts', 'contacts.id', 'leads.contact_id').where(leadScope(access)).where(inRange('leads.created_at'));
      value = sql<string>`count(*)`; timeCol = 'leads.created_at'; staffCol = 'leads.owner_id';
      break;
    case 'won_deals':
      q = tx.selectFrom('deals').innerJoin('contacts', 'contacts.id', 'deals.contact_id').where(dealScope(access)).where('deals.status', '=', 'won').where(inRange('deals.closed_at'));
      value = sql<string>`coalesce(sum(deals.amount_vnd), 0)`; timeCol = 'deals.closed_at'; staffCol = 'deals.owner_id';
      break;
    case 'tickets':
      q = tx.selectFrom('tickets').innerJoin('contacts', 'contacts.id', 'tickets.contact_id').where(contactScope(access)).where(inRange('tickets.created_at'));
      value = sql<string>`count(*)`; timeCol = 'tickets.created_at'; staffCol = 'tickets.assignee_id';
      break;
    case 'invoices':
      // Hoá đơn gốc đã phát hành (kể cả đã điều chỉnh, thay thế sau đó), theo ngày phát hành
      q = tx.selectFrom('invoices').innerJoin('orders', 'orders.id', 'invoices.order_id').innerJoin('contacts', 'contacts.id', 'invoices.contact_id').where(contactScope(access))
        .where('invoices.kind', '=', 'original').where('invoices.status', 'in', ['issued', 'adjusted', 'replaced']).where(inRange('invoices.issued_at'));
      value = sql<string>`count(*)`; timeCol = 'invoices.issued_at'; staffCol = 'invoices.issued_by';
      break;
  }

  const totalRow = await (dim === 'product' && plan.metric !== 'orders'
    ? q.select([sql<string>`coalesce(sum(oi.line_total_vnd), 0)`.as('v')])
    : dim === 'product' ? q.select([sql<string>`count(distinct orders.id)`.as('v')]) : q.select([value.as('v')])).executeTakeFirst();
  const total = n(totalRow?.v);
  if (dim === 'none') return { total, rows: [] };

  let key: any, label: any, order: 'time' | 'value' = 'value';
  switch (dim) {
    case 'day': case 'week': case 'month': key = timeKey(timeCol!, dim); label = key; order = 'time'; break;
    case 'staff':
      q = q.leftJoin('users as su', 'su.id', staffCol!);
      key = sql<string>`coalesce(${sql.ref(staffCol!)}::text, 'none')`; label = sql<string>`coalesce(su.full_name, 'Chưa giao')`; break;
    case 'source':
      key = plan.metric === 'new_leads' ? sql<string>`leads.source` : sql<string>`orders.source`; label = key; break;
    case 'branch':
      q = q.leftJoin('branches as br', 'br.id', 'orders.branch_id');
      key = sql<string>`coalesce(orders.branch_id::text, 'none')`; label = sql<string>`coalesce(br.name, 'Không chi nhánh')`; break;
    case 'product':
      key = sql<string>`oi.product_id::text`; label = sql<string>`max(coalesce(oi.product_name, oi.sku, 'Sản phẩm'))`; break;
    case 'customer':
      key = sql<string>`contacts.id::text`; label = sql<string>`max(contacts.full_name)`; break;
    case 'kind':
      key = sql<string>`tickets.kind`; label = key; break;
    case 'custom': {
      const v = sql`${sql.ref(`${cf!.table}.custom`)}->${cf!.key}`;
      if (cf!.type === 'multiselect') {
        // Mỗi lựa chọn một nhóm: bản ghi chọn nhiều giá trị được tính vào từng nhóm
        q = q.leftJoinLateral(() => sql`jsonb_array_elements_text(case when jsonb_typeof(${v}) = 'array' then ${v} else '[]'::jsonb end)`.as('cfv'), (j: any) => j.onTrue());
        key = sql<string>`coalesce(cfv::text, 'none')`;
      } else {
        key = sql<string>`coalesce(nullif(${sql.ref(`${cf!.table}.custom`)}->>${cf!.key}, ''), 'none')`;
      }
      label = key; break;
    }
  }
  let rq = q.select([key.as('k'), (dim === 'product' || dim === 'customer' ? label : sql`min(${label})`).as('l'), value.as('v'), count.as('c')]).groupBy(sql`1`);
  rq = order === 'time' ? rq.orderBy(sql`1`) : rq.orderBy(sql`3`, 'desc').limit(plan.limit);
  const rows = (await rq.execute()) as { k: string; l: string; v: string; c: string }[];
  return { total, rows: rows.map((r) => ({ key: r.k, label: dim === 'custom' ? customLabel(cf!, r.k) : labelOf(dim, r.k, r.l), value: n(r.v), ...(dim === 'product' ? { count: n(r.c) } : {}) })) };
}

/** Trường tùy chỉnh dùng để chia nhóm, đã kiểm quyền xem */
interface BreakdownField { table: 'orders' | 'contacts' | 'leads' | 'deals' | 'tickets'; key: string; type: string; label: string }
const BREAKDOWN_TYPES = ['select', 'multiselect', 'boolean'];
const ENTITY_TABLE: Record<string, BreakdownField['table']> = { order: 'orders', contact: 'contacts', lead: 'leads', deal: 'deals', ticket: 'tickets' };
const customLabel = (f: BreakdownField, k: string) => (k === 'none' ? 'Chưa điền' : f.type === 'boolean' ? (k === 'true' ? 'Có' : 'Không') : k);

/** Trường chia nhóm được: dạng lựa chọn hoặc có/không, người xem được phép thấy (trường nhạy cảm, giới hạn vai trò thì không). */
export async function breakdownFields(tx: Tx, metric: Metric, access: DataAccess | undefined) {
  const own = METRICS[metric].entity as CustomEntity;
  const out: { key: string; label: string }[] = [];
  for (const entity of own === 'contact' ? ['contact'] as const : [own, 'contact'] as const) {
    for (const d of await listCustomFields(tx, entity)) {
      if (!BREAKDOWN_TYPES.includes(d.type) || !canViewField(d, access)) continue;
      out.push({ key: entity === own ? d.key : `contact.${d.key}`, label: entity === own ? d.label : `Khách: ${d.label}` });
    }
  }
  return out;
}

async function resolveBreakdown(tx: Tx, plan: QueryPlan, access: DataAccess | undefined): Promise<BreakdownField | undefined> {
  if (plan.groupBy !== 'custom') return undefined;
  const [entity, key] = plan.field!.startsWith('contact.') ? ['contact', plan.field!.slice(8)] : [METRICS[plan.metric].entity, plan.field!];
  const d = (await listCustomFields(tx, entity as CustomEntity)).find((x) => x.key === key);
  if (!d || !BREAKDOWN_TYPES.includes(d.type)) throw invalid('Chỉ chia nhóm theo trường dạng lựa chọn hoặc có/không');
  if (!canViewField(d, access)) throw invalid(`Không có quyền xem trường "${d.label}"`);
  return { table: ENTITY_TABLE[entity]!, key, type: d.type, label: d.label };
}

const SOURCE_LABEL: Record<string, string> = {
  manual: 'Nhân viên tạo', chat: 'AI chat', lead: 'Từ lead', deal: 'Từ cơ hội', quote: 'Từ báo giá', api: 'API', web_form: 'Form web', zalo: 'Zalo', facebook: 'Facebook', phone: 'Điện thoại', referral: 'Giới thiệu', walk_in: 'Khách đến cửa hàng',
};
const KIND_LABEL: Record<string, string> = { complaint: 'Khiếu nại', return: 'Trả hàng', exchange: 'Đổi hàng', refund: 'Hoàn tiền', warranty: 'Bảo hành', question: 'Hỏi đáp', other: 'Khác' };
function labelOf(dim: Dimension, key: string, label: string) {
  if (dim === 'day') return viDay(key);
  if (dim === 'week') return `Tuần từ ${viDay(key)}`;
  if (dim === 'month') return `Tháng ${key.slice(5, 7)}/${key.slice(0, 4)}`;
  if (dim === 'source') return SOURCE_LABEL[key] ?? key;
  if (dim === 'kind') return KIND_LABEL[key] ?? key;
  return label;
}

const money = (v: number) => `${Math.round(v).toLocaleString('vi-VN')}đ`;
export const formatValue = (unit: 'vnd' | 'count', v: number) => (unit === 'vnd' ? money(v) : Math.round(v).toLocaleString('vi-VN'));

/** Chạy kế hoạch truy vấn đã kiểm (phạm vi dữ liệu của người hỏi), ghép câu trả lời từ số liệu. */
export async function runQueryPlan(tx: Tx, raw: unknown, access: DataAccess | undefined, now = new Date()): Promise<QueryResult> {
  const plan = QueryPlan.parse(raw);
  const def = METRICS[plan.metric];
  const snapshot = plan.metric === 'debt';
  const r = snapshot ? null : periodRange(plan, now);
  const cf = await resolveBreakdown(tx, plan, access);
  const cur = await measure(tx, plan, r, access, true, cf);
  let previous: number | null = null, change: number | null = null;
  if (plan.compare && r) {
    previous = (await measure(tx, { ...plan, groupBy: 'none' }, { start: r.prevStart, end: r.prevEnd }, access, false)).total;
    change = previous ? Math.round(((cur.total - previous) / previous) * 1000) / 10 : null;
  }
  const unit = def.unit;
  let answer = `${def.label}${r ? ` ${r.label}` : ' hiện tại'}: ${formatValue(unit, cur.total)}`;
  if (plan.compare && previous !== null) {
    answer += change === null ? ` (kỳ trước: ${formatValue(unit, previous)})` : `, ${change >= 0 ? 'tăng' : 'giảm'} ${Math.abs(change).toLocaleString('vi-VN')}% so với kỳ trước (${formatValue(unit, previous)})`;
  }
  answer += '.';
  if (cf) answer += ` Chia theo ${cf.label.toLowerCase()}${cf.type === 'multiselect' ? ' (bản ghi chọn nhiều giá trị được tính vào từng nhóm)' : ''}.`;
  if (cur.rows.length && plan.groupBy !== 'none' && !['day', 'week', 'month'].includes(plan.groupBy)) {
    const top = cur.rows[0]!;
    answer += ` Cao nhất: ${top.label} (${formatValue(unit, top.value)}${top.count !== undefined ? `, ${top.count.toLocaleString('vi-VN')} sản phẩm` : ''}).`;
  }
  return { plan, metric: def.label, unit, period: r ? { label: r.label, from: r.from, to: r.to } : null, total: cur.total, previous, change, rows: cur.rows, answer };
}

// ---------- Đọc câu hỏi bằng từ khóa (dự phòng khi không có LLM hoặc LLM trả sai) ----------

const has = (t: string, re: RegExp) => re.test(t);

/** Đọc câu hỏi tiếng Việt (có dấu hoặc không) thành kế hoạch truy vấn. Không hiểu thì null. */
export function parseQuestion(text: string, now = new Date()): QueryPlan | null {
  const t = ` ${removeVietnameseTones(text).toLowerCase().replace(/[^a-z0-9/\s]/g, ' ').replace(/\s+/g, ' ')} `;
  let metric: Metric | null = null;
  let groupBy: Dimension = 'none';
  if (has(t, /\b(cong no|no phai thu|chua thanh toan|con no|khach no|dang no|no nhieu|no bao nhieu)\b/)) metric = 'debt';
  else if (has(t, /\b(ticket|khieu nai|phan nan|doi tra|cskh)\b/)) metric = 'tickets';
  else if (has(t, /\b(hoa don|xuat hoa don|hd dien tu)\b/)) metric = 'invoices';
  else if (has(t, /\b(gia tri (don )?trung binh|trung binh moi don|aov)\b/)) metric = 'avg_order';
  else if (has(t, /\b(lead|khach tiem nang)\b/)) metric = 'new_leads';
  else if (has(t, /\b(co hoi|deal)\b/) && has(t, /\b(thang|chot|won|thanh cong)\b/)) metric = 'won_deals';
  else if (has(t, /\b(khach (hang )?moi|them bao nhieu khach)\b/)) metric = 'new_contacts';
  else if (has(t, /\b(so don|bao nhieu don|may don|don hang)\b/) && !has(t, /\b(doanh thu|doanh so)\b/)) metric = 'orders';
  else if (has(t, /\b(doanh thu|doanh so|ban duoc|thu duoc|ban chay|mua nhieu|bao nhieu tien)\b/)) metric = 'revenue';
  if (!metric) return null;

  if (has(t, /\b(san pham|mat hang|ban chay)\b/)) groupBy = 'product';
  else if (has(t, /\b(khach nao|khach hang nao|mua nhieu nhat|top khach|theo khach)\b/)) groupBy = 'customer';
  else if (has(t, /\b(nhan vien|nguoi ban|sale|ai ban|theo nguoi|phu trach)\b/)) groupBy = 'staff';
  else if (has(t, /\b(nguon|kenh)\b/)) groupBy = 'source';
  else if (has(t, /\b(chi nhanh|cua hang nao)\b/)) groupBy = 'branch';
  else if (has(t, /\b(loai)\b/) && metric === 'tickets') groupBy = 'kind';
  else if (has(t, /\b(theo ngay|tung ngay|moi ngay|hang ngay)\b/)) groupBy = 'day';
  else if (has(t, /\b(theo tuan|tung tuan|moi tuan)\b/)) groupBy = 'week';
  else if (has(t, /\b(theo thang|tung thang|moi thang)\b/)) groupBy = 'month';
  if (groupBy !== 'none' && !(METRICS[metric].dims as readonly string[]).includes(groupBy)) {
    if (metric === 'avg_order' && (groupBy === 'product' || groupBy === 'customer')) metric = 'revenue';
    else groupBy = 'none';
  }

  let period: Period = 'this_month';
  let from: string | undefined, to: string | undefined;
  // Nhiều mốc trong câu ("tháng này so với tháng trước"): mốc nói trước là kỳ chính
  const PERIOD_RULES: [Period, RegExp][] = [
    ['today', /\b(hom nay|ngay hom nay)\b/], ['yesterday', /\bhom qua\b/], ['last_week', /\b(tuan truoc|tuan roi)\b/], ['this_week', /\btuan nay\b/],
    ['last_month', /\b(thang truoc|thang roi)\b/], ['this_month', /\bthang nay\b/], ['last_7_days', /\b(7 ngay|bay ngay|mot tuan qua)\b/],
    ['last_30_days', /\b(30 ngay|ba muoi ngay)\b/], ['last_90_days', /\b(90 ngay|3 thang qua|ba thang qua)\b/], ['this_quarter', /\bquy nay\b/], ['this_year', /\b(nam nay|tu dau nam)\b/],
    ['custom', /\bthang (\d{1,2})(?:\/(\d{4})| nam (\d{4}))?\b/],
  ];
  let best: { p: Period; at: number; m: RegExpMatchArray } | null = null;
  for (const [p, re] of PERIOD_RULES) {
    const m = t.match(re);
    if (m && m.index !== undefined && (!best || m.index < best.at)) best = { p, at: m.index, m };
  }
  if (best?.p === 'custom') {
    const month = Number(best.m[1]);
    if (month >= 1 && month <= 12) {
      const cur = vnParts(now);
      const year = Number(best.m[2] ?? best.m[3] ?? (month - 1 > cur.m ? cur.y - 1 : cur.y));
      period = 'custom';
      from = `${year}-${String(month).padStart(2, '0')}-01`;
      to = fmtDay(new Date(vnDate(year, month).getTime() - 1));
    }
  } else if (best) period = best.p;
  const compare = has(t, /\b(so voi|so sanh|tang hay giam|tang giam|thay doi)\b/);
  const r = QueryPlan.safeParse({ metric, period, from, to, groupBy, compare });
  return r.success ? r.data : null;
}

/** Danh mục gửi LLM để chọn (chỉ tên, không có dữ liệu). */
export function queryCatalogText() {
  const metrics = Object.entries(METRICS).map(([k, v]) => `- ${k}: ${v.label}; chia nhóm được: ${v.dims.join(', ')}`).join('\n');
  return `Chỉ số:\n${metrics}\nKỳ (period): ${PERIODS.join(', ')} (custom thì thêm from, to dạng YYYY-MM-DD)\ngroupBy: none hoặc một giá trị trong danh sách của chỉ số`;
}

/** Đọc JSON kế hoạch do LLM trả; sai danh mục thì null. */
export function parsePlanJson(text: string): QueryPlan | null {
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try { const r = QueryPlan.safeParse(JSON.parse(m[0])); return r.success ? r.data : null; } catch { return null; }
}

export const SAMPLE_QUESTIONS = [
  'Doanh thu tháng này so với tháng trước?',
  'Sản phẩm bán chạy nhất 30 ngày qua',
  'Doanh thu theo nhân viên tháng này',
  'Bao nhiêu đơn hàng hôm nay?',
  'Lead mới tuần này theo nguồn',
  'Khách nào đang nợ nhiều nhất?',
  'Ticket khiếu nại tháng này theo loại',
];

// ---------- A7: phát hiện bất thường, việc cần chú ý ----------

export interface Insight { key: string; severity: 'critical' | 'warning' | 'info'; title: string; detail: string; link: string; value: number }

/** Quét nhanh các tín hiệu cần chú ý trong phạm vi dữ liệu của người xem. Chỉ đọc. */
export async function detectInsights(tx: Tx, access: DataAccess | undefined, now = new Date()): Promise<Insight[]> {
  const out: Insight[] = [];
  const today = vnMidnight(now);
  const end = new Date(today.getTime() + DAY);
  const wk = (from: number, to: number) => tx.selectFrom('orders').innerJoin('contacts', 'contacts.id', 'orders.contact_id').where(contactScope(access))
    .where('orders.status', 'not in', LIVE_ORDER).where('orders.created_at', '>=', new Date(end.getTime() - from * DAY)).where('orders.created_at', '<', new Date(end.getTime() - to * DAY))
    .select([sql<string>`coalesce(sum(orders.total_vnd), 0)`.as('v'), sql<string>`count(*)`.as('c')]).executeTakeFirstOrThrow();
  const [cur, prev] = await Promise.all([wk(7, 0), wk(14, 7)]);
  const c = n(cur.v), p = n(prev.v);
  if (p > 0 && c < p * 0.7) {
    out.push({ key: 'revenue_drop', severity: c < p * 0.5 ? 'critical' : 'warning', title: `Doanh thu 7 ngày qua giảm ${Math.round((1 - c / p) * 100)}%`, detail: `${money(c)} so với ${money(p)} của 7 ngày trước đó`, link: '/ask?q=' + encodeURIComponent('Doanh thu theo ngày 30 ngày qua'), value: c - p });
  } else if (p > 0 && c > p * 1.3) {
    out.push({ key: 'revenue_up', severity: 'info', title: `Doanh thu 7 ngày qua tăng ${Math.round((c / p - 1) * 100)}%`, detail: `${money(c)} so với ${money(p)} của 7 ngày trước đó`, link: '/ask?q=' + encodeURIComponent('Sản phẩm bán chạy nhất 7 ngày qua'), value: c - p });
  }
  const stale = await tx.selectFrom('leads').innerJoin('contacts', 'contacts.id', 'leads.contact_id').where(leadScope(access)).where('leads.status', '=', 'new')
    .where('leads.first_contacted_at', 'is', null).where('leads.created_at', '<', new Date(now.getTime() - 2 * DAY)).select(sql<string>`count(*)`.as('c')).executeTakeFirstOrThrow();
  if (n(stale.c)) out.push({ key: 'leads_forgotten', severity: n(stale.c) >= 5 ? 'warning' : 'info', title: `${n(stale.c)} lead mới chưa ai liên hệ quá 2 ngày`, detail: 'Lead để lâu dễ mất khách. Giao lại hoặc gọi ngay.', link: '/leads?status=new', value: n(stale.c) });
  const deals = await tx.selectFrom('deals').innerJoin('contacts', 'contacts.id', 'deals.contact_id').where(dealScope(access)).where('deals.status', '=', 'open')
    .where('deals.stage_changed_at', '<', new Date(now.getTime() - 14 * DAY)).select([sql<string>`count(*)`.as('c'), sql<string>`coalesce(sum(deals.amount_vnd), 0)`.as('v')]).executeTakeFirstOrThrow();
  if (n(deals.c)) out.push({ key: 'deals_stuck', severity: 'info', title: `${n(deals.c)} cơ hội đứng yên quá 14 ngày`, detail: `Tổng giá trị ${money(n(deals.v))}`, link: '/pipeline', value: n(deals.c) });
  const debt = await tx.selectFrom('orders').innerJoin('contacts', 'contacts.id', 'orders.contact_id').where(contactScope(access)).where('orders.status', 'not in', LIVE_ORDER)
    .where(sql<boolean>`orders.total_vnd > orders.paid_vnd`).where('orders.created_at', '<', new Date(now.getTime() - 30 * DAY))
    .select([sql<string>`count(*)`.as('c'), sql<string>`coalesce(sum(orders.total_vnd - orders.paid_vnd), 0)`.as('v')]).executeTakeFirstOrThrow();
  if (n(debt.c)) out.push({ key: 'debt_overdue', severity: n(debt.v) >= 10_000_000 ? 'warning' : 'info', title: `${money(n(debt.v))} công nợ quá 30 ngày`, detail: `${n(debt.c)} đơn chưa thu đủ tiền`, link: '/payments', value: n(debt.v) });
  const tickets = await tx.selectFrom('tickets').innerJoin('contacts', 'contacts.id', 'tickets.contact_id').where(contactScope(access)).where('tickets.status', 'in', ['new', 'open', 'pending'])
    .where((eb) => eb.or([eb.and([eb('tickets.first_responded_at', 'is', null), eb('tickets.first_response_due', '<', now)]), eb('tickets.resolve_due', '<', now)]))
    .select(sql<string>`count(*)`.as('c')).executeTakeFirstOrThrow();
  if (n(tickets.c)) out.push({ key: 'tickets_late', severity: 'warning', title: `${n(tickets.c)} ticket CSKH đang trễ hạn`, detail: 'Khách khiếu nại chờ lâu dễ đánh giá xấu.', link: '/tickets?sla=breached', value: n(tickets.c) });
  const tasks = await tx.selectFrom('tasks').where(taskScope(access)).where('tasks.status', 'in', ['open', 'in_progress']).where('tasks.due_at', '<', today)
    .select(sql<string>`count(*)`.as('c')).executeTakeFirstOrThrow();
  if (n(tasks.c)) out.push({ key: 'tasks_overdue', severity: n(tasks.c) >= 10 ? 'warning' : 'info', title: `${n(tasks.c)} việc quá hạn từ hôm qua trở về trước`, detail: 'Xem và giao lại nếu người làm đang quá tải.', link: '/tasks', value: n(tasks.c) });
  const rank = { critical: 0, warning: 1, info: 2 };
  return out.sort((a, b) => rank[a.severity] - rank[b.severity]);
}

/**
 * A7 báo cáo tuần: sáng thứ Hai gửi chủ và quản lý danh sách việc cần chú ý (chỉ khi agent Phân tích bật).
 * Mỗi tuần một lần (kiểm theo thông báo đã gửi trong ngày).
 */
export async function weeklyInsightDigest(tx: Tx, tenantId: string, now = new Date()) {
  const cfg = await tx.selectFrom('agent_configs').select('autonomy').where('agent_key', '=', 'analytics').executeTakeFirst();
  if (!cfg || cfg.autonomy === 'off') return { sent: 0 };
  const title = 'Tuần này cần chú ý';
  const already = await tx.selectFrom('notifications').select('id').where('title', 'like', `${title}%`).where('created_at', '>=', vnMidnight(now)).executeTakeFirst();
  if (already) return { sent: 0 };
  const items = await detectInsights(tx, undefined, now);
  const revenue = await runQueryPlan(tx, { metric: 'revenue', period: 'last_week', compare: true }, undefined, now);
  const body = [revenue.answer.replace('tuần trước', 'tuần qua'), ...items.slice(0, 5).map((i) => `• ${i.title}`)].join('\n');
  const users = (await tx.selectFrom('users').select('id').where('role', 'in', ['owner', 'manager']).where('status', 'not in', ['locked', 'left', 'expired']).execute()).map((u) => u.id);
  for (const u of users) {
    await tx.insertInto('notifications').values({ tenant_id: tenantId, id: newId(), user_id: u, title: `${title} (${items.length} mục)`, body: body.slice(0, 1000), link: '/ask', created_at: now }).execute();
  }
  return { sent: users.length };
}
