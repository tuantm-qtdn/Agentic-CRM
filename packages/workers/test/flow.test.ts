import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, migrate, seedDemo, withTenant, DEMO_TENANT_ID, type Db } from '@crm/db';
import { recordInbound } from '@crm/domain';
import { InMemoryEventBus } from '@crm/kafka';
import { createLogger } from '@crm/observability';
import { salesDemoScript, startRoles } from '../src';
import { MockProvider, type ChatRequest } from '@crm/llm';

describe('kịch bản demo', () => {
  it('hỏi giá thì gọi search_products, có kết quả thì trả lời kèm giá', () => {
    const req: ChatRequest = { tenantId: 't', task: 'agent_chat', messages: [{ role: 'user', content: 'kem chống nắng giá bao nhiêu shop' }] };
    const m1 = salesDemoScript(req);
    expect(m1.toolCalls?.[0].name).toBe('search_products');
    const m2 = salesDemoScript({ ...req, messages: [...req.messages, m1, { role: 'tool', name: 'search_products', content: JSON.stringify([{ name: 'Kem', priceVnd: 265000, stock: 3 }]) }] });
    expect(m2.content).toContain('265.000đ');
    expect(new MockProvider('mock', salesDemoScript)).toBeTruthy();
  });
});

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)('luồng đầu-cuối: tin Zalo → agent → gửi trả lời (cần TEST_DATABASE_URL)', () => {
  let db: Db;
  let stop: () => Promise<void>;
  beforeAll(async () => {
    db = createDb({ connectionString: url, max: 5 });
    await migrate(db);
    await seedDemo(db);
    await withTenant(db, DEMO_TENANT_ID, (tx) => tx.updateTable('agent_configs').set({ autonomy: 'auto' }).where('agent_key', '=', 'sales_chat').execute());
    stop = await startRoles(['relay', 'sender', 'agent'], { db, bus: new InMemoryEventBus({ async: true }), log: createLogger('test', 'silent') });
  });
  afterAll(async () => { await stop?.(); await db?.destroy(); });

  it('agent trả lời giá lấy từ danh mục và tin được gửi qua adapter', async () => {
    const extId = `zl-${Date.now()}`;
    const { conversationId } = await withTenant(db, DEMO_TENANT_ID, (tx) => recordInbound(tx, DEMO_TENANT_ID, { channel: 'zalo', externalUserId: extId, externalMessageId: `m-${extId}`, text: 'Kem chống nắng giá bao nhiêu shop?' }));
    let out: { text: string; status: string } | undefined;
    // Chờ tối đa 20 s: khi chạy song song với test khác, relay còn phải phát các sự kiện tồn trong outbox.
    for (let i = 0; i < 200 && out?.status !== 'sent'; i++) {
      await new Promise((r) => setTimeout(r, 100));
      out = await withTenant(db, DEMO_TENANT_ID, (tx) => tx.selectFrom('messages').select(['text', 'status']).where('conversation_id', '=', conversationId).where('direction', '=', 'out').executeTakeFirst());
    }
    expect(out?.status).toBe('sent');
    expect(out?.text).toContain('265.000đ');
    const run = await withTenant(db, DEMO_TENANT_ID, (tx) => tx.selectFrom('agent_runs').selectAll().where('agent_key', '=', 'sales_chat').orderBy('started_at', 'desc').executeTakeFirstOrThrow());
    expect(run.status).toBe('completed');
  }, 30_000);
});
