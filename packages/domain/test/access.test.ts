import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, migrate, seedDemo, withTenant, DEMO_TENANT_ID, type Db } from '@crm/db';
import type { Actor } from '@crm/contracts';
import {
  createContact, deleteBranch, deleteRole, getRole, inviteUser, listRoles, resolveLogin, saveBranch, saveRole, searchContacts, updateUser,
} from '../src';

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)('phân quyền và phạm vi dữ liệu (cần TEST_DATABASE_URL)', () => {
  let db: Db;
  let owner: Actor;
  const t = DEMO_TENANT_ID;
  const run = <T>(fn: Parameters<typeof withTenant<T>>[2]) => withTenant(db, t, fn);
  const suffix = Date.now().toString(36);

  beforeAll(async () => {
    db = createDb({ connectionString: url, max: 3 });
    await migrate(db);
    await seedDemo(db);
    const u = await run((tx) => tx.selectFrom('users').select('id').where('email', '=', 'chu@shop-demo.vn').executeTakeFirstOrThrow());
    owner = { type: 'user', id: u.id };
  });
  afterAll(async () => { await db?.destroy(); });

  it('vai trò hệ thống có mặc định, sửa được và đưa về mặc định', async () => {
    expect((await run((tx) => getRole(tx, 'sales')))?.customized).toBe(false);
    const r = await run((tx) => saveRole(tx, t, { key: 'sales', name: 'Sale', permissions: ['contact:read'], dataScope: 'own' }, owner));
    expect(r).toMatchObject({ permissions: ['contact:read'], dataScope: 'own', isSystem: true, customized: true });
    await run((tx) => deleteRole(tx, t, 'sales', owner));
    expect((await run((tx) => getRole(tx, 'sales')))?.permissions).toContain('deal:write');
    expect((await run((tx) => listRoles(tx))).some((x) => x.key === 'agent')).toBe(false);
  });

  it('chặn quyền lạ và không cho chủ cửa hàng mất quyền quản trị', async () => {
    await expect(run((tx) => saveRole(tx, t, { key: `r_${suffix}`, name: 'X', permissions: ['khong:co'], dataScope: 'all' }, owner))).rejects.toThrow('Quyền không tồn tại');
    await expect(run((tx) => saveRole(tx, t, { key: 'owner', name: 'Chủ', permissions: ['contact:read'], dataScope: 'all' }, owner))).rejects.toThrow('quản trị người dùng');
  });

  it('mời nhân viên, kích hoạt khi đăng nhập, khóa thì không vào được', async () => {
    const u = await run((tx) => inviteUser(tx, t, { email: `NV.${suffix}@shop-demo.vn`, fullName: 'Nhân viên mới', role: 'sales' }, owner));
    expect(u).toMatchObject({ status: 'invited', email: `nv.${suffix}@shop-demo.vn` });
    await expect(run((tx) => inviteUser(tx, t, { email: u.email, fullName: 'Trùng', role: 'sales' }, owner))).rejects.toThrow('đã có tài khoản');
    const login = await run((tx) => resolveLogin(tx, { mode: 'dev', sub: u.id }));
    expect('user' in login && login.role?.key).toBe('sales');
    expect((await run((tx) => tx.selectFrom('users').select('status').where('id', '=', u.id).executeTakeFirstOrThrow())).status).toBe('active');
    await run((tx) => updateUser(tx, t, u.id, { status: 'locked' }, owner));
    expect(await run((tx) => resolveLogin(tx, { mode: 'dev', sub: u.id }))).toEqual({ error: 'Tài khoản đã bị khóa' });
  });

  it('OIDC: liên kết lần đầu theo email đã xác minh', async () => {
    const u = await run((tx) => inviteUser(tx, t, { email: `kc.${suffix}@shop-demo.vn`, fullName: 'Keycloak', role: 'support' }, owner));
    expect('error' in (await run((tx) => resolveLogin(tx, { mode: 'oidc', sub: `kc-${suffix}`, email: u.email, emailVerified: false })))).toBe(true);
    const ok = await run((tx) => resolveLogin(tx, { mode: 'oidc', sub: `kc-${suffix}`, email: u.email, emailVerified: true }));
    expect('user' in ok && ok.user?.id).toBe(u.id);
    const again = await run((tx) => resolveLogin(tx, { mode: 'oidc', sub: `kc-${suffix}` }));
    expect('user' in again && again.user?.id).toBe(u.id);
  });

  it('không tự khóa mình, luôn còn một chủ cửa hàng', async () => {
    await expect(run((tx) => updateUser(tx, t, owner.id, { status: 'locked' }, owner))).rejects.toThrow('tự khóa');
    const other: Actor = { type: 'user', id: '0193a0b2-7c1e-7000-8000-0000000000ff' };
    await expect(run((tx) => updateUser(tx, t, owner.id, { role: 'manager' }, other))).rejects.toThrow('ít nhất một Chủ cửa hàng');
  });

  it('phạm vi own/branch lọc danh sách khách', async () => {
    const b = await run((tx) => saveBranch(tx, t, null, { name: `CN ${suffix}` }, owner));
    const seller = await run((tx) => inviteUser(tx, t, { email: `s.${suffix}@shop-demo.vn`, fullName: 'Sale CN', role: 'sales', branchId: b.id }, owner));
    const mine = await run((tx) => createContact(tx, t, { fullName: `Khách của sale ${suffix}` }, { type: 'user', id: seller.id }, { branchId: b.id }));
    const own = await run((tx) => searchContacts(tx, { limit: 200 }, { scope: 'own', userId: seller.id, branchId: b.id }));
    // Thấy khách mình phụ trách; khách của người khác thì không (khách mới chưa ai phụ trách đang chờ nhận hội thoại thì thấy được)
    expect(own.map((c) => c.id)).toContain(mine.id);
    expect(own.every((c) => c.owner_id === seller.id || c.owner_id === null)).toBe(true);
    const branch = await run((tx) => searchContacts(tx, { limit: 200 }, { scope: 'branch', userId: owner.id, branchId: b.id }));
    expect(branch.map((c) => c.id)).toEqual([mine.id]);
    expect((await run((tx) => searchContacts(tx, { limit: 200 }))).length).toBeGreaterThan(1);
    await expect(run((tx) => deleteBranch(tx, t, b.id, owner))).rejects.toThrow('còn nhân viên');
  });
});
