import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { runAgent, salesChatPrompt, type ToolRuleMap } from '@crm/agent-core';
import type { Principal } from '@crm/auth';
import type { AutonomyLevel } from '@crm/contracts';
import {
  agentBudget, agentStats, AiSettingsInput, ApprovalFilter, createKnowledge, decideApproval, deleteKnowledge, finishRun, getAiSettings, getRun, ImportKnowledgeInput,
  importKnowledgeFile, invalid, KnowledgeFilter, KnowledgeInput, knowledgeFor, listAgentConfigs, listApprovals, listKnowledge, rankKnowledge, recordApprovalResult, AgentRunFilter,
  searchRuns, startRun, StatsFilter, TOOL_LABELS, UpdateAgentConfigInput, updateAgentConfig, updateAiSettings, UpdateKnowledgeInput, updateKnowledge,
} from '@crm/domain';
import type { IntegrationRegistry } from '@crm/integrations';
import type { ChatGateway, Message } from '@crm/llm';
import { actorOf, ApiDoc, Auth, DB, RequirePermission } from '@crm/nest-common';
import { buildSalesTools } from '@crm/workers';
import type { Db } from '@crm/db';
import { z } from 'zod';
import { TenantController } from './base.js';
import { INTEGRATIONS, LLM } from '../tokens.js';

/** Agent có vòng lặp gọi công cụ (đặt được quy tắc từng công cụ và chạy thử trong Studio). */
const TOOL_AGENTS = ['sales_chat'];
const NIL = '00000000-0000-0000-0000-000000000000';

const DecideBody = z.object({
  approve: z.boolean(),
  note: z.string().trim().max(500).optional(),
  /** Tham số đã sửa trước khi duyệt (chỉ các trường agent đã đề xuất). */
  args: z.record(z.string(), z.unknown()).optional(),
});
const TestBody = z.object({
  message: z.string().trim().min(1, 'Nhập câu hỏi thử').max(2000),
  history: z.array(z.object({ role: z.enum(['user', 'assistant']), content: z.string().max(2000) })).max(20).default([]),
});
const SearchBody = z.object({ q: z.string().trim().min(1).max(500) });

/**
 * M8 Agent Studio: cấu hình agent (mức tự chủ, mục tiêu, giọng điệu, quy tắc công cụ, hạn mức), kho kiến thức,
 * hàng chờ duyệt, nhật ký lượt chạy, thống kê token và chi phí, chạy thử agent.
 */
@Controller()
export class AgentsController extends TenantController {
  constructor(@Inject(DB) db: Db, @Inject(INTEGRATIONS) private readonly integrations: IntegrationRegistry, @Inject(LLM) private readonly llm: ChatGateway) { super(db); }

  /** Agent nào đang bật (mọi nhân viên đọc được) để giao diện khóa nút AI khi agent tắt thay vì báo lỗi */
  @Get('agents/enabled')
  @ApiDoc({ summary: 'Trạng thái bật/tắt của các agent (dùng để hiện hoặc khóa nút AI)' })
  enabled(@Auth() p: Principal) {
    return this.tx(p, async (tx) => {
      const rows = await tx.selectFrom('agent_configs').select(['agent_key', 'autonomy']).execute();
      return Object.fromEntries(rows.map((r) => [r.agent_key, r.autonomy !== 'off'])) as Record<string, boolean>;
    });
  }

  @Get('agents') @RequirePermission('agent:read_logs')
  @ApiDoc({ summary: 'Cấu hình các agent, kèm danh sách công cụ và mức dùng token tháng này' })
  configs(@Auth() p: Principal) {
    return this.tx(p, async (tx) => {
      const rows = await listAgentConfigs(tx);
      return Promise.all(rows.map(async (c) => ({ ...c, tools: this.toolsOf(c.agent_key), budget: await agentBudget(tx, c.agent_key) })));
    });
  }

