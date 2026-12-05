import type { Actor } from '@crm/contracts';
import { newId, sql, type Tx } from '@crm/db';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { audit } from './audit';
import { createUnsubscribeToken } from './consent';
import { addTimeline } from './contacts';
import { queueEmail, type EmailLinks } from './email';
import { invalid, notFound } from './errors';
import { queueSms } from './sms';
import { createTask } from './tasks';

/**
 * M10 Khảo sát NPS: "Bạn có sẵn lòng giới thiệu cửa hàng cho bạn bè không?" chấm 0–10.
 * NPS = % khách 9–10 (ủng hộ) trừ % khách 0–6 (không hài lòng). Khách 0–6 thì tạo việc gọi lại cho người phụ trách.
 * Lời mời gửi qua SMS/email với mục đích chăm sóc, nên chỉ tới khách đang đồng ý nhận tin chăm sóc.
 */

/** Gốc đường dẫn công khai (API, web) và khóa ký link hủy nhận tin. Server lấy từ cấu hình; worker, workflow lấy từ biến môi trường. */
export interface PublicLinks { apiBase: string; webBase: string; secret: string | null }

export function envPublicLinks(env: Record<string, string | undefined> = process.env): PublicLinks {
  return {
    apiBase: `${(env.PUBLIC_BASE_URL ?? 'http://localhost:3000').replace(/\/$/, '')}/api/v1`,
    webBase: (env.WEB_BASE_URL ?? 'http://localhost:5173').replace(/\/$/, ''),
    secret: env.UNSUBSCRIBE_SECRET ?? env.AUTH_DEV_SECRET ?? null,
  };
}

/** Link theo dõi, hủy nhận tin cho email của một cửa hàng (giống server). */
export function emailLinksFrom(l: PublicLinks, tenantId: string): EmailLinks {
  return {
    trackBase: `${l.apiBase}/public/email/${tenantId}`,
    unsubscribeUrl: (contactId) => (l.secret ? `${l.webBase}/unsubscribe?t=${createUnsubscribeToken(l.secret, tenantId, contactId, 'email')}` : null),
  };
}

export const surveyUrl = (l: PublicLinks, tenantId: string, token: string) => `${l.webBase}/survey?t=${tenantId}.${token}`;

export const DEFAULT_SURVEY = {
  name: 'Mức độ hài lòng (NPS)',
  question: 'Anh/chị có sẵn lòng giới thiệu {shop} cho bạn bè, người thân không?',
  follow_up: 'Điều gì khiến anh/chị chấm điểm này? Shop có thể làm tốt hơn ở đâu?',
  thank_you: 'Cảm ơn anh/chị đã góp ý. {shop} sẽ đọc kỹ từng ý kiến.',
  invite_text: '{shop} cam on {name} da mua hang. Moi ban danh gia 1 phut: {link}',
};

export const SurveyInput = z.object({
  name: z.string().trim().min(1, 'Nhập tên khảo sát').max(200),
  question: z.string().trim().min(5, 'Nhập câu hỏi').max(300),
  followUp: z.string().trim().max(300).default(''),
  thankYou: z.string().trim().max(300).default(''),
  inviteText: z.string().trim().min(5).max(500).refine((v) => v.includes('{link}'), 'Lời mời phải có {link}'),
  detractorTask: z.boolean().default(true),
  active: z.boolean().default(true),
});

/** Có sẵn một khảo sát NPS mặc định để dùng ngay. */
export async function ensureDefaultSurvey(tx: Tx, tenantId: string) {
  const any = await tx.selectFrom('surveys').select('id').limit(1).executeTakeFirst();
  if (any) return;
  await tx.insertInto('surveys').values({ tenant_id: tenantId, id: newId(), ...DEFAULT_SURVEY }).execute();
}

export async function listSurveys(tx: Tx, tenantId: string) {
  await ensureDefaultSurvey(tx, tenantId);
  const rows = await tx.selectFrom('surveys').selectAll().orderBy('created_at').execute();
  const stats = await surveyScores(tx, rows.map((r) => r.id));
  return rows.map((r) => ({ ...r, ...(stats.get(r.id) ?? npsOf([], 0)) }));
}

export async function createSurvey(tx: Tx, tenantId: string, raw: unknown, actor: Actor) {
  const b = SurveyInput.parse(raw);
  const id = newId();
  await tx.insertInto('surveys').values({
    tenant_id: tenantId, id, name: b.name, question: b.question, follow_up: b.followUp, thank_you: b.thankYou, invite_text: b.inviteText,
    detractor_task: b.detractorTask, active: b.active, created_by: actor.type === 'user' ? actor.id : null,
  }).execute();
  await audit(tx, tenantId, actor, 'survey.create', 'surveys', id, null, { name: b.name });
  return tx.selectFrom('surveys').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
}

