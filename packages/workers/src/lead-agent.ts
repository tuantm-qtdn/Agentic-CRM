import { decide, leadScoringInput, leadScoringPrompt } from '@crm/agent-core';
import { can } from '@crm/auth';
import { Topics, type AutonomyLevel, type EventEnvelope, type RiskLevel } from '@crm/contracts';
import { withTenant } from '@crm/db';
import { finishRun, leadAiContext, parseLeadScore, scoreLead, startRun, agentBudget } from '@crm/domain';
import { processOnce } from '@crm/kafka';
import type { WorkerDeps } from './deps';

const GROUP = 'agent-lead-scoring';
export const LEAD_AGENT_KEY = 'lead_nurture';

/** Hành động duy nhất của A2: ghi điểm AI (ghi nội bộ, không gửi gì cho khách). Chính sách qua decide() của agent-core. */
export const SCORE_LEAD_ACTION = { name: 'score_lead', risk: 'write' as RiskLevel, permission: 'lead:write' as const };

/**
 * Agent chấm điểm lead (A2): khi có lead mới hoặc khách đang có lead mở nhắn tin,
 * đọc nhu cầu và tin nhắn rồi đề xuất cộng/trừ tối đa 20 điểm kèm lý do (Q3). Gọi LLM qua gateway, ngoài transaction.
 */
export async function startLeadScoringAgent(d: WorkerDeps) {
  await d.bus.subscribe(GROUP, [Topics.LeadCreated, Topics.MessageReceived], (ev) => handleLeadScoringEvent(d, ev));
}

export async function handleLeadScoringEvent(d: Pick<WorkerDeps, 'db' | 'llm' | 'log'>, ev: EventEnvelope) {
  const tenantId = ev.tenantId;
  const data = ev.data as { leadId?: string; contactId?: string };
  const prep = await withTenant(d.db, tenantId, async (tx) => {
    let out: null | { runId: string; leadId: string; plan: string; input: string } = null;
    await processOnce(tx, GROUP, ev, async () => {
      const cfg = await tx.selectFrom('agent_configs').select('autonomy').where('agent_key', '=', LEAD_AGENT_KEY).executeTakeFirst();
      const autonomy = (cfg?.autonomy ?? 'off') as AutonomyLevel;
      if (decide(autonomy, SCORE_LEAD_ACTION.risk, can('agent', SCORE_LEAD_ACTION.permission)) !== 'execute') return;
      if ((await agentBudget(tx, LEAD_AGENT_KEY)).over) return; // hết hạn mức token tháng
      const leadId = ev.type === Topics.LeadCreated ? data.leadId
        : data.contactId ? (await tx.selectFrom('leads').select('id').where('contact_id', '=', data.contactId).where('status', 'in', ['new', 'working', 'qualified']).orderBy('created_at', 'desc').executeTakeFirst())?.id : undefined;
      if (!leadId) return;
      const ctx = await leadAiContext(tx, leadId);
      if (!ctx) return;
      const tenant = await tx.selectFrom('tenants').select('plan').executeTakeFirstOrThrow();
      const run = await startRun(tx, tenantId, LEAD_AGENT_KEY, ev.type === Topics.LeadCreated ? 'lead.created' : 'message.received', { leadId });
      out = { runId: run.id, leadId, plan: tenant.plan, input: leadScoringInput(ctx) };
    });
    return out as null | { runId: string; leadId: string; plan: string; input: string };
  });
  if (!prep) return;

  let text = '';
  let usage = { inputTokens: 0, outputTokens: 0 };
  let provider: string | undefined;
  let error: string | undefined;
  try {
    const res = await d.llm.chat({
      tenantId, task: 'classify', temperature: 0, maxTokens: 200, timeoutMs: 20_000,
      messages: [{ role: 'system', content: leadScoringPrompt() }, { role: 'user', content: prep.input }],
    }, prep.plan);
    text = res.message.content; usage = res.usage; provider = res.provider;
  } catch (e) { error = (e as Error).message; }

  await withTenant(d.db, tenantId, async (tx) => {
    const parsed = error ? null : parseLeadScore(text);
    const steps = [{ seq: 1, kind: 'llm', name: 'classify', input: { leadId: prep.leadId }, output: error ? { error } : { text } }];
    if (parsed) {
      const r = await scoreLead(tx, prep.leadId, parsed.delta, parsed.reason, { tenantId, actor: { type: 'agent', id: LEAD_AGENT_KEY } });
      steps.push({ seq: 2, kind: 'tool', name: SCORE_LEAD_ACTION.name, input: { leadId: prep.leadId, ...parsed } as any, output: { score: r.score } as any });
    }
    await finishRun(tx, tenantId, prep.runId, {
      status: parsed ? 'completed' : 'failed', output: parsed ?? { error: error ?? 'Câu trả lời không đúng định dạng' },
      tokensIn: usage.inputTokens, tokensOut: usage.outputTokens, provider, steps,
    });
  });
  d.log.info({ runId: prep.runId, leadId: prep.leadId, ok: !error }, 'A2 chấm điểm lead xong');
}
