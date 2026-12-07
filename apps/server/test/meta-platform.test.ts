import { createHmac } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createDb, migrate, newId, withSystem, withTenant, type Db } from '@crm/db';
import { disconnectChannelAccount, saveConnectedAccount } from '@crm/domain';
import { createDefaultRegistry } from '@crm/integrations';
import { IngestController } from '../src/ingest/ingest.controller.js';

const url = process.env.TEST_DATABASE_URL;
const appId = '93512345';
const secret = 'meta-fixture-app-secret';
const actor = { type: 'system' as const, id: 'meta-platform-test' };

describe.skipIf(!url)('Webhook Meta dùng chung', () => {
  const stores = [{ tenant: newId(), page: '93500001' }, { tenant: newId(), page: '93500002' }];
  let db: Db;
  let controller: IngestController;

  beforeAll(async () => {
    vi.stubEnv('META_PLATFORM_APP_ID', appId);
    vi.stubEnv('META_PLATFORM_APP_SECRET', secret);
    vi.stubEnv('META_PLATFORM_WEBHOOK_VERIFY_TOKEN', 'fixture-verify');
    db = createDb({ connectionString: url });
    await migrate(db);
    controller = new IngestController(db, createDefaultRegistry(), {} as ConstructorParameters<typeof IngestController>[2]);
    for (const { tenant, page } of stores) {
      await withSystem(db, (tx) => tx.insertInto('tenants').values({ id: tenant, name: 'Meta test', slug: `meta-${tenant}` }).execute());
      await withTenant(db, tenant, async (tx) => {
        await saveConnectedAccount(tx, tenant, {
          channel: 'messenger', adapter: 'facebook', externalId: page, name: 'Trang thử', managedAppId: appId,
          seal: () => 'fixture-unused',
        }, actor);
        await tx.insertInto('meta_platform_routes').values({ adapter: 'facebook', app_id: appId, external_id: page, owner_tenant_id: tenant }).execute();
      });
    }
  }, 60_000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    await db?.destroy();
  });

  function send(pages: string[], key = secret, suffix = 'a') {
    const body = {
      object: 'page',
      entry: pages.map((page) => ({
        id: page, messaging: [{ sender: { id: '93512001' }, recipient: { id: page }, timestamp: Date.now(),
          message: { mid: `meta-${page}-${suffix}`, text: 'Xin chào' } }],
      })),
    };
    const rawBody = Buffer.from(JSON.stringify(body));
    const signature = 'sha256=' + createHmac('sha256', key).update(rawBody).digest('hex');
    return controller.receiveMetaPlatform({ body, rawBody, headers: { 'x-hub-signature-256': signature } });
  }

  it('xác minh webhook và đưa từng tin vào đúng tenant trong một lô chung', async () => {
    expect(controller.verifyMetaPlatform('subscribe', 'fixture-verify', 'test-challenge')).toBe('test-challenge');
    await expect(send(stores.map((store) => store.page), 'wrong')).rejects.toThrow(/chữ ký/);
    await expect(send(stores.map((store) => store.page))).resolves.toEqual({ received: 2 });
    for (const { tenant, page } of stores) {
      await withTenant(db, tenant, async (tx) => {
        expect(await tx.selectFrom('messages').select('external_id').execute()).toEqual([{ external_id: `meta-${page}-a` }]);
      });
    }
    const first = stores[0]!;
    await withTenant(db, first.tenant, async (tx) => {
      const account = await tx.selectFrom('channel_accounts').select('id').where('external_id', '=', first.page).executeTakeFirstOrThrow();
      await disconnectChannelAccount(tx, first.tenant, account.id, actor);
    });
    await expect(send([first.page], secret, 'after-disconnect')).resolves.toEqual({ received: 0 });
  });
});