  @Patch('agents/:key') @RequirePermission('agent:configure')
  @ApiDoc({ summary: 'Sửa cấu hình agent: mức tự chủ, mục tiêu, giọng điệu, quy tắc từng công cụ, hạn mức token', body: UpdateAgentConfigInput })
  update(@Auth() p: Principal, @Param('key') key: string, @Body() body: unknown) {
    const input = UpdateAgentConfigInput.parse(body);
    if (input.toolRules) {
      const known = new Set(this.toolsOf(key).map((t) => t.name));
      const bad = Object.keys(input.toolRules).filter((t) => !known.has(t));
      if (bad.length) throw invalid(`Agent này không có công cụ: ${bad.join(', ')}`);
    }
    return this.tx(p, (tx) => updateAgentConfig(tx, p.tenantId, key, input, actorOf(p)));
  }

  private toolsOf(agentKey: string) {
    if (!TOOL_AGENTS.includes(agentKey)) return [];
    return buildSalesTools(this.db, this.integrations, { conversationId: NIL, contactId: NIL }, agentKey).list()
      .map((t) => ({ name: t.name, label: TOOL_LABELS[t.name] ?? t.name, description: t.description, risk: t.risk }));
  }

  /** Chạy thử agent với một câu hỏi: không gửi khách, không ghi dữ liệu; chỉ công cụ đọc được chạy. */
  @Post('agents/:key/test') @RequirePermission('agent:configure') @HttpCode(200)
  @ApiDoc({ summary: 'Chạy thử agent trong Studio (không gửi khách, không ghi dữ liệu)', body: TestBody })
  async test(@Auth() p: Principal, @Param('key') key: string, @Body() body: unknown) {
    const b = TestBody.parse(body);
    if (!TOOL_AGENTS.includes(key)) throw invalid('Agent này chưa hỗ trợ chạy thử');
    const prep = await this.tx(p, async (tx) => {
      const cfg = await tx.selectFrom('agent_configs').selectAll().where('agent_key', '=', key).executeTakeFirst();
      if (!cfg) throw invalid('Chưa có cấu hình agent');
      const budget = await agentBudget(tx, key);
      if (budget.over) throw invalid(budget.over);
      const tenant = await tx.selectFrom('tenants').select(['name', 'plan']).executeTakeFirstOrThrow();
      const knowledge = await knowledgeFor(tx, b.message);
      const run = await startRun(tx, p.tenantId, key, 'studio.test', { message: b.message, userId: p.userId });
      return { cfg, tenant, knowledge, runId: run.id };
    });
    // Agent đang tắt vẫn thử được (như chế độ nháp) để chủ cửa hàng kiểm tra trước khi bật
    const autonomy = (prep.cfg.autonomy === 'off' ? 'draft' : prep.cfg.autonomy) as AutonomyLevel;
    const messages: Message[] = [...b.history, { role: 'user', content: b.message }];
    const result = await runAgent(this.llm, buildSalesTools(this.db, this.integrations, { conversationId: NIL, contactId: NIL }, key), {
      runId: prep.runId, tenantId: p.tenantId, principal: { tenantId: p.tenantId, userId: `agent:${key}`, role: 'agent', kind: 'agent' },
      autonomy, plan: prep.tenant.plan, toolRules: prep.cfg.tool_rules as ToolRuleMap, dryRun: true, maxSteps: 6,
      systemPrompt: salesChatPrompt({ shopName: prep.tenant.name, persona: prep.cfg.persona, goal: prep.cfg.goal, knowledge: prep.knowledge }),
      messages,
    });
    const status = result.status === 'handed_off' ? 'handed_off' : 'completed';
    await this.tx(p, (tx) => finishRun(tx, p.tenantId, prep.runId, {
      status, output: { status: result.status, reply: result.reply, dryRun: true }, tokensIn: result.usage.inputTokens, tokensOut: result.usage.outputTokens, provider: result.provider, steps: result.steps,
    }));
    return {
      runId: prep.runId, status: result.status, reply: result.reply ?? null, provider: result.provider ?? null, usage: result.usage, knowledge: prep.knowledge,
      actions: result.steps.filter((s) => s.kind === 'tool' || s.kind === 'approval').map((s) => ({ tool: s.name, label: TOOL_LABELS[s.name ?? ''] ?? s.name, kind: s.kind, input: s.input, output: s.output })),
    };
  }

