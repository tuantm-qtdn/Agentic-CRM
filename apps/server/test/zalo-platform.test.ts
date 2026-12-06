import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createDb, migrate, newId, withSystem, withTenant, type Db } from '@crm/db';
import { disconnectChannelAccount, saveConnectedAccount } from '@crm/domain';
import { createDefaultRegistry, ZALO_PLATFORM_ADAPTER, zaloSignature } from '@crm/integrations';
import { IngestController } from '../src/ingest/ingest.controller.js';

const url = process.env.TEST_DATABASE_URL;
const appId = '12345000001';
const webhookKey = 'zalo-fixture-webhook-key';
const actor = { type: 'system' as const, id: 'zalo-test' };

describe.skipIf(!url)('Zalo App VNPT và hai tenant', () => {
  let db: Db;
  let controller: IngestController;
  const first = { tenant: newId(), oa: '12345100001' };
  const second = { tenant: newId(), oa: '12345100002' };

  beforeAll(async () => {
    vi.stubEnv('ZALO_PLATFORM_APP_ID', appId);
    vi.stubEnv('ZALO_PLATFORM_APP_SECRET', 'app-fixture');
    vi.stubEnv('ZALO_PLATFORM_WEBHOOK_SECRET', webhookKey);
    db = createDb({ connectionString: url });
    await migrate(db);
    controller = new IngestController(db, createDefaultRegistry(), {} as ConstructorParameters<typeof IngestController>[2]);
    for (const store of [first, second]) {
      await withSystem(db, (tx) => tx.insertInto('tenants').values({ id: store.tenant, name: 'Zalo test', slug: `oa-${store.tenant}` }).execute());
      await withTenant(db, store.tenant, async (tx) => {
        await saveConnectedAccount(tx, store.tenant, {
          channel: 'zalo', adapter: ZALO_PLATFORM_ADAPTER, externalId: store.oa, name: 'OA thử',
          seal: () => 'fixture-unused',
        }, actor);
        await tx.insertInto('zalo_platform_routes').values({ oa_id: store.oa, app_id: appId, owner_tenant_id: store.tenant }).execute();
      });
    }
  }, 60_000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    await db?.destroy();
  });

  function receive(oa: string, msgId: string, key = webhookKey, issuer = appId) {
    const timestamp = String(Date.now());
    const body = { app_id: issuer, recipient: { id: oa }, sender: { id: '12345200001' }, event_name: 'user_send_text',
      message: { msg_id: msgId, text: 'Xin chào' }, timestamp };
    const raw = JSON.stringify(body);
    const request = { body, headers: { 'x-zevent-signature': 'mac=' + zaloSignature(issuer, raw, timestamp, key) }, rawBody: Buffer.from(raw) };
    return controller.receiveZaloPlatform(request as Parameters<IngestController['receiveZaloPlatform']>[0]);
  }

  it('định tuyến hai OA, chống nhận trùng, ngắt một OA vẫn nhận được OA còn lại', async () => {
    await expect(receive(first.oa, 'zalo-platform-first')).resolves.toMatchObject({ fresh: 1 });
    await expect(receive(second.oa, 'zalo-platform-second')).resolves.toMatchObject({ fresh: 1 });
    await expect(receive(first.oa, 'zalo-platform-first')).resolves.toMatchObject({ fresh: 0 });
    await expect(receive(first.oa, 'zalo-platform-invalid', 'bad-key')).rejects.toThrow(/chữ ký/);
    await expect(receive(first.oa, 'zalo-platform-wrong-app', webhookKey, '12345000002')).rejects.toThrow(/chữ ký/);
    await withTenant(db, second.tenant, async (tx) => {
      expect(await tx.selectFrom('messages').select('external_id').execute()).toEqual([{ external_id: 'zalo-platform-second' }]);
      const inserted = await tx.insertInto('zalo_platform_routes').values({ oa_id: first.oa, app_id: appId, owner_tenant_id: second.tenant })
        .onConflict((oc) => oc.column('oa_id').doNothing()).returning('oa_id').executeTakeFirst();
      expect(inserted).toBeUndefined();
    });
    await withTenant(db, first.tenant, async (tx) => {
      expect(await tx.selectFrom('messages').select('external_id').execute()).toEqual([{ external_id: 'zalo-platform-first' }]);
      const account = await tx.selectFrom('channel_accounts').select('id').where('external_id', '=', first.oa).executeTakeFirstOrThrow();
      await disconnectChannelAccount(tx, first.tenant, account.id, actor);
    });
    await expect(receive(first.oa, 'zalo-platform-disconnected')).resolves.toEqual({ received: 0 });
    await expect(receive(second.oa, 'zalo-platform-after-disconnect')).resolves.toMatchObject({ fresh: 1 });
  });
});
