import { Body, Controller, Get, HttpCode, Inject, Post, Query } from '@nestjs/common';
import { decide, taskDraftPrompt } from '@crm/agent-core';
import type { Principal } from '@crm/auth';
import type { AutonomyLevel } from '@crm/contracts';
import type { Db } from '@crm/db';
import { finishRun, invalid, parseTaskDraft, startRun, taskFromDraft, taskReport, TaskReportQuery, vnNowText, assertAgentBudget } from '@crm/domain';
import type { ChatGateway } from '@crm/llm';
import { accessOf, actorOf, ApiDoc, Auth, DB, RequirePermission } from '@crm/nest-common';
import { z } from 'zod';
import { TenantController } from './base.js';
import { COPILOT_AGENT_KEY } from './quote-ai.controller.js';
import { LLM } from '../tokens.js';

const AiTaskBody = z.object({
  text: z.string().trim().min(3, 'Nhập câu lệnh tạo việc').max(1000),
  contactId: z.string().uuid().optional().nullable(),
});

/** M7 bước 3: tạo việc bằng câu lệnh (A4) và báo cáo công việc, lịch hẹn. */
@Controller()
export class TaskAiController extends TenantController {
  constructor(@Inject(DB) db: Db, @Inject(LLM) private readonly llm: ChatGateway) { super(db); }

  @Get('tasks/report') @RequirePermission('task:read')
  @ApiDoc({ summary: 'Báo cáo công việc, lịch hẹn theo người, loại việc; bảng việc đang trễ (trong phạm vi dữ liệu)', query: TaskReportQuery })
  report(@Auth() p: Principal, @Query() query: Record<string, string>) {
    return this.tx(p, (tx) => taskReport(tx, query, accessOf(p)));
  }

  @Post('tasks/ai-draft') @RequirePermission('task:write') @HttpCode(200)
  @ApiDoc({ summary: 'Tạo việc từ câu lệnh (trợ lý AI): trích nội dung, khách, hạn, loại việc, người làm', body: AiTaskBody })
  async draft(@Auth() p: Principal, @Body() body: unknown) {
    const b = AiTaskBody.parse(body);
    const prep = await this.tx(p, async (tx) => {
      const cfg = await tx.selectFrom('agent_configs').select('autonomy').where('agent_key', '=', COPILOT_AGENT_KEY).executeTakeFirst();
      if (decide((cfg?.autonomy ?? 'off') as AutonomyLevel, 'write', true) !== 'execute') throw invalid('Trợ lý AI đang tắt. Bật agent Trợ lý nhân viên (A4) ở trang Agent AI rồi thử lại.');
      await assertAgentBudget(tx, COPILOT_AGENT_KEY);
      const tenant = await tx.selectFrom('tenants').select('plan').executeTakeFirstOrThrow();
      const run = await startRun(tx, p.tenantId, COPILOT_AGENT_KEY, 'task.ai_draft', { text: b.text, contactId: b.contactId ?? null, userId: p.userId });
      return { runId: run.id, plan: tenant.plan };
    });
    // Gọi LLM ngoài transaction
    let text = '', error: string | undefined, provider: string | undefined, usage = { inputTokens: 0, outputTokens: 0 };
    try {
      const res = await this.llm.chat({
        tenantId: p.tenantId, task: 'extract', temperature: 0, maxTokens: 400, timeoutMs: 30_000,
        messages: [{ role: 'system', content: taskDraftPrompt(vnNowText()) }, { role: 'user', content: b.text }],
      }, prep.plan);
      text = res.message.content; provider = res.provider; usage = res.usage;
    } catch (e) { error = (e as Error).message; }
    const draft = error ? null : parseTaskDraft(text);
    const steps = [{ seq: 1, kind: 'llm' as const, name: 'extract', input: { text: b.text }, output: draft ?? (error ? { error } : { text }) }];
    const fail = async (msg: string, rethrow?: unknown) => {
      await this.tx(p, (tx) => finishRun(tx, p.tenantId, prep.runId, { status: 'failed', output: { error: msg }, tokensIn: usage.inputTokens, tokensOut: usage.outputTokens, provider, steps }));
      throw rethrow ?? invalid(msg);
    };
    if (!draft) return fail(error ? 'Trợ lý AI đang bận, anh/chị thử lại sau hoặc tạo việc tay.' : 'Trợ lý chưa hiểu câu lệnh. Anh/chị ghi rõ việc cần làm, khách và thời gian.');
    try {
      return await this.tx(p, async (tx) => {
        const r = await taskFromDraft(tx, p.tenantId, draft, actorOf(p), { contactId: b.contactId, access: accessOf(p) });
        await finishRun(tx, p.tenantId, prep.runId, {
          status: 'completed', output: { taskId: r.task.id }, tokensIn: usage.inputTokens, tokensOut: usage.outputTokens, provider,
          steps: [...steps, { seq: 2, kind: 'tool', name: 'create_task', input: { contactId: r.contact?.id ?? null }, output: { taskId: r.task.id } }],
        });
        return { ...r, draft };
      });
    } catch (e) {
      return fail((e as Error).message, e);
    }
  }
}