  // ===== Thiết lập chung, thống kê =====

  @Get('ai-settings') @RequirePermission('agent:read_logs')
  @ApiDoc({ summary: 'Đơn giá token, hạn mức token tháng của cửa hàng, thời hạn chờ duyệt' })
  aiSettings(@Auth() p: Principal) { return this.tx(p, (tx) => getAiSettings(tx)); }

  @Put('ai-settings') @RequirePermission('agent:configure')
  @ApiDoc({ summary: 'Sửa đơn giá token, hạn mức token tháng, thời hạn chờ duyệt', body: AiSettingsInput })
  saveAiSettings(@Auth() p: Principal, @Body() body: unknown) { return this.tx(p, (tx) => updateAiSettings(tx, p.tenantId, body, actorOf(p))); }

  @Get('agent-stats') @RequirePermission('agent:read_logs')
  @ApiDoc({ summary: 'Thống kê agent: lượt chạy, kết quả, token, chi phí theo agent và theo ngày; yêu cầu duyệt', query: StatsFilter })
  stats(@Auth() p: Principal, @Query() q: Record<string, string>) { return this.tx(p, (tx) => agentStats(tx, q)); }

  @Get('agent-runs') @RequirePermission('agent:read_logs')
  @ApiDoc({ summary: 'Nhật ký lượt chạy agent (lọc theo agent, kết quả, ngày), kèm chi phí ước tính', query: AgentRunFilter })
  runs(@Auth() p: Principal, @Query() q: Record<string, string>) { return this.tx(p, (tx) => searchRuns(tx, q)); }

  @Get('agent-runs/:id') @RequirePermission('agent:read_logs')
  run(@Auth() p: Principal, @Param('id') id: string) { return this.tx(p, (tx) => getRun(tx, id)); }

  // ===== Kho kiến thức =====

  @Get('knowledge') @RequirePermission('agent:read_logs')
  @ApiDoc({ summary: 'Kho kiến thức của agent (lọc theo loại, tìm theo nội dung)', query: KnowledgeFilter })
  knowledge(@Auth() p: Principal, @Query() q: Record<string, string>) { return this.tx(p, (tx) => listKnowledge(tx, KnowledgeFilter.parse(q))); }

  @Post('knowledge') @RequirePermission('agent:configure')
  @ApiDoc({ summary: 'Thêm mục kiến thức (FAQ, chính sách, bảng giá...)', body: KnowledgeInput })
  addKnowledge(@Auth() p: Principal, @Body() body: unknown) { return this.tx(p, (tx) => createKnowledge(tx, p.tenantId, body, actorOf(p))); }

  @Post('knowledge/import') @RequirePermission('agent:configure') @HttpCode(200)
  @ApiDoc({ summary: 'Tải tệp .txt, .md, .csv vào kho kiến thức (tự tách mục theo tiêu đề)', body: ImportKnowledgeInput })
  importKnowledge(@Auth() p: Principal, @Body() body: unknown) { return this.tx(p, (tx) => importKnowledgeFile(tx, p.tenantId, body, actorOf(p))); }

  @Post('knowledge/search') @RequirePermission('agent:read_logs') @HttpCode(200)
  @ApiDoc({ summary: 'Xem trước: với câu hỏi này agent sẽ đọc những đoạn kiến thức nào', body: SearchBody })
  searchKnowledge(@Auth() p: Principal, @Body() body: unknown) {
    const { q } = SearchBody.parse(body);
    return this.tx(p, async (tx) => {
      const docs = await tx.selectFrom('knowledge_docs').select(['id', 'title', 'content', 'kind']).where('enabled', '=', true).limit(500).execute();
      return rankKnowledge(docs, q);
    });
  }

