import { Body, Controller, Get, HttpCode, Inject, Post, Query } from '@nestjs/common';
import { dataQaPrompt, decide } from '@crm/agent-core';
import type { Principal } from '@crm/auth';
import type { AutonomyLevel } from '@crm/contracts';
import type { Db } from '@crm/db';
import {
  assertAgentBudget, breakdownFields, detectInsights, DIMENSION_LABEL, finishRun, METRICS, parsePlanJson, parseQuestion, PERIODS, QueryPlan, queryCatalogText, runQueryPlan,
  SAMPLE_QUESTIONS, startRun, vnNowText, type QueryPlan as Plan,
} from '@crm/domain';
import type { ChatGateway } from '@crm/llm';
import { accessOf, ApiDoc, Auth, DB, RequirePermission } from '@crm/nest-common';
import { z } from 'zod';
import { TenantController } from './base.js';
import { LLM } from '../tokens.js';

export const ANALYTICS_AGENT_KEY = 'analytics';
const FieldsQuery = z.object({ metric: z.enum(Object.keys(METRICS) as [keyof typeof METRICS, ...(keyof typeof METRICS)[]]) });
const AskBody = z.object({ question: z.string().trim().min(3, 'Nhập câu hỏi').max(500) });

/**
 * M9 Hỏi đáp dữ liệu (A7): câu hỏi tiếng Việt → kế hoạch truy vấn trong danh mục cố định → số liệu từ DB theo phạm vi người hỏi.
 * Agent Phân tích bật thì LLM đọc câu hỏi (không thấy dữ liệu); tắt hoặc LLM trả sai thì đọc bằng từ khóa.
 */
@Controller()
export class AnalyticsController extends TenantController {
  constructor(@Inject(DB) db: Db, @Inject(LLM) private readonly llm: ChatGateway) { super(db); }

  @Get('analytics/catalog') @RequirePermission('report:read')
  @ApiDoc({ summary: 'Danh mục chỉ số, cách chia nhóm, kỳ và câu hỏi mẫu' })
  catalog() {
    return {
      metrics: Object.entries(METRICS).map(([key, m]) => ({ key, label: m.label, unit: m.unit, dims: m.dims })),
      dimensions: DIMENSION_LABEL, periods: PERIODS, samples: SAMPLE_QUESTIONS,
    };
  }

  @Get('analytics/fields') @RequirePermission('report:read')
  @ApiDoc({ summary: 'Trường tùy chỉnh dạng lựa chọn, có/không dùng để chia nhóm một chỉ số (theo quyền xem của người hỏi)', query: FieldsQuery })
  fields(@Auth() p: Principal, @Query() q: unknown) {
    const { metric } = FieldsQuery.parse(q);
    return this.tx(p, (tx) => breakdownFields(tx, metric, accessOf(p)));
  }

  @Post('analytics/query') @RequirePermission('report:read') @HttpCode(200)
  @ApiDoc({ summary: 'Chạy một kế hoạch truy vấn trong danh mục (đổi kỳ, chia nhóm từ màn hình)', body: QueryPlan })
  query(@Auth() p: Principal, @Body() body: unknown) {
    return this.tx(p, (tx) => runQueryPlan(tx, body, accessOf(p)));
  }

  @Post('analytics/ask') @RequirePermission('report:read') @HttpCode(200)
  @ApiDoc({ summary: 'Hỏi số liệu bằng tiếng Việt; trả câu trả lời ghép từ số liệu DB và bảng chi tiết', body: AskBody })
  async ask(@Auth() p: Principal, @Body() body: unknown) {
    const { question } = AskBody.parse(body);
    const prep = await this.tx(p, async (tx) => {
      const cfg = await tx.selectFrom('agent_configs').select('autonomy').where('agent_key', '=', ANALYTICS_AGENT_KEY).executeTakeFirst();
      if (decide((cfg?.autonomy ?? 'off') as AutonomyLevel, 'read', true) !== 'execute') return null;
      try { await assertAgentBudget(tx, ANALYTICS_AGENT_KEY); } catch { return null; }
      const tenant = await tx.selectFrom('tenants').select('plan').executeTakeFirstOrThrow();
      const run = await startRun(tx, p.tenantId, ANALYTICS_AGENT_KEY, 'analytics.ask', { question, userId: p.userId });
      return { plan: tenant.plan, runId: run.id };
    });
    let plan: Plan | null = null;
    let by: 'ai' | 'rules' = 'rules';
    if (prep) {
      let text = '', error: string | undefined, provider: string | undefined, usage = { inputTokens: 0, outputTokens: 0 };
      try {
        const res = await this.llm.chat({
          tenantId: p.tenantId, task: 'copilot', temperature: 0, maxTokens: 200, timeoutMs: 20_000,
          messages: [{ role: 'system', content: dataQaPrompt({ nowVn: vnNowText(), catalog: queryCatalogText() }) }, { role: 'user', content: question }],
        }, prep.plan);
        text = res.message.content; provider = res.provider; usage = res.usage;
      } catch (e) { error = (e as Error).message; }
      plan = text ? parsePlanJson(text) : null;
      if (plan) by = 'ai';
      await this.tx(p, (tx) => finishRun(tx, p.tenantId, prep.runId, {
        status: plan ? 'completed' : 'failed', output: plan ? { plan } : { error: error ?? 'Không hiểu câu hỏi', text }, tokensIn: usage.inputTokens, tokensOut: usage.outputTokens, provider,
        steps: [{ seq: 1, kind: 'llm', name: 'analytics.plan', input: { question }, output: plan ? { plan } : { error: error ?? text } }],
      }));
    }
    plan ??= parseQuestion(question);
    if (!plan) return { understood: false, question, answer: 'Em chưa hiểu câu hỏi. Anh/chị thử hỏi về doanh thu, số đơn, khách mới, lead, cơ hội thắng, công nợ hoặc ticket, kèm kỳ (hôm nay, tuần này, tháng trước…).', samples: SAMPLE_QUESTIONS };
    const result = await this.tx(p, (tx) => runQueryPlan(tx, plan, accessOf(p)));
    return { understood: true, question, by, ...result };
  }

  @Get('analytics/insights') @RequirePermission('report:read')
  @ApiDoc({ summary: 'A7: tín hiệu cần chú ý (doanh thu giảm, lead bị bỏ quên, công nợ quá hạn, ticket trễ hạn, việc quá hạn)' })
  insights(@Auth() p: Principal) {
    return this.tx(p, (tx) => detectInsights(tx, accessOf(p)));
  }
}
