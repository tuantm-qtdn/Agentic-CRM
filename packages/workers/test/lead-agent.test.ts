import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, migrate, withSystem, withTenant, type Db } from '@crm/db';
import { createEvent, Topics, type Actor } from '@crm/contracts';
import { captureLead, createContact, CreateContactInput, recordInbound, signupTenant } from '@crm/domain';
import { LlmGateway, MockProvider } from '@crm/llm';
import { createLogger } from '@crm/observability';
import { handleLeadScoringEvent, salesDemoScript } from '../src';

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)('A2 chấm điểm lead qua gateway (cần TEST_DATABASE_URL)', () => {
  let db: Db;
  let tenantId: string;
  let owner: Actor;
  const suffix = Date.now().toString(36);
  const mock = new MockProvider('mock', salesDemoScript);
  const llm = new LlmGateway({ providers: [mock], routing: { system: { default: { providers: ['mock'] } } } });
  const deps = () => ({ db, llm, log: createLogger('test', 'silent') });
  const run = <T>(fn: Parameters<typeof withTenant<T>>[2]) => withTenant(db, tenantId, fn);

  beforeAll(async () => {
    db = createDb({ connectionString: url, max: 3 });
    await migrate(db);
    const r = await withSystem(db, (tx) => signupTenant(tx, { name: `Shop A2 ${suffix}`, ownerEmail: `chu.${suffix}@a2.vn`, ownerName: 'Chủ A2' }));
    tenantId = r.tenant.id;
    owner = { type: 'user', id: r.owner!.id };
  });
  afterAll(async () => { await db?.destroy(); });

  it('agent tắt thì không gọi LLM; bật thì chấm theo tin khách nhắn, ghi lần chạy, không đổi trạng thái hay người phụ trách', async () => {
    const { conversationId, contactId } = await run((tx) => recordInbound(tx, tenantId, {
      channel: 'zalo', externalUserId: `a2-${suffix}`, externalMessageId: `m-${suffix}`, text: 'Shop ơi áo này giá bao nhiêu, mình lấy 30 cái, ship về Hà Nội được không?',
    }));
    expect(conversationId).toBeTruthy();
    const { lead } = await run((tx) => captureLead(tx, tenantId, { contactId, source: 'zalo' }, owner));
    const ev = createEvent({ type: Topics.LeadCreated, tenantId, data: { leadId: lead.id, contactId } });

    // Test khác (flow.test) có thể đang chạy relay và agent trên cùng DB: đánh dấu sự kiện của cửa hàng này đã phát
    // trước khi bật agent, để chỉ có lời gọi trực tiếp dưới đây chấm điểm.
    await withSystem(db, (tx) => tx.updateTable('outbox').set({ published_at: new Date() }).where('tenant_id', '=', tenantId).where('published_at', 'is', null).execute());
    const before = mock.calls.length;
    await handleLeadScoringEvent(deps(), ev);
    expect(mock.calls.length).toBe(before);

    await run((tx) => tx.updateTable('agent_configs').set({ autonomy: 'draft' }).where('agent_key', '=', 'lead_nurture').execute());
    await handleLeadScoringEvent(deps(), createEvent({ type: Topics.LeadCreated, tenantId, data: { leadId: lead.id, contactId } }));
    expect(mock.calls.length).toBe(before + 1);
    expect(mock.calls.at(-1)!.task).toBe('classify');
    const after = await run((tx) => tx.selectFrom('leads').selectAll().where('id', '=', lead.id).executeTakeFirstOrThrow());
    expect(after.ai_score_delta).toBe(20);
    expect(after.ai_score_reason).toContain('Khách hỏi cụ thể');
    expect(after.score).toBe((lead.score as number) + 20);
    expect(after.status).toBe(lead.status);
    expect(after.owner_id).toBe(lead.owner_id);
    // Worker của file test khác (flow.test) chạy song song có thể tạo thêm một lần chạy cho cùng cửa hàng (sự kiện phát sau khi bật agent):
    // chỉ kiểm lần chạy của lời gọi trực tiếp ở trên có mặt, đã xong, đúng kết quả
    const runs = await run((tx) => tx.selectFrom('agent_runs').select(['status', 'output']).where('agent_key', '=', 'lead_nurture').execute());
    expect(runs).toContainEqual({ status: 'completed', output: { delta: 20, reason: after.ai_score_reason } });

    // Cùng sự kiện lần hai: bỏ qua (idempotent); tin mới ngay sau đó: chưa chấm lại (cách 10 phút)
    await handleLeadScoringEvent(deps(), createEvent({ type: Topics.MessageReceived, tenantId, data: { contactId, conversationId, messageId: lead.id, channel: 'zalo', text: 'ok' } }));
    expect(mock.calls.length).toBe(before + 1);
  });

  it('khách chưa nhắn và lead chưa có nhu cầu thì không gọi LLM', async () => {
    const c = await run((tx) => createContact(tx, tenantId, CreateContactInput.parse({ fullName: `Trống ${suffix}` }), owner));
    const { lead } = await run((tx) => captureLead(tx, tenantId, { contactId: c.id, source: 'manual' }, owner));
    const before = mock.calls.length;
    await handleLeadScoringEvent(deps(), createEvent({ type: Topics.LeadCreated, tenantId, data: { leadId: lead.id, contactId: c.id } }));
    expect(mock.calls.length).toBe(before);
  });
});
