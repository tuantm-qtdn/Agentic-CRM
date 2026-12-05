import { conversationKey, createEvent, Topics, type Actor } from '@crm/contracts';
import { sql, type Tx } from '@crm/db';
import { enqueue } from '@crm/kafka';
import { z } from 'zod';
import { invalid, notFound } from './errors';
import { getInboxSettings } from './inbox';
import { contactScope, type DataAccess } from './scope';
import { businessHours, isOpen } from './workflow-engine';

// ===================== Ngữ cảnh hội thoại cho AI (A4 trong hộp thư) =====================

const SENDER: Record<string, string> = { contact: 'Khách', agent: 'AI', user: 'Nhân viên', system: 'Hệ thống' };
const MAX_TRANSCRIPT = 8000;

/**
 * Lời thoại gần nhất để đưa cho LLM tóm tắt hoặc gợi ý: chỉ tin khách và tin đã gửi, không ghi chú nội bộ, không nháp.
 * Không đưa SĐT, email, trường tùy chỉnh (nhất là trường nhạy cảm) của khách vào LLM; khách chỉ được gọi bằng tên.
 */
export async function conversationContext(tx: Tx, convId: string, access?: DataAccess, limit = 40) {
  const conv = await tx.selectFrom('conversations').innerJoin('contacts', 'contacts.id', 'conversations.contact_id')
    .select(['conversations.id', 'conversations.channel', 'conversations.contact_id', 'conversations.handoff_reason', 'contacts.full_name'])
    .where('conversations.id', '=', convId).where(contactScope(access)).executeTakeFirst();
  if (!conv) throw notFound('hội thoại');
  const msgs = (await tx.selectFrom('messages').select(['sender_type', 'text', 'kind', 'created_at'])
    .where('conversation_id', '=', convId).where('status', 'not in', ['draft', 'internal']).where('kind', '!=', 'system')
    .orderBy('created_at', 'desc').limit(limit).execute()).reverse();
  if (!msgs.some((m) => m.sender_type === 'contact')) throw invalid('Hội thoại chưa có tin nào của khách');
  const lines = msgs.map((m) => `${SENDER[m.sender_type] ?? m.sender_type}: ${m.text || `[${m.kind}]`}`);
  let transcript = lines.join('\n');
  if (transcript.length > MAX_TRANSCRIPT) transcript = `…\n${transcript.slice(-MAX_TRANSCRIPT)}`;
  const lastIn = [...msgs].reverse().find((m) => m.sender_type === 'contact');
  return { conv, transcript, lastCustomerText: lastIn?.text ?? '' };
}

/** Lưu tóm tắt (AI hoặc người sửa) để người nhận hội thoại không phải hỏi lại khách (US18). */
export async function saveConversationSummary(tx: Tx, tenantId: string, convId: string, summary: string, actor: Actor) {
  const text = summary.trim().slice(0, 2000);
  if (!text) throw invalid('Tóm tắt trống');
  const c = await tx.updateTable('conversations').set({ summary: text, summary_at: new Date() }).where('id', '=', convId).returning(['id', 'contact_id']).executeTakeFirst();
  if (!c) throw notFound('hội thoại');
  await enqueue(tx, Topics.ConversationUpdated, createEvent({
    type: Topics.ConversationUpdated, tenantId, actor, key: conversationKey(tenantId, convId), data: { conversationId: convId, contactId: c.contact_id, change: 'summarized' },
  }));
  return { summary: text };
}

/** Làm sạch đầu ra của LLM: bỏ dấu nháy bao ngoài, tiền tố "Nhân viên:", cắt độ dài. */
export function cleanAiText(text: string, max = 2000) {
  return text.trim().replace(/^```[\s\S]*?\n|```$/g, '').replace(/^(Nhân viên|Trả lời|Gợi ý)\s*:\s*/i, '').replace(/^["“](.*)["”]$/s, '$1').trim().slice(0, max);
}

// ===================== Tin tự động ngoài giờ làm việc =====================

