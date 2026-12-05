import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, migrate, seedDemo, withTenant, DEMO_TENANT_ID, type Db } from '@crm/db';
import { createEvent, Topics } from '@crm/contracts';
import { createContact, queueEmail } from '@crm/domain';
import { createDefaultRegistry, type MockEmail } from '@crm/integrations';
import { createLogger } from '@crm/observability';
import { handleEmailSend } from '../src/email-sender';

const url = process.env.TEST_DATABASE_URL;
const T = DEMO_TENANT_ID;
const LINKS = { trackBase: 'https://api.test/api/v1/public/email/T', unsubscribeUrl: (id: string) => `https://web.test/unsubscribe?t=tok-${id}` };

describe.skipIf(!url)('M17: worker gửi email (cần TEST_DATABASE_URL)', () => {
  let db: Db;
  beforeAll(async () => { db = createDb({ connectionString: url, max: 3 }); await migrate(db); await seedDemo(db); });
  afterAll(async () => { await db?.destroy(); });

  it('gửi qua adapter giả lập, đặt link hủy đăng ký; máy chủ gửi báo lỗi thì ghi lý do', async () => {
    const actor = { type: 'system' as const, id: 'test' };
    const integrations = createDefaultRegistry();
    const mock = integrations.get<MockEmail>('email', 'mock');
    const deps = { db, integrations, log: createLogger('test', 'silent') };
    const send = async (fail: string | null) => {
      const m = await withTenant(db, T, async (tx) => {
        const c = await createContact(tx, T, { fullName: 'Khách email worker', email: `w${Date.now()}${Math.random().toString(36).slice(2, 6)}@khach.test` }, actor);
        return queueEmail(tx, T, { contactId: c.id, subject: 'Đơn đã giao', text: 'Cảm ơn bạn' }, actor, LINKS);
      });
      mock.failWith = fail;
      await handleEmailSend(deps, createEvent({ type: Topics.EmailSendRequested, tenantId: T, data: { emailId: m.id } }));
      return { m, row: await withTenant(db, T, (tx) => tx.selectFrom('email_messages').select(['status', 'provider', 'external_id', 'error']).where('id', '=', m.id).executeTakeFirstOrThrow()) };
    };
    const ok = await send(null);
    expect(ok.row).toMatchObject({ status: 'sent', provider: 'mock', error: null });
    expect(mock.sent.at(-1)).toMatchObject({ to: ok.m.to_email, subject: 'Đơn đã giao', unsubscribeUrl: `https://web.test/unsubscribe?t=tok-${ok.m.contact_id}` });
    expect(mock.sent.at(-1)!.text).toContain('Cảm ơn bạn');
    expect((await send('Sai mật khẩu SMTP')).row).toMatchObject({ status: 'failed', error: 'Sai mật khẩu SMTP' });
  });
});
