import { Body, Controller, Get, Inject, Param, Patch, Post } from '@nestjs/common';
import type { Principal } from '@crm/auth';
import { decideApproval, finishRun, getRun, listAgentConfigs, listApprovals, listRuns, UpdateAgentConfigInput, updateAgentConfig } from '@crm/domain';
import type { IntegrationRegistry } from '@crm/integrations';
import { actorOf, Auth, DB, RequirePermission } from '@crm/nest-common';
import { buildSalesTools } from '@crm/workers';
import type { Db } from '@crm/db';
import { z } from 'zod';
import { TenantController } from './base.js';
import { INTEGRATIONS } from '../tokens.js';

@Controller()
export class AgentsController extends TenantController {
  constructor(@Inject(DB) db: Db, @Inject(INTEGRATIONS) private readonly integrations: IntegrationRegistry) { super(db); }

  @Get('agents') @RequirePermission('agent:read_logs')
  configs(@Auth() p: Principal) { return this.tx(p, (tx) => listAgentConfigs(tx)); }

  @Patch('agents/:key') @RequirePermission('agent:configure')
  update(@Auth() p: Principal, @Param('key') key: string, @Body() body: unknown) {
    return this.tx(p, (tx) => updateAgentConfig(tx, p.tenantId, key, UpdateAgentConfigInput.parse(body), actorOf(p)));
  }

  @Get('agent-runs') @RequirePermission('agent:read_logs')
  runs(@Auth() p: Principal) { return this.tx(p, (tx) => listRuns(tx)); }

  @Get('agent-runs/:id') @RequirePermission('agent:read_logs')
  run(@Auth() p: Principal, @Param('id') id: string) { return this.tx(p, (tx) => getRun(tx, id)); }

  @Get('approvals') @RequirePermission('agent:approve')
  approvals(@Auth() p: Principal) { return this.tx(p, (tx) => listApprovals(tx)); }

  /** Duyệt/từ chối hành động rủi ro cao của agent. Duyệt thì thực thi tool ngay với danh tính agent. */
  @Post('approvals/:id/decide') @RequirePermission('agent:approve')
  async decide(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    const { approve, note } = z.object({ approve: z.boolean(), note: z.string().trim().max(500).optional() }).parse(body);
    const a = await this.tx(p, (tx) => decideApproval(tx, p.tenantId, id, approve, actorOf(p), { role: p.role, note }));
    // Bước duyệt của workflow: bộ chạy tự đi tiếp, không có tool để thực thi
    if (!approve || a.source === 'workflow') return { status: a.status };
    const run = await this.tx(p, (tx) => getRun(tx, a.run_id));
    const scope = run.input as unknown as { conversationId: string; contactId?: string };
    const contactId = scope.contactId ?? (await this.tx(p, (tx) => tx.selectFrom('conversations').select('contact_id').where('id', '=', scope.conversationId).executeTakeFirstOrThrow())).contact_id;
    const tool = buildSalesTools(this.db, this.integrations, { conversationId: scope.conversationId, contactId }, run.agent_key).get(a.tool);
    const output = tool ? await tool.execute(a.args as Record<string, unknown>, { tenantId: p.tenantId, principal: { tenantId: p.tenantId, userId: `agent:${run.agent_key}`, role: 'agent', kind: 'agent' }, runId: run.id }) : { error: 'Tool không tồn tại' };
    await this.tx(p, (tx) => finishRun(tx, p.tenantId, run.id, { status: 'completed', output: { approvedBy: p.userId, tool: a.tool, output }, tokensIn: run.tokens_in, tokensOut: run.tokens_out, provider: run.provider ?? undefined, steps: [{ seq: run.steps.length, kind: 'tool', name: a.tool, input: a.args, output }] }));
    return { status: a.status, output };
  }
}
