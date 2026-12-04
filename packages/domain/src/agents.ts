import { json } from './json';
import { AutonomyLevels, createEvent, Topics, type Actor } from '@crm/contracts';
import { newId, type Tx } from '@crm/db';
import { enqueue } from '@crm/kafka';
import { z } from 'zod';
import { DomainError, invalid, notFound } from './errors';
import { resumeAfterApproval } from './workflow-engine';
import { audit } from './audit';

export const UpdateAgentConfigInput = z.object({
  autonomy: z.enum(AutonomyLevels).optional(),
  persona: z.string().max(2000).optional(),
  settings: z.record(z.string(), z.unknown()).optional(),
});

export async function listAgentConfigs(tx: Tx) {
  return tx.selectFrom('agent_configs').selectAll().orderBy('agent_key').execute();
}

export async function getAgentConfig(tx: Tx, agentKey: string) {
  const c = await tx.selectFrom('agent_configs').selectAll().where('agent_key', '=', agentKey).executeTakeFirst();
  if (!c) throw notFound(`agent ${agentKey}`);
  return c;
}

export async function updateAgentConfig(tx: Tx, tenantId: string, agentKey: string, input: z.infer<typeof UpdateAgentConfigInput>, actor: Actor) {
  const before = await getAgentConfig(tx, agentKey);
  const after = await tx.updateTable('agent_configs').set({
    ...(input.autonomy ? { autonomy: input.autonomy } : {}),
    ...(input.persona !== undefined ? { persona: input.persona } : {}),
    ...(input.settings ? { settings: json(input.settings) } : {}),
  }).where('id', '=', before.id).returningAll().executeTakeFirstOrThrow();
  await audit(tx, tenantId, actor, 'agent_config.update', 'agent_configs', before.id, before, after);
  return after;
}

export async function startRun(tx: Tx, tenantId: string, agentKey: string, trigger: string, input: unknown) {
  return tx.insertInto('agent_runs').values({ tenant_id: tenantId, id: newId(), agent_key: agentKey, trigger, input: json(input), output: null, provider: null, finished_at: null })
    .returning('id').executeTakeFirstOrThrow();
}

export async function finishRun(tx: Tx, tenantId: string, runId: string, r: { status: 'completed' | 'failed' | 'handed_off' | 'waiting_approval'; output: unknown; tokensIn: number; tokensOut: number; provider?: string; steps: { seq: number; kind: string; name?: string; input?: unknown; output?: unknown }[] }) {
  await tx.updateTable('agent_runs').set({ status: r.status, output: json(r.output), tokens_in: r.tokensIn, tokens_out: r.tokensOut, provider: r.provider ?? null, finished_at: new Date() }).where('id', '=', runId).execute();
  if (r.steps.length) {
    await tx.insertInto('agent_steps').values(r.steps.map((s) => ({ tenant_id: tenantId, id: newId(), run_id: runId, seq: s.seq, kind: s.kind, name: s.name ?? null, input: json(s.input), output: json(s.output) }))).execute();
  }
}

export async function listRuns(tx: Tx, limit = 50) {
  return tx.selectFrom('agent_runs').selectAll().orderBy('started_at', 'desc').limit(Math.min(limit, 200)).execute();
}

export async function getRun(tx: Tx, runId: string) {
  const run = await tx.selectFrom('agent_runs').selectAll().where('id', '=', runId).executeTakeFirst();
  if (!run) throw notFound('lượt chạy agent');
  const steps = await tx.selectFrom('agent_steps').selectAll().where('run_id', '=', runId).orderBy('seq').execute();
  return { ...run, steps };
}

export async function requestApproval(tx: Tx, tenantId: string, runId: string, p: { tool: string; args: Record<string, unknown>; risk: string }) {
  const row = await tx.insertInto('approval_requests').values({ tenant_id: tenantId, id: newId(), run_id: runId, tool: p.tool, args: json(p.args), risk: p.risk, decided_by: null, decided_at: null })
    .returningAll().executeTakeFirstOrThrow();
  await enqueue(tx, Topics.AgentApprovalRequested, createEvent({ type: Topics.AgentApprovalRequested, tenantId, actor: { type: 'agent', id: runId }, data: { approvalId: row.id, runId, tool: p.tool, risk: p.risk } }));
  return row;
}

export async function listApprovals(tx: Tx, status = 'pending') {
  return tx.selectFrom('approval_requests').selectAll().where('status', '=', status).orderBy('created_at', 'desc').limit(100).execute();
}

/** Người duyệt quyết định. Trả về yêu cầu để bên gọi thực thi tool nếu được duyệt. */
export async function decideApproval(tx: Tx, tenantId: string, approvalId: string, approve: boolean, actor: Actor, opts: { role?: string; note?: string } = {}) {
  const a = await tx.selectFrom('approval_requests').selectAll().where('id', '=', approvalId).executeTakeFirst();
  if (!a) throw notFound('yêu cầu duyệt');
  // Bước duyệt workflow chỉ người được chỉ định (theo tên hoặc vai trò) hoặc Chủ cửa hàng quyết
  if (a.source === 'workflow' && opts.role !== 'owner') {
    const allowed = (a.assignee_user_id && a.assignee_user_id === actor.id) || (a.assignee_role && a.assignee_role === opts.role);
    if (!allowed) throw new DomainError('forbidden', 'Bạn không phải người được chỉ định duyệt bước này');
  }
  if (a.status !== 'pending') throw invalid(`Yêu cầu đã ở trạng thái ${a.status}`);
  const updated = await tx.updateTable('approval_requests').set({ status: approve ? 'approved' : 'rejected', decided_by: actor.id, decided_at: new Date(), note: opts.note ?? null })
    .where('id', '=', approvalId).returningAll().executeTakeFirstOrThrow();
  await audit(tx, tenantId, actor, approve ? 'approval.approve' : 'approval.reject', 'approval_requests', approvalId, a, updated);
  // Bước duyệt của workflow (M18): đi tiếp theo ngả Duyệt hoặc Từ chối
  if (a.source === 'workflow') await resumeAfterApproval(tx, tenantId, a, approve, actor.id);
  return updated;
}