export async function updateSurvey(tx: Tx, tenantId: string, id: string, raw: unknown, actor: Actor) {
  const b = SurveyInput.parse(raw);
  const before = await tx.selectFrom('surveys').selectAll().where('id', '=', id).executeTakeFirst();
  if (!before) throw notFound('khảo sát');
  const after = await tx.updateTable('surveys').set({
    name: b.name, question: b.question, follow_up: b.followUp, thank_you: b.thankYou, invite_text: b.inviteText, detractor_task: b.detractorTask, active: b.active, updated_at: new Date(),
  }).where('id', '=', id).returningAll().executeTakeFirstOrThrow();
  await audit(tx, tenantId, actor, 'survey.update', 'surveys', id, { name: before.name, active: before.active }, { name: after.name, active: after.active });
  return after;
}

export const SendSurveyInput = z.object({
  contactId: z.string().uuid(),
  channel: z.enum(['sms', 'email']),
  ref: z.object({ type: z.string().max(30), id: z.string().uuid() }).optional(),
});

/**
 * Gửi lời mời khảo sát cho một khách. Mỗi khách chỉ nhận một lời mời của cùng khảo sát trong 30 ngày.
 * Trả về `skipped` (lý do) khi không gửi (chưa đồng ý chăm sóc, ngoài giờ, đã mời gần đây...).
 */
export async function sendSurvey(tx: Tx, tenantId: string, surveyId: string, raw: unknown, actor: Actor, links: PublicLinks, opts: { source?: 'user' | 'workflow' | 'system'; now?: Date } = {}) {
  const b = SendSurveyInput.parse(raw);
  const now = opts.now ?? new Date();
  const s = await tx.selectFrom('surveys').selectAll().where('id', '=', surveyId).executeTakeFirst();
  if (!s || !s.active) throw notFound('khảo sát');
  const recent = await tx.selectFrom('survey_responses').select('id').where('survey_id', '=', surveyId).where('contact_id', '=', b.contactId)
    .where('sent_at', '>', new Date(now.getTime() - 30 * 86400_000)).executeTakeFirst();
  if (recent) return { skipped: 'Khách đã được mời khảo sát này trong 30 ngày qua', responseId: recent.id };
  const token = randomBytes(12).toString('base64url');
  const link = surveyUrl(links, tenantId, token);
  const params = { link };
  const msg = b.channel === 'sms'
    ? await queueSms(tx, tenantId, { contactId: b.contactId, text: s.invite_text, params, purpose: 'care', ref: b.ref }, actor, { source: opts.source, now })
    : await queueEmail(tx, tenantId, { contactId: b.contactId, subject: `{shop}: ${s.name}`, text: s.invite_text, params, purpose: 'care', ref: b.ref }, actor, emailLinksFrom(links, tenantId), { source: opts.source, now });
  if (msg.status === 'skipped') return { skipped: msg.error ?? 'Không gửi được', responseId: null };
  const id = newId();
  await tx.insertInto('survey_responses').values({
    tenant_id: tenantId, id, survey_id: surveyId, contact_id: b.contactId, token, channel: b.channel, message_id: msg.id, ref_type: b.ref?.type ?? null, ref_id: b.ref?.id ?? null, sent_at: now,
  }).execute();
  return { skipped: null, responseId: id, link };
}

// ===== Trang công khai cho khách =====

const TOKEN = /^[A-Za-z0-9_-]{8,40}$/;

/** Khách mở link: câu hỏi (đã điền tên shop), đã trả lời chưa. */
export async function publicSurvey(tx: Tx, token: string) {
  if (!TOKEN.test(token)) throw notFound('khảo sát');
  const r = await tx.selectFrom('survey_responses as r').innerJoin('surveys as s', 's.id', 'r.survey_id').innerJoin('tenants as t', 't.id', 'r.tenant_id')
    .select(['r.id', 'r.score', 'r.answered_at', 's.question', 's.follow_up', 's.thank_you', 't.name as shop']).where('r.token', '=', token).executeTakeFirst();
  if (!r) throw notFound('khảo sát');
  const fill = (v: string) => v.replace(/\{shop\}/g, r.shop);
  return { shop: r.shop, question: fill(r.question), followUp: fill(r.follow_up), thankYou: fill(r.thank_you), answered: !!r.answered_at, score: r.score ?? null };
}

export const AnswerInput = z.object({ score: z.number().int().min(0).max(10), comment: z.string().trim().max(2000).optional() });

/**
 * Khách gửi điểm. Trả lời lại trong 7 ngày thì cập nhật điểm mới. Điểm 0–6 (lần đầu chuyển sang không hài lòng)
 * thì tạo việc gọi lại cho người phụ trách nếu khảo sát bật.
 */
