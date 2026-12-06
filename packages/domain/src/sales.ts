import type { Actor } from '@crm/contracts';
import type { Tx } from '@crm/db';
import { audit } from './audit';
import { customFactsForAi } from './custom-fields';
import { invalid, notFound } from './errors';
import { getSalesSettings, rescore, SOURCE_LABEL } from './leads';

// ---------- Agent A2 chấm thêm điểm lead (Q3, L07) ----------

/** Lead chỉ được AI chấm lại sau khoảng này (tránh gọi LLM mỗi tin nhắn). */
export const AI_RESCORE_MIN_INTERVAL_MS = 10 * 60_000;

/**
 * Ghi điểm do agent A2 đề xuất: chỉ cộng hoặc trừ tối đa 20 trên điểm quy tắc, kèm một câu lý do.
 * Agent không giao lead, không đổi trạng thái (L07); điểm tổng tính lại từ DB.
 */
export async function scoreLead(tx: Tx, leadId: string, delta: number, reason: string, ctx?: { tenantId: string; actor: Actor }) {
  if (!Number.isFinite(delta) || delta < -20 || delta > 20) throw invalid('Điểm AI chỉ cộng hoặc trừ tối đa 20');
  const text = reason.replace(/\s+/g, ' ').trim().slice(0, 160);
  if (!text) throw invalid('Cần một câu lý do');
  const l = await tx.selectFrom('leads').select(['id', 'score', 'ai_score_delta', 'ai_score_reason']).where('id', '=', leadId).forUpdate().executeTakeFirst();
  if (!l) throw notFound('lead');
  await tx.updateTable('leads').set({ ai_score_delta: Math.round(delta), ai_score_reason: text, ai_scored_at: new Date() }).where('id', '=', leadId).execute();
  const r = await rescore(tx, leadId, await getSalesSettings(tx));
  if (ctx) await audit(tx, ctx.tenantId, ctx.actor, 'lead.ai_score', 'leads', leadId, { score: l.score, ai_score_delta: l.ai_score_delta, ai_score_reason: l.ai_score_reason }, { score: r.score, ai_score_delta: Math.round(delta), ai_score_reason: text });
  return r;
}

/** Ngữ cảnh cho A2: thông tin lead và tin khách nhắn gần đây. Trả null nếu lead đã đóng hoặc chưa có gì để đọc. */
export async function leadAiContext(tx: Tx, leadId: string, now = new Date()) {
  const l = await tx.selectFrom('leads as l').innerJoin('contacts as c', 'c.id', 'l.contact_id')
    .select(['l.id', 'l.status', 'l.source', 'l.need', 'l.estimated_value_vnd', 'l.inquiry_count', 'l.ai_scored_at', 'l.contact_id', 'c.full_name', 'l.custom'])
    .where('l.id', '=', leadId).executeTakeFirst();
  if (!l || !['new', 'working', 'qualified'].includes(l.status)) return null;
  if (l.ai_scored_at && now.getTime() - new Date(l.ai_scored_at).getTime() < AI_RESCORE_MIN_INTERVAL_MS) return null;
  const msgs = await tx.selectFrom('messages as m').innerJoin('conversations as cv', 'cv.id', 'm.conversation_id')
    .select(['m.direction', 'm.text', 'm.created_at']).where('cv.contact_id', '=', l.contact_id).where('m.status', '!=', 'draft')
    .where('m.created_at', '>', new Date(now.getTime() - 30 * 86_400_000)).orderBy('m.created_at', 'desc').limit(20).execute();
  if (!msgs.length && !(l.need && l.need.trim().length >= 5) && !Object.keys((l.custom ?? {}) as object).length) return null;
  return {
    leadId: l.id, contactId: l.contact_id,
    facts: [
      `Nguồn: ${SOURCE_LABEL[l.source] ?? l.source}`,
      `Số lần hỏi: ${l.inquiry_count}`,
      l.need ? `Nhu cầu ghi nhận: ${l.need.slice(0, 500)}` : 'Chưa ghi nhu cầu',
      l.estimated_value_vnd ? `Giá trị dự kiến: ${Number(l.estimated_value_vnd).toLocaleString('vi-VN')}đ` : '',
      // Trường tùy chỉnh không nhạy cảm (ngân sách, khu vực...): AI đọc được, trường nhạy cảm không bao giờ vào đây
      ...await customFactsForAi(tx, 'lead', l.custom),
    ].filter(Boolean),
    messages: msgs.reverse().map((m) => ({ from: m.direction === 'in' ? 'Khách' as const : 'Shop' as const, text: m.text.slice(0, 400) })),
  };
}

/** Đọc kết quả A2 từ câu trả lời của LLM (JSON); sai định dạng thì bỏ qua, không đoán. */
export function parseLeadScore(text: string): { delta: number; reason: string } | null {
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try {
    const o = JSON.parse(m[0]) as { delta?: unknown; reason?: unknown };
    const delta = Number(o.delta);
    const reason = typeof o.reason === 'string' ? o.reason.trim() : '';
    if (!Number.isFinite(delta) || !reason) return null;
    return { delta: Math.max(-20, Math.min(20, Math.round(delta))), reason: reason.slice(0, 160) };
  } catch { return null; }
}
