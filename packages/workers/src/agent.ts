import { runAgent } from '@crm/agent-core';
import { salesChatPrompt } from '@crm/agent-core';
import type { Principal } from '@crm/auth';
import { MessageReceivedSchema, Topics, type AutonomyLevel } from '@crm/contracts';
import { withTenant } from '@crm/db';
import { aiActive, finishRun, handoffToHuman, requestApproval, requestReply, saveDraftReply, startRun } from '@crm/domain';
import { processOnce } from '@crm/kafka';
import type { Message } from '@crm/llm';
import type { WorkerDeps } from './deps';
import { buildSalesTools } from './tools';

const GROUP = 'agent-sales-chat';
const AGENT_KEY = 'sales_chat';

/**
 * Agent Tư vấn bán hàng (A1): nghe MessageReceived, chạy vòng lặp agent ngoài transaction (gọi LLM lâu),
 * rồi ghi kết quả theo mức tự chủ: nháp / tự gửi / chờ duyệt / chuyển người.
 */
export async function startSalesAgent(d: WorkerDeps) {
  await d.bus.subscribe(GROUP, [Topics.MessageReceived], async (ev) => {
    const data = MessageReceivedSchema.parse(ev.data);
    const tenantId = ev.tenantId;

    // 1) Nhận việc (đúng một lần) + nạp ngữ cảnh trong một transaction ngắn.
    const prep = await withTenant(d.db, tenantId, async (tx) => {
      let ctx: null | { runId: string; autonomy: AutonomyLevel; persona: string; shopName: string; knowledge: string[]; history: Message[]; plan: string } = null;
      await processOnce(tx, GROUP, ev, async () => {
        const conv = await tx.selectFrom('conversations').selectAll().where('id', '=', data.conversationId).executeTakeFirstOrThrow();
        const cfg = await tx.selectFrom('agent_configs').selectAll().where('agent_key', '=', AGENT_KEY).executeTakeFirst();
        const autonomy = (cfg?.autonomy ?? 'off') as AutonomyLevel;
        // Nhân viên đã tiếp quản (Q5) hoặc kênh tắt AI thì agent không chen vào
        if (autonomy === 'off' || conv.status !== 'open' || conv.mode === 'human' || !(await aiActive(tx, conv.channel_account_id))) return;
        const tenant = await tx.selectFrom('tenants').select(['name', 'plan']).executeTakeFirstOrThrow();
        const docs = await tx.selectFrom('knowledge_docs').select(['title', 'content']).limit(20).execute();
        const msgs = await tx.selectFrom('messages').select(['direction', 'text', 'status']).where('conversation_id', '=', conv.id).where('status', 'not in', ['draft', 'internal']).orderBy('created_at', 'desc').limit(20).execute();
        const run = await startRun(tx, tenantId, AGENT_KEY, 'message.received', { conversationId: conv.id, messageId: data.messageId });
        ctx = {
          runId: run.id, autonomy, persona: cfg?.persona ?? '', shopName: tenant.name, plan: tenant.plan,
          knowledge: docs.map((k) => `${k.title}: ${k.content}`),
          history: msgs.reverse().map((m) => ({ role: m.direction === 'in' ? 'user' : 'assistant', content: m.text })),
        };
      });
      return ctx as null | { runId: string; autonomy: AutonomyLevel; persona: string; shopName: string; knowledge: string[]; history: Message[]; plan: string };
    });
    if (!prep) return;

    // 2) Chạy agent (không giữ kết nối DB trong lúc chờ LLM).
    const principal: Principal = { tenantId, userId: `agent:${AGENT_KEY}`, role: 'agent', kind: 'agent' };
    const tools = buildSalesTools(d.db, d.integrations, { conversationId: data.conversationId, contactId: data.contactId });
    const result = await runAgent(d.llm, tools, {
      runId: prep.runId, tenantId, principal, autonomy: prep.autonomy, plan: prep.plan,
      systemPrompt: salesChatPrompt({ shopName: prep.shopName, persona: prep.persona, knowledge: prep.knowledge }),
      messages: prep.history,
    });

    // 3) Ghi kết quả theo mức tự chủ.
    await withTenant(d.db, tenantId, async (tx) => {
      const actor = { type: 'agent' as const, id: AGENT_KEY };
      let status: 'completed' | 'handed_off' | 'waiting_approval' = 'completed';
      if (result.status === 'waiting_approval' && result.pendingApproval) {
        status = 'waiting_approval';
        await requestApproval(tx, tenantId, prep.runId, result.pendingApproval);
      } else if (result.status === 'handed_off') {
        status = 'handed_off';
        const conv = await tx.selectFrom('conversations').select('status').where('id', '=', data.conversationId).executeTakeFirstOrThrow();
        if (conv.status === 'open') await handoffToHuman(tx, tenantId, data.conversationId, 'Agent không xử lý được (lỗi LLM hoặc vượt số bước)', actor);
      }
      if (result.reply && status !== 'waiting_approval') {
        // Chế độ nháp: luôn để nhân viên duyệt. Các chế độ khác: gửi luôn (gửi tin là rủi ro "send").
        if (prep.autonomy === 'draft' || result.status === 'draft') await saveDraftReply(tx, tenantId, data.conversationId, result.reply, AGENT_KEY);
        else await requestReply(tx, tenantId, data.conversationId, result.reply, actor);
      }
      await finishRun(tx, tenantId, prep.runId, { status, output: { status: result.status, reply: result.reply }, tokensIn: result.usage.inputTokens, tokensOut: result.usage.outputTokens, provider: result.provider, steps: result.steps });
    });
    d.log.info({ runId: prep.runId, status: result.status, provider: result.provider }, 'agent xong');
  });
}
