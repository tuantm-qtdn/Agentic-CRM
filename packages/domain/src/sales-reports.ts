import { sql, type Tx } from '@crm/db';
import { z } from 'zod';
import { invalid } from './errors';
import { dealScope } from './deals';
import { leadScope, SOURCE_LABEL } from './leads';
import type { DataAccess } from './scope';

// ---------- M3 bước 3: báo cáo bán hàng (LP-10) ----------

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Ngày dạng YYYY-MM-DD');
export const SalesReportQuery = z.object({
  from: isoDate,
  to: isoDate,
  pipelineId: z.string().uuid().optional(),
});
type Q = z.infer<typeof SalesReportQuery>;

/** Khoảng [from 00:00, to+1 00:00) theo múi giờ cửa hàng. */
async function range(tx: Tx, q: Q) {
  if (q.from > q.to) throw invalid('Ngày bắt đầu phải trước ngày kết thúc');
  const days = (Date.parse(q.to) - Date.parse(q.from)) / 86_400_000;
  if (days > 366) throw invalid('Chỉ xem tối đa 1 năm mỗi lần');
  const tz = (await tx.selectFrom('tenants').select('timezone').executeTakeFirst())?.timezone ?? 'Asia/Ho_Chi_Minh';
  const r = await sql<{ a: Date; b: Date }>`select (${q.from}::date)::timestamp at time zone ${tz} as a, (${q.to}::date + 1)::timestamp at time zone ${tz} as b`.execute(tx);
  return { start: r.rows[0]!.a, end: r.rows[0]!.b, tz };
}
const n = (v: unknown) => Number(v ?? 0);
const rate = (a: number, b: number) => (b ? Math.round((a / b) * 1000) / 10 : null);

/**
 * Báo cáo bán hàng trong khoảng ngày:
 * - Phễu: lead tạo trong kỳ → đã chuyển (cơ hội hoặc đơn) → thắng (cơ hội thắng hoặc tạo đơn ngay).
 * - Tỷ lệ thắng theo nguồn lead, theo người phụ trách (cơ hội chốt trong kỳ).
 * - Lý do thua (cơ hội thua trong kỳ).
 * - Dự báo: cơ hội đang mở theo tháng dự kiến chốt, có trọng số theo xác suất.
 * - Tốc độ: thời gian trung bình ở mỗi giai đoạn (các lần rời giai đoạn trong kỳ).
 */
