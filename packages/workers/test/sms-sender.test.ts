import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, migrate, seedDemo, withTenant, DEMO_TENANT_ID, type Db } from '@crm/db';
import { createEvent, Topics } from '@crm/contracts';
import { createContact, queueSms } from '@crm/domain';
import { createDefaultRegistry, type MockSms } from '@crm/integrations';
import { createLogger } from '@crm/observability';
import { handleSmsSend } from '../src/sms-sender';

const url = process.env.TEST_DATABASE_URL;
const T = DEMO_TENANT_ID;

describe.skipIf(!url)('M16: worker gửi SMS (cần TEST_DATABASE_URL)', () => {
  let db: Db;
  beforeAll(async () => { db = createDb({ connectionString: url, max: 3 }); await migrate(db); await seedDemo(db); });
  afterAll(async () => { await db?.destroy(); });

  it('gửi qua adapter giả lập khi chưa nối nhà cung cấp; nhà mạng báo lỗi thì ghi lý do', async () => {
    const actor = { type: 'system' as const, id: 'test' };
    const integrations = createDefaultRegistry();
    const mock = integrations.get<MockSms>('sms', 'mock');
    const deps = { db, integrations, log: createLogger('test', 'silent') };
    const send = async (fail: string | null) => {
      const m = await withTenant(db, T, async (tx) => {
        const c = await createContact(tx, T, { fullName: 'Khách SMS worker', phone: `09${String(Date.now()).slice(-8)}` }, actor);
        return queueSms(tx, T, { contactId: c.id, text: 'Don hang da giao' }, actor);
      });
      mock.failWith = fail;
      await handleSmsSend(deps, createEvent({ type: Topics.SmsSendRequested, tenantId: T, data: { smsId: m.id } }));
      return withTenant(db, T, (tx) => tx.selectFrom('sms_messages').select(['status', 'provider', 'external_id', 'error', 'to_phone']).where('id', '=', m.id).executeTakeFirstOrThrow());
    };
    const ok = await send(null);
    expect(ok).toMatchObject({ status: 'sent', provider: 'mock', error: null });
    expect(ok.external_id).toMatch(/^mock-/);
    expect(mock.sent.at(-1)).toMatchObject({ to: ok.to_phone, text: 'Don hang da giao' });
    expect(await send('Brandname chưa được duyệt')).toMatchObject({ status: 'failed', error: 'Brandname chưa được duyệt' });
  });
});