  @Patch('knowledge/:id') @RequirePermission('agent:configure')
  @ApiDoc({ summary: 'Sửa, bật hoặc tắt mục kiến thức', body: UpdateKnowledgeInput })
  editKnowledge(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) { return this.tx(p, (tx) => updateKnowledge(tx, p.tenantId, id, body, actorOf(p))); }

  @Delete('knowledge/:id') @RequirePermission('agent:configure')
  removeKnowledge(@Auth() p: Principal, @Param('id') id: string) { return this.tx(p, (tx) => deleteKnowledge(tx, p.tenantId, id, actorOf(p))); }

  // ===== Hàng chờ duyệt =====

  @Get('approvals') @RequirePermission('agent:approve')
  @ApiDoc({ summary: 'Hàng chờ duyệt (status=pending) hoặc lịch sử đã quyết (status=decided)', query: ApprovalFilter })
  approvals(@Auth() p: Principal, @Query() q: Record<string, string>) { return this.tx(p, (tx) => listApprovals(tx, q)); }

  /** Duyệt/từ chối hành động rủi ro cao của agent. Duyệt thì thực thi tool ngay với danh tính agent (dùng tham số đã sửa nếu có). */
  @Post('approvals/:id/decide') @RequirePermission('agent:approve')
  @ApiDoc({ summary: 'Duyệt (có thể sửa tham số) hoặc từ chối hành động agent đề xuất', body: DecideBody })
  async decide(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    const { approve, note, args } = DecideBody.parse(body);
    const a = await this.tx(p, (tx) => decideApproval(tx, p.tenantId, id, approve, actorOf(p), { role: p.role, note, editedArgs: args }));
    // Bước duyệt của workflow: bộ chạy tự đi tiếp, không có tool để thực thi
    if (a.source === 'workflow') return { status: a.status };
    const run = await this.tx(p, (tx) => getRun(tx, a.run_id));
    if (!approve) {
      await this.tx(p, (tx) => finishRun(tx, p.tenantId, run.id, { status: 'completed', output: { rejectedBy: p.userId, tool: a.tool, note }, tokensIn: run.tokens_in, tokensOut: run.tokens_out, provider: run.provider ?? undefined, steps: [{ seq: run.steps.length, kind: 'approval', name: a.tool, input: a.args, output: { rejected: true, note } }] }));
      return { status: a.status };
    }
    const finalArgs = (a.edited_args ?? a.args) as Record<string, unknown>;
    const scope = run.input as unknown as { conversationId: string; contactId?: string };
    const contactId = scope.contactId ?? (await this.tx(p, (tx) => tx.selectFrom('conversations').select('contact_id').where('id', '=', scope.conversationId).executeTakeFirstOrThrow())).contact_id;
    const tool = buildSalesTools(this.db, this.integrations, { conversationId: scope.conversationId, contactId }, run.agent_key).get(a.tool);
    let output: unknown;
    try {
      output = tool ? await tool.execute(finalArgs, { tenantId: p.tenantId, principal: { tenantId: p.tenantId, userId: `agent:${run.agent_key}`, role: 'agent', kind: 'agent' }, runId: run.id }) : { error: 'Tool không tồn tại' };
    } catch (err) { output = { error: (err as Error).message }; }
    await this.tx(p, async (tx) => {
      await recordApprovalResult(tx, a.id, output);
      await finishRun(tx, p.tenantId, run.id, { status: 'completed', output: { approvedBy: p.userId, tool: a.tool, edited: !!a.edited_args, output }, tokensIn: run.tokens_in, tokensOut: run.tokens_out, provider: run.provider ?? undefined, steps: [{ seq: run.steps.length, kind: 'tool', name: a.tool, input: finalArgs, output }] });
    });
    return { status: a.status, output };
  }
}
