import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, migrate, withSystem, withTenant, type Db } from '@crm/db';
import { permissionsOf } from '@crm/auth';
import type { Actor } from '@crm/contracts';
import { getRole, saveRole, signupTenant } from '../src';

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)('Dùng thử vòng 1: trường ngày sinh trùng, nhãn "Đã sửa" của vai trò (cần TEST_DATABASE_URL)', () => {
  let db: Db;
  let tenantId: string;
  let owner: Actor;
  const suffix = Date.now().toString(36);
  const run = <T>(fn: Parameters<typeof withTenant<T>>[2]) => withTenant(db, tenantId, fn);

  beforeAll(async () => {
    db = createDb({ connectionString: url, max: 2 });
    await migrate(db);
    const r = await withSystem(db, (tx) => signupTenant(tx, { name: `Spa P ${suffix}`, ownerEmail: `p.${suffix}@p.vn`, ownerName: 'Chủ', industry: 'spa' }));
    tenantId = r.tenant.id;
    owner = { type: 'user', id: r.owner!.id };
  });
  afterAll(async () => { await db?.destroy(); });

  it('P1: mẫu spa không tạo trường tùy chỉnh "Ngày sinh" trùng trường có sẵn', async () => {
    const defs = await run((tx) => tx.selectFrom('custom_field_defs').select('key').where('entity', '=', 'contact').execute());
    expect(defs.map((d) => d.key)).not.toContain('ngay_sinh');
    expect(defs.length).toBeGreaterThan(0);
  });

  it('P3: đổi phạm vi vai sale rồi đổi về mặc định thì không còn "Đã sửa"', async () => {
    const base = { key: 'sales', name: 'Nhân viên bán hàng', description: null, permissions: [...permissionsOf('sales')] };
    await run((tx) => saveRole(tx, tenantId, { ...base, dataScope: 'all' }, owner));
    expect((await run((tx) => getRole(tx, 'sales')))?.customized).toBe(true);
    await run((tx) => saveRole(tx, tenantId, { ...base, dataScope: 'own' }, owner));
    expect((await run((tx) => getRole(tx, 'sales')))?.customized).toBe(false);
  });
});
