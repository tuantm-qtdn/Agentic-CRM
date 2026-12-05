import { Body, Controller, Get, HttpCode, Inject, Param, Post, Put, Query } from '@nestjs/common';
import { decide, inboxSuggestPrompt, inboxSummaryPrompt } from '@crm/agent-core';
import type { Principal } from '@crm/auth';
import type { AutonomyLevel } from '@crm/contracts';
import type { Db, Tx } from '@crm/db';
import { cleanAiText, conversationContext, finishRun, inboxReport, InboxReportQuery, inboxScope, invalid, notFound, saveConversationSummary, startRun, assertAgentBudget, knowledgeFor } from '@crm/domain';
import type { ChatGateway } from '@crm/llm';
import { accessOf, actorOf, ApiDoc, Auth, DB, RequirePermission } from '@crm/nest-common';
import { z } from 'zod';
import { TenantController } from './base.js';
import { COPILOT_AGENT_KEY } from './quote-ai.controller.js';
import { LLM } from '../tokens.js';

const SummaryBody = z.object({ summary: z.string().trim().min(1, 'Nhập tóm tắt').max(2000) });

/**
 * A4 trong hộp thư: tóm tắt hội thoại, gợi ý câu trả lời cho nhân viên (nhân viên luôn đọc, sửa rồi mới gửi); báo cáo hộp thư.
 * LLM chỉ nhận lời thoại và kiến thức cửa hàng, không nhận SĐT, email hay trường nhạy cảm của khách.
 */
@Controller()
export class InboxAiController extends TenantController {
  constructor(@Inject(DB) db: Db, @Inject(LLM) private readonly llm: ChatGateway) { super(db); }

  private async scoped(tx: Tx, p: Principal, id: string) {
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw notFound('hội thoại');
    const c = await tx.selectFrom('conversations').innerJoin('contacts', 'contacts.id', 'conversations.contact_id').select('conversations.id')
      .where('conversations.id', '=', id).where(inboxScope(accessOf(p))).executeTakeFirst();
    if (!c) throw notFound('hội thoại');
  }

  /** Chuẩn bị chạy trợ lý: kiểm tra chính sách agent, nạp ngữ cảnh, mở lượt chạy để xem lại ở Agent Studio. */
  private async prepare(p: Principal, id: string, trigger: string) {
    return this.tx(p, async (tx) => {
      await this.scoped(tx, p, id);
      const cfg = await tx.selectFrom('agent_configs').select(['autonomy', 'persona', 'goal']).where('agent_key', '=', COPILOT_AGENT_KEY).executeTakeFirst();
      if (decide((cfg?.autonomy ?? 'off') as AutonomyLevel, 'read', true) !== 'execute') throw invalid('Trợ lý AI đang tắt. Bật agent Trợ lý nhân viên (A4) ở trang Agent AI rồi thử lại.');
      await assertAgentBudget(tx, COPILOT_AGENT_KEY);
      const ctx = await conversationContext(tx, id);
      const tenant = await tx.selectFrom('tenants').select(['name', 'plan']).executeTakeFirstOrThrow();
      const knowledge = await knowledgeFor(tx, ctx.lastCustomerText || ctx.transcript.slice(-800));
      const run = await startRun(tx, p.tenantId, COPILOT_AGENT_KEY, trigger, { conversationId: id, userId: p.userId });
      return { ctx, tenant, persona: cfg?.persona ?? '', goal: cfg?.goal ?? '', knowledge, runId: run.id };
    });
  }

  private async complete(p: Principal, prep: { runId: string; tenant: { plan: string } }, system: string, user: string, task: 'summarize' | 'copilot', maxTokens: number) {
    let text = '', error: string | undefined, provider: string | undefined, usage = { inputTokens: 0, outputTokens: 0 };
    try {
      const res = await this.llm.chat({ tenantId: p.tenantId, task, temperature: 0.3, maxTokens, timeoutMs: 30_000, messages: [{ role: 'system', content: system }, { role: 'user', content: user }] }, prep.tenant.plan);
      text = cleanAiText(res.message.content); provider = res.provider; usage = res.usage;
    } catch (e) { error = (e as Error).message; }
    const finish = (tx: Tx) => finishRun(tx, p.tenantId, prep.runId, {
      status: error || !text ? 'failed' : 'completed', output: error ? { error } : { text }, tokensIn: usage.inputTokens, tokensOut: usage.outputTokens, provider,
      steps: [{ seq: 1, kind: 'llm', name: task, input: {}, output: error ? { error } : { text } }],
    });
    return { text, error, finish };
  }

  @Post('conversations/:id/ai-summary') @RequirePermission('conversation:reply') @HttpCode(200)
  @ApiDoc({ summary: 'AI tóm tắt hội thoại và lưu cho người tiếp nhận (trợ lý A4 phải bật)' })
  async summarize(@Auth() p: Principal, @Param('id') id: string) {
    const prep = await this.prepare(p, id, 'inbox.summary');
    const r = await this.complete(p, prep, inboxSummaryPrompt(prep.tenant.name),
      `${prep.ctx.conv.handoff_reason ? `Lý do chuyển: ${prep.ctx.conv.handoff_reason}\n` : ''}Hội thoại với khách ${prep.ctx.conv.full_name}:\n${prep.ctx.transcript}`, 'summarize', 400);
    return this.tx(p, async (tx) => {
      await r.finish(tx);
      if (!r.text) throw invalid('Trợ lý AI đang bận, anh/chị thử lại sau.');
      return saveConversationSummary(tx, p.tenantId, id, r.text, { type: 'agent', id: COPILOT_AGENT_KEY });
    });
  }

  @Put('conversations/:id/summary') @RequirePermission('conversation:reply')
  @ApiDoc({ summary: 'Sửa tóm tắt hội thoại', body: SummaryBody })
  saveSummary(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    const b = SummaryBody.parse(body);
    return this.tx(p, async (tx) => { await this.scoped(tx, p, id); return saveConversationSummary(tx, p.tenantId, id, b.summary, actorOf(p)); });
  }

  @Post('conversations/:id/ai-suggest') @RequirePermission('conversation:reply') @HttpCode(200)
  @ApiDoc({ summary: 'AI gợi ý câu trả lời cho tin cuối của khách (không gửi; nhân viên sửa rồi gửi)' })
  async suggest(@Auth() p: Principal, @Param('id') id: string) {
    const prep = await this.prepare(p, id, 'inbox.suggest');
    const r = await this.complete(p, prep, inboxSuggestPrompt({ shopName: prep.tenant.name, knowledge: prep.knowledge, persona: prep.persona, goal: prep.goal }),
      `Hội thoại với khách:\n${prep.ctx.transcript}\n\nSoạn câu trả lời cho tin cuối của khách.`, 'copilot', 300);
    await this.tx(p, (tx) => r.finish(tx));
    if (!r.text) throw invalid('Trợ lý AI đang bận, anh/chị thử lại sau.');
    return { text: r.text };
  }

  @Get('inbox/report') @RequirePermission('report:read')
  @ApiDoc({ summary: 'Báo cáo hộp thư theo khoảng ngày: theo kênh, nhân viên, ngày; AI tự xử lý, thời gian phản hồi, quá hạn', query: InboxReportQuery })
  report(@Auth() p: Principal, @Query() query: Record<string, string>) {
    return this.tx(p, (tx) => inboxReport(tx, InboxReportQuery.parse(query), accessOf(p)));
  }
}