const VN = 7 * 3_600_000;
const DAY_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;
const DAY_NAMES = ['Chủ nhật', 'thứ 2', 'thứ 3', 'thứ 4', 'thứ 5', 'thứ 6', 'thứ 7'];

/** Lần mở cửa kế tiếp, dạng "8:00 thứ 2". */
export function nextOpening(at: Date, hours: Partial<Record<(typeof DAY_KEYS)[number], [string, string]>>) {
  const local = new Date(at.getTime() + VN);
  const nowMin = local.getUTCHours() * 60 + local.getUTCMinutes();
  for (let i = 0; i < 8; i++) {
    const d = (local.getUTCDay() + i) % 7;
    const h = hours[DAY_KEYS[d]!];
    if (!h) continue;
    const [hh, mm] = h[0].split(':').map(Number);
    if (i === 0 && nowMin >= hh! * 60 + mm!) continue;
    const when = `${hh}:${String(mm).padStart(2, '0')}`;
    return i === 0 ? `${when} hôm nay` : i === 1 ? `${when} sáng mai` : `${when} ${DAY_NAMES[d]}`;
  }
  return '';
}

/**
 * Khách nhắn ngoài giờ mà không có AI trả lời (hội thoại đang cần người, hoặc AI tắt): gửi tin báo giờ mở cửa.
 * Mỗi hội thoại gửi tối đa một lần trong `repeatHours`. Trả về nội dung cần gửi (bên gọi gửi qua requestReply).
 */
export async function outOfHoursReply(tx: Tx, conv: { id: string; branch_id?: string | null; out_of_hours_sent_at?: Date | null }, needsHuman: boolean, now = new Date()) {
  const s = await getInboxSettings(tx, conv.branch_id);
  if (!s.outOfHours.enabled || (!needsHuman && s.outOfHours.onlyWhenNoAi)) return null;
  const hours = await businessHours(tx);
  if (isOpen(now, hours)) return null;
  if (conv.out_of_hours_sent_at && now.getTime() - new Date(conv.out_of_hours_sent_at).getTime() < s.outOfHours.repeatHours * 3_600_000) return null;
  const shop = (await tx.selectFrom('tenants').select('name').executeTakeFirst())?.name ?? '';
  const text = s.outOfHours.message.replaceAll('{ten_cua_hang}', shop).replaceAll('{gio_mo_cua}', nextOpening(now, hours)).trim();
  if (!text) return null;
  await tx.updateTable('conversations').set({ out_of_hours_sent_at: now }).where('id', '=', conv.id).execute();
  return text;
}

// ===================== Báo cáo hộp thư =====================

export const InboxReportQuery = z.object({
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Ngày dạng YYYY-MM-DD'),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Ngày dạng YYYY-MM-DD'),
  branchId: z.string().uuid().optional(),
});

const vnStart = (d: string) => new Date(`${d}T00:00:00+07:00`);

/**
 * Báo cáo hộp thư theo khoảng ngày tạo hội thoại (giờ Việt Nam): khối lượng theo kênh, theo ngày;
 * AI tự xử lý (không cần người), chuyển người; thời gian phản hồi, quá hạn; theo nhân viên phụ trách.
 */