export async function answerSurvey(tx: Tx, tenantId: string, token: string, raw: unknown, now = new Date()) {
  const b = AnswerInput.parse(raw);
  if (!TOKEN.test(token)) throw notFound('khảo sát');
  const r = await tx.selectFrom('survey_responses').selectAll().where('token', '=', token).executeTakeFirst();
  if (!r) throw notFound('khảo sát');
  if (r.answered_at && now.getTime() - new Date(r.answered_at).getTime() > 7 * 86400_000) throw invalid('Khảo sát đã đóng');
  const wasDetractor = r.score !== null && r.score !== undefined && r.score <= 6;
  await tx.updateTable('survey_responses').set({ score: b.score, comment: b.comment || null, answered_at: now }).where('id', '=', r.id).execute();
  const s = await tx.selectFrom('surveys').select(['name', 'detractor_task']).where('id', '=', r.survey_id).executeTakeFirstOrThrow();
  const actor: Actor = { type: 'system', id: 'survey' };
  await addTimeline(tx, tenantId, r.contact_id, 'survey.answered', `Khảo sát "${s.name}": ${b.score}/10${b.comment ? ` · ${b.comment}` : ''}`.slice(0, 500), actor, r.id);
  if (b.score <= 6 && !wasDetractor && s.detractor_task) {
    const c = await tx.selectFrom('contacts').select(['full_name', 'owner_id']).where('id', '=', r.contact_id).executeTakeFirst();
    await createTask(tx, tenantId, {
      title: `Gọi lại khách không hài lòng: ${c?.full_name ?? ''} (${b.score}/10)`.slice(0, 200), contactId: r.contact_id, ref: null,
      assigneeId: c?.owner_id ?? null, priority: 'high', dueInMinutes: 8 * 60,
      description: b.comment ? `Khách góp ý: ${b.comment}` : null,
    }, actor, { source: 'system', dedupKey: `nps:${r.id}`, defaultAssignee: null });
  }
  return { ok: true };
}

// ===== Thống kê =====

export function npsOf(scores: number[], sent: number) {
  const n = scores.length;
  const promoters = scores.filter((x) => x >= 9).length, detractors = scores.filter((x) => x <= 6).length;
  return {
    sent, responses: n, promoters, passives: n - promoters - detractors, detractors,
    nps: n ? Math.round(((promoters - detractors) / n) * 100) : null,
    responseRate: sent ? Math.round((n / sent) * 1000) / 10 : null,
  };
}

async function surveyScores(tx: Tx, ids: string[], since?: Date) {
  const out = new Map<string, ReturnType<typeof npsOf>>();
  if (!ids.length) return out;
  let q = tx.selectFrom('survey_responses').select(['survey_id', sql<number[]>`coalesce(array_agg(score) filter (where score is not null), '{}')`.as('scores'), sql<string>`count(*)`.as('sent')])
    .where('survey_id', 'in', ids);
  if (since) q = q.where('sent_at', '>=', since);
  for (const r of await q.groupBy('survey_id').execute()) out.set(r.survey_id, npsOf(r.scores.map(Number), Number(r.sent)));
  return out;
}

export const SurveyReportQuery = z.object({ days: z.coerce.number().int().min(1).max(365).default(90) });

/** Báo cáo một khảo sát: NPS, tỷ lệ trả lời, NPS theo tuần, góp ý gần đây. */
export async function surveyReport(tx: Tx, id: string, raw: unknown = {}, now = new Date()) {
  const { days } = SurveyReportQuery.parse(raw ?? {});
  const s = await tx.selectFrom('surveys').selectAll().where('id', '=', id).executeTakeFirst();
  if (!s) throw notFound('khảo sát');
  const since = new Date(now.getTime() - days * 86400_000);
  const total = (await surveyScores(tx, [id], since)).get(id) ?? npsOf([], 0);
  const weekly = await tx.selectFrom('survey_responses').select([
    sql<string>`to_char(date_trunc('week', answered_at at time zone 'Asia/Ho_Chi_Minh'), 'YYYY-MM-DD')`.as('week'),
    sql<number[]>`array_agg(score)`.as('scores'),
  ]).where('survey_id', '=', id).where('answered_at', '>=', since).where('score', 'is not', null).groupBy(sql`1`).orderBy(sql`1`).execute();
  const comments = await tx.selectFrom('survey_responses as r').innerJoin('contacts as c', 'c.id', 'r.contact_id')
    .select(['r.id', 'r.contact_id', 'c.full_name', 'r.score', 'r.comment', 'r.answered_at', 'r.channel'])
    .where('r.survey_id', '=', id).where('r.answered_at', 'is not', null).orderBy('r.answered_at', 'desc').limit(100).execute();
  return { survey: s, days, ...total, weekly: weekly.map((w) => ({ week: w.week, ...npsOf(w.scores.map(Number), w.scores.length) })), comments };
}

/** Lịch sử khảo sát của một khách (hồ sơ khách). */
export async function contactSurveys(tx: Tx, contactId: string) {
  return tx.selectFrom('survey_responses as r').innerJoin('surveys as s', 's.id', 'r.survey_id')
    .select(['r.id', 's.name', 'r.channel', 'r.sent_at', 'r.score', 'r.comment', 'r.answered_at']).where('r.contact_id', '=', contactId).orderBy('r.sent_at', 'desc').limit(50).execute();
}