export async function salesReport(tx: Tx, q: Q, access?: DataAccess) {
  const { start, end, tz } = await range(tx, q);
  const pipelineFilter = (eb: any) => (q.pipelineId ? eb('deals.pipeline_id', '=', q.pipelineId) : eb.lit(true));

  // Phễu theo lead tạo trong kỳ
  const leadsQ = tx.selectFrom('leads').innerJoin('contacts', 'contacts.id', 'leads.contact_id').leftJoin('deals', 'deals.id', 'leads.converted_deal_id')
    .where(leadScope(access)).where('leads.created_at', '>=', start).where('leads.created_at', '<', end);
  const bySource = await leadsQ.select([
    'leads.source',
    sql<string>`count(*)`.as('leads'),
    sql<string>`count(*) filter (where leads.status = 'disqualified')`.as('disqualified'),
    sql<string>`count(*) filter (where leads.converted_deal_id is not null or leads.converted_order_id is not null)`.as('converted'),
    sql<string>`count(*) filter (where leads.converted_order_id is not null or deals.status = 'won')`.as('won'),
    sql<string>`coalesce(sum(deals.amount_vnd) filter (where deals.status = 'won'), 0)`.as('won_amount'),
  ]).groupBy('leads.source').execute();
  const sum = (k: keyof (typeof bySource)[number]) => bySource.reduce((a, r) => a + n(r[k]), 0);
  const funnel = { leads: sum('leads'), converted: sum('converted'), won: sum('won'), disqualified: sum('disqualified') };

  // Cơ hội tạo và chốt trong kỳ
  const dealsBase = () => tx.selectFrom('deals').innerJoin('contacts', 'contacts.id', 'deals.contact_id').where(dealScope(access)).where(pipelineFilter);
  const created = await dealsBase().where('deals.created_at', '>=', start).where('deals.created_at', '<', end)
    .select([sql<string>`count(*)`.as('n'), sql<string>`coalesce(sum(deals.amount_vnd), 0)`.as('amount')]).executeTakeFirst();
  const byOwner = await dealsBase().leftJoin('users as u', 'u.id', 'deals.owner_id')
    .where('deals.status', '<>', 'open').where('deals.closed_at', '>=', start).where('deals.closed_at', '<', end)
    .select([
      'deals.owner_id', 'u.full_name as owner_name',
      sql<string>`count(*) filter (where deals.status = 'won')`.as('won'),
      sql<string>`count(*) filter (where deals.status = 'lost')`.as('lost'),
      sql<string>`coalesce(sum(deals.amount_vnd) filter (where deals.status = 'won'), 0)`.as('won_amount'),
      sql<string>`avg(extract(epoch from deals.closed_at - deals.created_at)) filter (where deals.status = 'won')`.as('avg_cycle'),
    ]).groupBy(['deals.owner_id', 'u.full_name']).execute();
  const lostReasons = await dealsBase().leftJoin('sales_reasons as r', 'r.id', 'deals.lost_reason_id')
    .where('deals.status', '=', 'lost').where('deals.closed_at', '>=', start).where('deals.closed_at', '<', end)
    .select([sql<string>`coalesce(r.label, deals.lost_reason, 'Không rõ')`.as('label'), sql<string>`count(*)`.as('n'), sql<string>`coalesce(sum(deals.amount_vnd), 0)`.as('amount')])
    .groupBy(sql`coalesce(r.label, deals.lost_reason, 'Không rõ')`).orderBy(sql`count(*)`, 'desc').execute();

  // Dự báo: cơ hội đang mở theo tháng dự kiến chốt (giờ cửa hàng)
  const forecast = await dealsBase().innerJoin('pipeline_stages as s', 's.id', 'deals.stage_id').where('deals.status', '=', 'open')
    .select([
      sql<string | null>`to_char(deals.expected_close_date, 'YYYY-MM')`.as('month'),
      sql<string>`count(*)`.as('n'),
      sql<string>`coalesce(sum(deals.amount_vnd), 0)`.as('amount'),
      sql<string>`coalesce(sum(round(deals.amount_vnd * coalesce(deals.probability, s.probability) / 100.0)), 0)`.as('weighted'),
    ]).groupBy(sql`to_char(deals.expected_close_date, 'YYYY-MM')`).orderBy(sql`to_char(deals.expected_close_date, 'YYYY-MM')`, sql`asc nulls last`).execute();

  // Tốc độ qua giai đoạn
  const velocity = await tx.selectFrom('deal_stage_history as h').innerJoin('deals', 'deals.id', 'h.deal_id').innerJoin('contacts', 'contacts.id', 'deals.contact_id')
    .innerJoin('pipeline_stages as s', 's.id', 'h.from_stage_id')
    .where(dealScope(access)).where(pipelineFilter).where('h.changed_at', '>=', start).where('h.changed_at', '<', end).where('h.seconds_in_from', 'is not', null)
    .select(['s.id', 's.name', 's.position', 's.pipeline_id', sql<string>`count(*)`.as('n'), sql<string>`avg(h.seconds_in_from)`.as('avg_seconds')])
    .groupBy(['s.id', 's.name', 's.position', 's.pipeline_id']).orderBy('s.pipeline_id').orderBy('s.position').execute();

  const won = byOwner.reduce((a, r) => a + n(r.won), 0);
  const lost = byOwner.reduce((a, r) => a + n(r.lost), 0);
  return {
    period: { from: q.from, to: q.to, timezone: tz },
    funnel: {
      ...funnel,
      conversionRate: rate(funnel.converted, funnel.leads), winRate: rate(funnel.won, funnel.leads),
    },
    deals: {
      created: n(created?.n), createdAmount: n(created?.amount), won, lost, winRate: rate(won, won + lost),
      wonAmount: byOwner.reduce((a, r) => a + n(r.won_amount), 0),
    },
    bySource: bySource.map((r) => ({
      source: r.source, label: SOURCE_LABEL[r.source] ?? r.source, leads: n(r.leads), converted: n(r.converted), won: n(r.won), wonAmount: n(r.won_amount),
      winRate: rate(n(r.won), n(r.leads)),
    })).sort((a, b) => b.leads - a.leads),
    byOwner: byOwner.map((r) => ({
      ownerId: r.owner_id, ownerName: r.owner_name ?? 'Chưa giao', won: n(r.won), lost: n(r.lost), wonAmount: n(r.won_amount),
      winRate: rate(n(r.won), n(r.won) + n(r.lost)), avgCycleDays: r.avg_cycle == null ? null : Math.round((n(r.avg_cycle) / 86_400) * 10) / 10,
    })).sort((a, b) => b.wonAmount - a.wonAmount),
    lostReasons: lostReasons.map((r) => ({ label: r.label, count: n(r.n), amount: n(r.amount) })),
    forecast: forecast.map((r) => ({ month: r.month, count: n(r.n), amount: n(r.amount), weighted: n(r.weighted) })),
    velocity: velocity.map((r) => ({ stageId: r.id, stage: r.name, pipelineId: r.pipeline_id, moves: n(r.n), avgSeconds: Math.round(n(r.avg_seconds)), avgDays: Math.round((n(r.avg_seconds) / 86_400) * 10) / 10 })),
  };
}