export async function inboxReport(tx: Tx, raw: z.input<typeof InboxReportQuery>, access?: DataAccess) {
  const q = InboxReportQuery.parse(raw);
  const from = vnStart(q.from);
  const to = new Date(vnStart(q.to).getTime() + 86_400_000);
  if (to <= from) throw invalid('Ngày kết thúc phải sau ngày bắt đầu');
  if (to.getTime() - from.getTime() > 366 * 86_400_000) throw invalid('Khoảng ngày tối đa 1 năm');
  const now = new Date();
  const base = () => {
    let b = tx.selectFrom('conversations as c').innerJoin('contacts', 'contacts.id', 'c.contact_id')
      .where('c.created_at', '>=', from).where('c.created_at', '<', to).where(contactScope(access));
    if (q.branchId) b = b.where('c.branch_id', '=', q.branchId);
    return b;
  };
  // Hội thoại có người trả lời: có tin nhân viên gửi đi
  const humanReplied = sql<boolean>`exists (select 1 from messages m where m.conversation_id = c.id and m.tenant_id = c.tenant_id and m.sender_type = 'user' and m.direction = 'out' and m.status not in ('draft', 'internal'))`;
  const aiReplied = sql<boolean>`exists (select 1 from messages m where m.conversation_id = c.id and m.tenant_id = c.tenant_id and m.sender_type = 'agent' and m.direction = 'out' and m.status not in ('draft', 'internal'))`;
  const metrics = [
    sql<number>`count(*)`.as('total'),
    sql<number>`count(*) filter (where c.handed_off_at is not null)`.as('handed_off'),
    sql<number>`count(*) filter (where ${aiReplied} and not ${humanReplied} and c.handed_off_at is null)`.as('ai_only'),
    sql<number>`count(*) filter (where ${humanReplied})`.as('human'),
    sql<number>`count(*) filter (where c.status = 'closed')`.as('closed'),
    sql<number>`coalesce(sum(c.response_count), 0)`.as('responses'),
    sql<number>`coalesce(sum(c.response_seconds_total), 0)`.as('response_seconds'),
    sql<number>`percentile_cont(0.5) within group (order by c.first_response_seconds)`.as('median_first_response'),
    sql<number>`coalesce(sum(c.sla_breaches), 0) + count(*) filter (where c.response_due_at < ${now} and c.status <> 'closed')`.as('sla_breaches'),
    sql<number>`count(*) filter (where c.waiting_since is not null and c.status <> 'closed')`.as('waiting_now'),
  ] as const;
  const num = (v: unknown) => (v == null ? null : Math.round(Number(v)));
  const shape = (r: Record<string, unknown>) => ({
    total: Number(r.total ?? 0), handedOff: Number(r.handed_off ?? 0), aiOnly: Number(r.ai_only ?? 0), human: Number(r.human ?? 0), closed: Number(r.closed ?? 0),
    responses: Number(r.responses ?? 0),
    avgResponseSeconds: Number(r.responses ?? 0) ? Math.round(Number(r.response_seconds) / Number(r.responses)) : null,
    medianFirstResponseSeconds: num(r.median_first_response), slaBreaches: Number(r.sla_breaches ?? 0), waitingNow: Number(r.waiting_now ?? 0),
  });
  const totals = shape(await base().select([...metrics]).executeTakeFirstOrThrow() as Record<string, unknown>);
  const byChannel = (await base().select(['c.channel', ...metrics]).groupBy('c.channel').execute() as Record<string, unknown>[])
    .map((r) => ({ channel: String(r.channel), ...shape(r) })).sort((a, b) => b.total - a.total);
  const staffRows = await base().leftJoin('users as u', 'u.id', 'c.assignee_id').select(['c.assignee_id', 'u.full_name', ...metrics])
    .where('c.assignee_id', 'is not', null).groupBy(['c.assignee_id', 'u.full_name']).execute() as Record<string, unknown>[];
  const byStaff = staffRows.map((r) => ({ userId: String(r.assignee_id), name: String(r.full_name ?? 'Nhân viên'), ...shape(r) })).sort((a, b) => b.total - a.total);
  const days = await base().select([sql<string>`to_char(c.created_at at time zone 'Asia/Ho_Chi_Minh', 'YYYY-MM-DD')`.as('day'), sql<number>`count(*)`.as('total'),
    sql<number>`count(*) filter (where ${aiReplied} and not ${humanReplied} and c.handed_off_at is null)`.as('ai_only')]).groupBy(sql`1`).orderBy(sql`1`).execute();
  return {
    from: q.from, to: q.to, totals, byChannel, byStaff,
    byDay: days.map((d) => ({ day: d.day, total: Number(d.total), aiOnly: Number(d.ai_only) })),
    aiResolutionRate: totals.total ? Math.round(totals.aiOnly / totals.total * 1000) / 10 : null,
  };
}
