import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, migrate, withSystem, withTenant, type Db } from '@crm/db';
import { createEvent, Topics, type Actor } from '@crm/contracts';
import { handoffToHuman, recordInbound, saveConversationSummary, signupTenant } from '@crm/domain';
import { LlmGateway, MockProvider } from '@crm/llm';
import { createLogger } from '@crm/observability';
import { handleHandoffSummary, salesDemoScript } from '../src';

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)('Tóm tắt hội thoại khi chuyển người (cần TEST_DATABASE_URL)', () => {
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
    const r = await withSystem(db, (tx) => signupTenant(tx, { name: `Shop tóm tắt ${suffix}`, ownerEmail: `chu.${suffix}@tomtat.vn`, ownerName: 'Chủ' }));
    tenantId = r.tenant.id;
    owner = { type: 'user', id: r.owner!.id };
  });
  afterAll(async () => { await db?.destroy(); });

  it('agent bán hàng tắt thì không tóm tắt; bật thì tóm tắt, lưu, ghi lượt chạy; đã có tóm tắt của người thì không ghi đè', async () => {
    const { conversationId, contactId } = await run((tx) => recordInbound(tx, tenantId, {
      channel: 'zalo', externalUserId: `tt-${suffix}`, externalMessageId: `m-${suffix}`, text: 'Đơn của tôi giao chậm quá, tôi muốn gặp nhân viên',
    }));
    await run((tx) => handoffToHuman(tx, tenantId, conversationId, 'Khách yêu cầu gặp nhân viên', { type: 'agent', id: 'sales_chat' }));
    const ev = () => createEvent({ type: Topics.ConversationUpdated, tenantId, data: { conversationId, contactId, change: 'handoff', reason: 'Khách yêu cầu gặp nhân viên' } });
    const summary = () => run((tx) => tx.selectFrom('conversations').select('summary').where('id', '=', conversationId).executeTakeFirstOrThrow()).then((c) => c.summary);

    await handleHandoffSummary(deps(), ev());
    expect(await summary()).toBeNull();

    await run((tx) => tx.updateTable('agent_configs').set({ autonomy: 'draft' }).where('agent_key', '=', 'sales_chat').execute());
    await handleHandoffSummary(deps(), ev());
    const s = await summary();
    expect(s).toContain('giao chậm');
    expect(s).toContain('Khách yêu cầu gặp nhân viên');
    const runs = await run((tx) => tx.selectFrom('agent_runs').select(['status', 'trigger']).where('agent_key', '=', 'sales_chat').execute());
    expect(runs).toEqual([expect.objectContaining({ status: 'completed', trigger: 'conversation.handoff' })]);

    // Sự kiện khác không tóm tắt; nhân viên đã sửa tóm tắt thì AI không ghi đè
    await run((tx) => saveConversationSummary(tx, tenantId, conversationId, 'Người viết', owner));
    await handleHandoffSummary(deps(), ev());
    expect(await summary()).toBe('Người viết');
    await handleHandoffSummary(deps(), createEvent({ type: Topics.ConversationUpdated, tenantId, data: { conversationId, contactId, change: 'assigned' } }));
    expect((await run((tx) => tx.selectFrom('agent_runs').select('id').where('agent_key', '=', 'sales_chat').execute())).length).toBe(2);
  });
});
