import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, migrate, newId, seedDemo, withSystem, withTenant, DEMO_TENANT_ID, type Db } from '../src';

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)('cô lập tenant bằng RLS (cần TEST_DATABASE_URL)', () => {
  let db: Db;
  const otherTenant = newId();

  beforeAll(async () => {
    db = createDb({ connectionString: url, max: 3 });
    await migrate(db);
    await seedDemo(db);
    await withSystem(db, (tx) =>
      tx.insertInto('tenants').values({ id: otherTenant, slug: `t-${otherTenant.slice(-8)}`, name: 'Tenant khác' }).execute(),
    );
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it('migration chạy lại không lỗi', async () => {
    expect(await migrate(db)).toEqual([]);
  });

  it('tenant demo thấy khách của mình', async () => {
    const rows = await withTenant(db, DEMO_TENANT_ID, (tx) => tx.selectFrom('contacts').selectAll().execute());
    expect(rows.length).toBeGreaterThanOrEqual(2);
  });

  it('tenant khác không thấy khách của tenant demo', async () => {
    const rows = await withTenant(db, otherTenant, (tx) => tx.selectFrom('contacts').selectAll().execute());
    expect(rows).toHaveLength(0);
  });

  it('không thể ghi dữ liệu sang tenant khác', async () => {
    await expect(
      withTenant(db, otherTenant, (tx) =>
        tx.insertInto('contacts').values({ tenant_id: DEMO_TENANT_ID, id: newId(), full_name: 'X', phone: null, email: null, company_id: null, owner_id: null, branch_id: null, summary: null }).execute(),
      ),
    ).rejects.toThrow(/row-level security/);
  });
});
