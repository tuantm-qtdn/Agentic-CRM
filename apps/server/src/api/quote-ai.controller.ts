import { Body, Controller, HttpCode, Inject, Post } from '@nestjs/common';
import { decide, quoteDraftPrompt } from '@crm/agent-core';
import { hasPermission, type Principal } from '@crm/auth';
import type { AutonomyLevel } from '@crm/contracts';
import type { Db } from '@crm/db';
import { finishRun, invalid, parseQuoteDraft, quoteFromDraft, startRun, assertAgentBudget } from '@crm/domain';
import type { ChatGateway } from '@crm/llm';
import { accessOf, actorOf, ApiDoc, Auth, DB, RequirePermission } from '@crm/nest-common';
import { z } from 'zod';
import { TenantController } from './base.js';
import { LLM } from '../tokens.js';

export const COPILOT_AGENT_KEY = 'copilot';
const AiDraftBody = z.object({
  text: z.string().trim().min(3, 'Nhập câu lệnh báo giá').max(2000),
  contactId: z.string().uuid().optional().nullable(),
});

/**
 * A4: tạo báo giá nháp bằng câu lệnh. LLM (qua gateway) chỉ trích khách, sản phẩm, số lượng, chiết khấu;
 * giá, VAT, hạn mức chiết khấu theo danh mục như tạo tay. Báo giá luôn là nháp để nhân viên xem lại rồi mới gửi.
 */
@Controller()
export class QuoteAiController extends TenantController {
  constructor(@Inject(DB) db: Db, @Inject(LLM) private readonly llm: ChatGateway) { super(db); }

  @Post('quotes/ai-draft') @RequirePermission('order:write') @HttpCode(200)
  @ApiDoc({ summary: 'Tạo báo giá nháp từ câu lệnh (trợ lý AI); trả về báo giá và các sản phẩm chưa tìm thấy', body: AiDraftBody })
  async draft(@Auth() p: Principal, @Body() body: unknown) {
    const b = AiDraftBody.parse(body);
    const actor = actorOf(p);
    // Chính sách chung của agent: trợ lý nội bộ phải được bật; tạo nháp là thao tác ghi nội bộ
    const prep = await this.tx(p, async (tx) => {
      const cfg = await tx.selectFrom('agent_configs').select('autonomy').where('agent_key', '=', COPILOT_AGENT_KEY).executeTakeFirst();
      if (decide((cfg?.autonomy ?? 'off') as AutonomyLevel, 'write', true) !== 'execute') throw invalid('Trợ lý AI đang tắt. Bật agent Trợ lý nhân viên (A4) ở trang Agent AI rồi thử lại.');
      await assertAgentBudget(tx, COPILOT_AGENT_KEY);
      const tenant = await tx.selectFrom('tenants').select('plan').executeTakeFirstOrThrow();
      const run = await startRun(tx, p.tenantId, COPILOT_AGENT_KEY, 'quote.ai_draft', { text: b.text, contactId: b.contactId ?? null, userId: p.userId });
      return { runId: run.id, plan: tenant.plan };
    });

    // Gọi LLM ngoài transaction
    let text = '', error: string | undefined, provider: string | undefined, usage = { inputTokens: 0, outputTokens: 0 };
    try {
      const res = await this.llm.chat({
        tenantId: p.tenantId, task: 'extract', temperature: 0, maxTokens: 600, timeoutMs: 30_000,
        messages: [{ role: 'system', content: quoteDraftPrompt() }, { role: 'user', content: b.text }],
      }, prep.plan);
      text = res.message.content; provider = res.provider; usage = res.usage;
    } catch (e) { error = (e as Error).message; }
    const draft = error ? null : parseQuoteDraft(text);

    const fail = async (msg: string, rethrow?: unknown) => {
      await this.tx(p, (tx) => finishRun(tx, p.tenantId, prep.runId, {
        status: 'failed', output: { error: msg }, tokensIn: usage.inputTokens, tokensOut: usage.outputTokens, provider,
        steps: [{ seq: 1, kind: 'llm', name: 'extract', input: { text: b.text }, output: error ? { error } : { text } }],
      }));
      throw rethrow ?? invalid(msg);
    };
    if (!draft) return fail(error ? 'Trợ lý AI đang bận, anh/chị thử lại sau hoặc tạo báo giá tay.' : 'Trợ lý chưa hiểu câu lệnh. Anh/chị ghi rõ khách, sản phẩm và số lượng.');

    try {
      return await this.tx(p, async (tx) => {
        const r = await quoteFromDraft(tx, p.tenantId, draft, actor, { contactId: b.contactId ?? undefined, access: accessOf(p), unlimitedDiscount: hasPermission(p, 'settings:manage'), branchId: p.branchId });
        await finishRun(tx, p.tenantId, prep.runId, {
          status: 'completed', output: { quoteId: r.quote.id, code: r.quote.code, unmatched: r.unmatched }, tokensIn: usage.inputTokens, tokensOut: usage.outputTokens, provider,
          steps: [
            { seq: 1, kind: 'llm', name: 'extract', input: { text: b.text }, output: draft },
            { seq: 2, kind: 'tool', name: 'create_quote_draft', input: { contactId: r.contact.id, items: r.matched.map((m) => ({ productId: m.productId, quantity: m.quantity })) }, output: { code: r.quote.code } },
          ],
        });
        return { quote: r.quote, contact: r.contact, matched: r.matched, unmatched: r.unmatched, draft };
      });
    } catch (e) {
      return fail((e as Error).message, e);
    }
  }
}
