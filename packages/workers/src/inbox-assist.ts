import { decide, inboxSummaryPrompt } from '@crm/agent-core';
import { can } from '@crm/auth';
import { Topics, type AutonomyLevel, type EventEnvelope, type RiskLevel } from '@crm/contracts';
import { withTenant } from '@crm/db';
import { cleanAiText, conversationContext, finishRun, saveConversationSummary, startRun, agentBudget } from '@crm/domain';
import { processOnce } from '@crm/kafka';
import type { WorkerDeps } from './deps';

const GROUP = 'inbox-handoff-summary';
/** Tóm tắt khi chuyển người thuộc agent bán hàng (A1): AI chuyển hội thoại thì để lại tóm tắt cho người nhận */
const AGENT_KEY = 'sales_chat';
export const SUMMARIZE_ACTION = { name: 'summarize_conversation', risk: 'write' as RiskLevel, permission: 'conversation:reply' as const };

/**
 * Hội thoại được chuyển cho người (AI chuyển hoặc khách đòi gặp nhân viên): tóm tắt lời thoại để nhân viên
 * không phải hỏi lại khách (US18). Gọi LLM ngoài transaction; lỗi LLM thì bỏ qua, nhân viên bấm tóm tắt tay được.
 */
export async function startInboxAssist(d: WorkerDeps) {
  await d.bus.subscribe(GROUP, [Topics.ConversationUpdated], (ev) => handleHandoffSummary(d, ev));
}

export async function handleHandoffSummary(d: Pick<WorkerDeps, 'db' | 'llm' | 'log'>, ev: EventEnvelope) {
  const data = ev.data as { conversationId?: string; change?: string; reason?: string };
  if (data.change !== 'handoff' || !data.conversationId) return;
  const tenantId = ev.tenantId;
  const prep = await withTenant(d.db, tenantId, async (tx) => {
    let out: null | { runId: string; plan: string; shopName: string; input: string } = null;
    await processOnce(tx, GROUP, ev, async () => {
      const cfg = await tx.selectFrom('agent_configs').select('autonomy').where('agent_key', '=', AGENT_KEY).executeTakeFirst();
      if (decide((cfg?.autonomy ?? 'off') as AutonomyLevel, SUMMARIZE_ACTION.risk, can('agent', SUMMARIZE_ACTION.permission)) !== 'execute') return;
      if ((await agentBudget(tx, AGENT_KEY)).over) return; // hết hạn mức token tháng
      const ctx = await conversationContext(tx, data.conversationId!).catch(() => null);
      if (!ctx) return;
      const tenant = await tx.selectFrom('tenants').select(['name', 'plan']).executeTakeFirstOrThrow();
      const run = await startRun(tx, tenantId, AGENT_KEY, 'conversation.handoff', { conversationId: data.conversationId });
      out = { runId: run.id, plan: tenant.plan, shopName: tenant.name, input: `${data.reason ? `Lý do chuyển: ${data.reason}\n` : ''}Hội thoại với khách ${ctx.conv.full_name}:\n${ctx.transcript}` };
    });
    return out as null | { runId: string; plan: string; shopName: string; input: string };
  });
  if (!prep) return;

  let text = '', error: string | undefined, provider: string | undefined, usage = { inputTokens: 0, outputTokens: 0 };
  try {
    const res = await d.llm.chat({
      tenantId, task: 'summarize', temperature: 0.2, maxTokens: 400, timeoutMs: 30_000,
      messages: [{ role: 'system', content: inboxSummaryPrompt(prep.shopName) }, { role: 'user', content: prep.input }],
    }, prep.plan);
    text = cleanAiText(res.message.content); provider = res.provider; usage = res.usage;
  } catch (e) { error = (e as Error).message; }

  await withTenant(d.db, tenantId, async (tx) => {
    // Nhân viên đã tự tóm tắt trong lúc chờ thì không ghi đè
    const cur = await tx.selectFrom('conversations').select(['summary']).where('id', '=', data.conversationId!).executeTakeFirst();
    const ok = !error && !!text && !!cur && !cur.summary;
    if (ok) await saveConversationSummary(tx, tenantId, data.conversationId!, text, { type: 'agent', id: AGENT_KEY });
    await finishRun(tx, tenantId, prep.runId, {
      status: error || !text ? 'failed' : 'completed', output: error ? { error } : { summary: text, saved: ok },
      tokensIn: usage.inputTokens, tokensOut: usage.outputTokens, provider,
      steps: [{ seq: 1, kind: 'llm', name: 'summarize', input: { conversationId: data.conversationId }, output: error ? { error } : { text } }],
    });
  });
  d.log.info({ runId: prep.runId, conversationId: data.conversationId, ok: !error }, 'tóm tắt hội thoại khi chuyển người');
}
