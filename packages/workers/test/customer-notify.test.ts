import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createDb, migrate, seedDemo, withTenant, DEMO_TENANT_ID, type Db } from '@crm/db';
import { createEvent, Topics } from '@crm/contracts';
import { createContact, queueCustomerNotification } from '@crm/domain';
import { createDefaultRegistry } from '@crm/integrations';
import { createLogger } from '@crm/observability';
import { handleCustomerNotification } from '../src/customer-notify';

const url = process.env.TEST_DATABASE_URL;
const T = DEMO_TENANT_ID;

describe.skipIf(!url)('M7: gửi tin nhắc khách (cần TEST_DATABASE_URL)', () => {
  let db: Db;
  beforeAll(async () => { db = createDb({ connectionString: url, max: 3 }); await migrate(db); await seedDemo(db); });
  afterAll(async () => { await db?.destroy(); });

  it('ZNS chưa nối kênh thật thì ghi đã gửi (giả lập); SMS đi qua adapter SMS giả lập', async () => {
    const actor = { type: 'system' as const, id: 'test' };
    const deps = { db, integrations: createDefaultRegistry(), log: createLogger('test', 'silent') };
    for (const channel of ['zns', 'sms'] as const) {
      const n = await withTenant(db, T, async (tx) => {
        const c = await createContact(tx, T, { fullName: `Khách nhắc ${channel}`, phone: `09${String(Date.now()).slice(-8)}` }, actor);
        return queueCustomerNotification(tx, T, { contactId: c.id, channel, template: 'appointment_reminder', params: { service: 'Gội', time: '09:00', shop: 'A' }, dedupKey: `t:${randomUUID()}` });
      });
      expect(n.status).toBe('queued');
      await handleCustomerNotification(deps, createEvent({ type: Topics.CustomerNotificationRequested, tenantId: T, data: { notificationId: n.id, channel } }));
      const row = await withTenant(db, T, (tx) => tx.selectFrom('customer_notifications').select(['status', 'provider']).where('id', '=', n.id!).executeTakeFirstOrThrow());
      expect(row).toEqual({ status: 'sent', provider: `mock-${channel}` });
    }
  });
});
