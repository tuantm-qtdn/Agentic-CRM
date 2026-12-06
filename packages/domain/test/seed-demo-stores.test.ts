import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, migrate, seedDemo, withSystem, type Db } from '@crm/db';
import { DEMO_OWNER_EMAIL, DEMO_STORES, seedDemoStores, signupTenant } from '../src';

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)('Nạp cửa hàng demo theo ngành khi SEED_DEMO (cần TEST_DATABASE_URL)', () => {
  let db: Db;
  beforeAll(async () => {
    db = createDb({ connectionString: url, max: 3 });
    await migrate(db);
    await seedDemo(db);
  });
  afterAll(async () => { await db?.destroy(); });

  const snapshot = () => withSystem(db, async (tx) => {
    const tenants = await tx.selectFrom('tenants').select(['id', 'slug', 'industry']).where('slug', 'in', DEMO_STORES.map((s) => s.slug)).execute();
    const out: Record<string, { industry: string | null; users: number; contacts: number; ownerAccount: string | null }> = {};
    for (const t of tenants) {
      const users = await tx.selectFrom('users').select((eb) => eb.fn.countAll<string>().as('n')).where('tenant_id', '=', t.id).executeTakeFirstOrThrow();
      const contacts = await tx.selectFrom('contacts').select((eb) => eb.fn.countAll<string>().as('n')).where('tenant_id', '=', t.id).executeTakeFirstOrThrow();
      const owner = await tx.selectFrom('users').select('account_id').where('tenant_id', '=', t.id).where('email', '=', DEMO_OWNER_EMAIL).executeTakeFirst();
      out[t.slug] = { industry: t.industry, users: Number(users.n), contacts: Number(contacts.n), ownerAccount: owner?.account_id ?? null };
    }
    return out;
  });

  it('tạo đủ 5 cửa hàng mã cố định, có nhân viên và khách mẫu, chủ chung tài khoản với shop-demo; chạy lại không tạo thêm, không đụng dữ liệu', async () => {
    await seedDemoStores(db);
    const first = await snapshot();
    expect(Object.keys(first).sort()).toEqual(DEMO_STORES.map((s) => s.slug).sort());
    const shopOwner = await withSystem(db, (tx) => tx.selectFrom('users').innerJoin('tenants', 'tenants.id', 'users.tenant_id')
      .select('users.account_id').where('tenants.slug', '=', 'shop-demo').where('users.email', '=', DEMO_OWNER_EMAIL).executeTakeFirstOrThrow());
    for (const s of DEMO_STORES) {
      const x = first[s.slug]!;
      expect(x.industry).toBe(s.industry);
      expect(x.users).toBeGreaterThan(1);
      expect(x.contacts).toBeGreaterThan(10);
      expect(x.ownerAccount).toBe(shopOwner.account_id);
    }
    expect(await seedDemoStores(db)).toEqual([]);
    expect(await snapshot()).toEqual(first);
  }, 300_000);

  it('cửa hàng đã tạo nhưng nạp mẫu bị ngắt (chưa có khách) thì lần sau nạp lại', async () => {
    const slug = DEMO_STORES[0].slug;
    await withSystem(db, async (tx) => {
      const t = await tx.selectFrom('tenants').select('id').where('slug', '=', slug).executeTakeFirstOrThrow();
      await tx.updateTable('tenants').set({ slug: `${slug}-cu-${Date.now().toString(36)}` }).where('id', '=', t.id).execute();
      const c = await signupTenant(tx, { name: 'Demo dở dang', ownerEmail: DEMO_OWNER_EMAIL, ownerName: 'Chủ shop', industry: 'retail' }, undefined, { slug });
      expect(c.created).toBe(true);
    });
    expect(await seedDemoStores(db)).toEqual([slug]);
    expect((await snapshot())[slug]!.contacts).toBeGreaterThan(10);
  }, 300_000);
});
