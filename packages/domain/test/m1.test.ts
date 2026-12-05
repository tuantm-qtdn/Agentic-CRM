import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, migrate, newId, seedDemo, withSystem, withTenant, type Db } from '@crm/db';
import type { Actor } from '@crm/contracts';
import {
  createContact, createServiceKey, getTenantSettings, handoverPreview, inviteUser, listContacts, ListQuery, listMemberships, listUsers,
  offboardUser, resendInvite, resolveLogin, saveBranch, saveRole, saveTeam, signupTenant, updateTenantSettings, updateUser, verifyServiceKey,
} from '../src';

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)('M1: cửa hàng, tài khoản nhiều cửa hàng, nhóm, nghỉ việc (cần TEST_DATABASE_URL)', () => {
  let db: Db;
  const suffix = Date.now().toString(36);
  let tenantId: string;
  let owner: Actor;
  const run = <T>(fn: Parameters<typeof withTenant<T>>[2]) => withTenant(db, tenantId, fn);

  beforeAll(async () => {
    db = createDb({ connectionString: url, max: 3 });
    await migrate(db);
    await seedDemo(db);
    const r = await withSystem(db, (tx) => signupTenant(tx, { name: `Shop Thử ${suffix}`, ownerEmail: `chu.${suffix}@m1.vn`, ownerName: 'Chủ Thử', externalRef: `ref-${suffix}` }));
    tenantId = r.tenant.id;
    owner = { type: 'user', id: r.owner!.id };
  });
  afterAll(async () => { await db?.destroy(); });

  it('đăng ký cửa hàng tạo đủ dữ liệu mặc định và không tạo trùng theo externalRef', async () => {
    const again = await withSystem(db, (tx) => signupTenant(tx, { name: 'Tên khác', ownerEmail: `khac.${suffix}@m1.vn`, ownerName: 'X', externalRef: `ref-${suffix}` }));
    expect(again).toMatchObject({ created: false, tenant: { id: tenantId } });
    const s = await run((tx) => getTenantSettings(tx));
    expect(s).toMatchObject({ plan: 'trial', status: 'active', timezone: 'Asia/Ho_Chi_Minh' });
    expect(new Date(s.trial_ends_at!).getTime()).toBeGreaterThan(Date.now() + 13 * 86400_000);
    expect(await run((tx) => tx.selectFrom('branches').select('name').execute())).toEqual([{ name: 'Cửa hàng chính' }]);
    expect((await run((tx) => tx.selectFrom('pipeline_stages').select('id').execute())).length).toBe(6);
    expect((await run((tx) => tx.selectFrom('outbox').select('topic').where('topic', '=', 'iam.tenant.created.v1').execute())).length).toBe(1);
    const login = await run((tx) => resolveLogin(tx, { mode: 'dev', sub: owner.id }));
    expect('user' in login ? login.user?.role : undefined).toBe('owner');
  });

  it('một tài khoản là thành viên của nhiều cửa hàng', async () => {
    const email = `nhieu.${suffix}@m1.vn`;
    const demoOwner = await withTenant(db, (await withSystem(db, (tx) => tx.selectFrom('tenants').select('id').where('slug', '=', 'shop-demo').executeTakeFirstOrThrow())).id,
      async (tx) => {
        const o = await tx.selectFrom('users').select(['id', 'tenant_id']).where('email', '=', 'chu@shop-demo.vn').executeTakeFirstOrThrow();
        const u = await inviteUser(tx, o.tenant_id, { email, fullName: 'Kế toán dịch vụ', role: 'accountant' }, { type: 'user', id: o.id });
        return { tenantId: o.tenant_id, user: u };
      });
    const here = await run((tx) => inviteUser(tx, tenantId, { email, fullName: 'Kế toán dịch vụ', role: 'accountant' }, owner));
    const accounts = await withSystem(db, (tx) => tx.selectFrom('users').select('account_id').where('email', '=', email).execute());
    expect(accounts.length).toBe(2);
    expect(accounts[0]!.account_id).toBe(accounts[1]!.account_id);
    const ms = await withSystem(db, (tx) => listMemberships(tx, accounts[0]!.account_id!));
    expect(ms.map((m) => m.tenantId).sort()).toEqual([demoOwner.tenantId, tenantId].sort());
    // Chuyển cửa hàng: tìm thành viên theo tài khoản, không theo id người dùng của cửa hàng kia.
    const r = await run((tx) => resolveLogin(tx, { mode: 'dev', sub: demoOwner.user.id, accountId: accounts[0]!.account_id! }));
    expect('user' in r ? r.user?.id : undefined).toBe(here.id);
  });

  it('quản lý không mời được Chủ hay vai trò nhiều quyền hơn mình', async () => {
    const manager = { role: 'manager', permissions: ['user:manage', 'contact:read'] };
    await expect(run((tx) => inviteUser(tx, tenantId, { email: `o2.${suffix}@m1.vn`, fullName: 'Chủ 2', role: 'owner' }, owner, manager))).rejects.toThrow('Chỉ Chủ cửa hàng');
    await run((tx) => saveRole(tx, tenantId, { key: 'cai_dat', name: 'Cài đặt', permissions: ['settings:manage'], dataScope: 'all' }, owner));
    await expect(run((tx) => inviteUser(tx, tenantId, { email: `cd.${suffix}@m1.vn`, fullName: 'CĐ', role: 'cai_dat' }, owner, manager))).rejects.toThrow('nhiều quyền hơn');
    const ok = await run((tx) => inviteUser(tx, tenantId, { email: `cr.${suffix}@m1.vn`, fullName: 'Chỉ đọc', role: 'accountant' }, owner, { role: 'manager', permissions: ['contact:read', 'order:read', 'payment:read', 'payment:record', 'payment:refund', 'invoice:view', 'invoice:issue', 'ticket:read', 'report:read', 'user:manage'] }));
    expect(ok.status).toBe('invited');
  });

  it('phạm vi nhóm: thấy khách của người cùng nhóm, không thấy người ngoài nhóm', async () => {
    const branch = await run((tx) => saveBranch(tx, tenantId, null, { name: `CN ${suffix}` }, owner));
    const team = await run((tx) => saveTeam(tx, tenantId, null, { branchId: branch.id, name: 'Nhóm A' }, owner));
    const [a, b, c] = await Promise.all(['a', 'b', 'c'].map((k) => run((tx) => inviteUser(tx, tenantId, { email: `${k}.team.${suffix}@m1.vn`, fullName: `Sale ${k}`, role: 'sales', branchId: branch.id, teamId: k === 'c' ? null : team.id }, owner))));
    for (const [u, phone] of [[a!, '0911000001'], [b!, '0911000002'], [c!, '0911000003']] as const) {
      const ct = await run((tx) => createContact(tx, tenantId, { fullName: `Khách của ${u.full_name}`, phone }, owner, { branchId: branch.id }));
      await run((tx) => tx.updateTable('contacts').set({ owner_id: u.id }).where('id', '=', ct.id).execute());
    }
    const page = await run((tx) => listContacts(tx, ListQuery.parse({}), {}, { scope: 'team', userId: a!.id, branchId: branch.id, teamId: team.id }));
    expect(page.items.map((x) => x.full_name).sort()).toEqual(['Khách của Sale a', 'Khách của Sale b']);
    // Nhóm phải thuộc chi nhánh của nhân viên.
    await expect(run((tx) => updateUser(tx, tenantId, c!.id, { branchId: null, teamId: team.id }, owner))).rejects.toThrow('thuộc chi nhánh');
  });

  it('cho nghỉ việc: bàn giao hết bản ghi đang mở rồi khóa vĩnh viễn, mời lại được', async () => {
    const leaving = await run((tx) => inviteUser(tx, tenantId, { email: `nghi.${suffix}@m1.vn`, fullName: 'Người nghỉ', role: 'sales' }, owner));
    const keeper = await run((tx) => inviteUser(tx, tenantId, { email: `nhan.${suffix}@m1.vn`, fullName: 'Người nhận', role: 'sales' }, owner));
    const contact = await run((tx) => createContact(tx, tenantId, { fullName: 'Khách bàn giao', phone: '0911000009' }, owner));
    await run((tx) => tx.updateTable('contacts').set({ owner_id: leaving.id }).where('id', '=', contact.id).execute());
    await run((tx) => tx.insertInto('tasks').values([
      { tenant_id: tenantId, id: newId(), title: 'Gọi lại', contact_id: contact.id, assignee_id: leaving.id, due_at: null },
      { tenant_id: tenantId, id: newId(), title: 'Đã xong', contact_id: contact.id, assignee_id: leaving.id, due_at: null, status: 'done' },
    ]).execute());
    expect(await run((tx) => handoverPreview(tx, leaving.id))).toEqual({ contacts: 1, leads: 0, deals: 0, tasks: 1, conversations: 0 });
    await expect(run((tx) => offboardUser(tx, tenantId, leaving.id, { handoverTo: leaving.id }, owner))).rejects.toThrow('người khác');
    const r = await run((tx) => offboardUser(tx, tenantId, leaving.id, { handoverTo: keeper.id }, owner));
    expect(r.user.status).toBe('left');
    expect(await run((tx) => handoverPreview(tx, leaving.id))).toEqual({ contacts: 0, leads: 0, deals: 0, tasks: 0, conversations: 0 });
    expect(await run((tx) => handoverPreview(tx, keeper.id))).toMatchObject({ contacts: 1, tasks: 1 });
    // Việc đã xong vẫn đứng tên người cũ (lịch sử).
    expect((await run((tx) => tx.selectFrom('tasks').select('assignee_id').where('title', '=', 'Đã xong').executeTakeFirstOrThrow())).assignee_id).toBe(leaving.id);
    expect(await run((tx) => resolveLogin(tx, { mode: 'dev', sub: leaving.id }))).toEqual({ error: 'Tài khoản đã ngừng hoạt động tại cửa hàng này' });
    expect((await run((tx) => listUsers(tx))).some((u) => u.id === leaving.id)).toBe(false);
    await expect(run((tx) => updateUser(tx, tenantId, leaving.id, { status: 'active' }, owner))).rejects.toThrow('nghỉ việc');
    const back = await run((tx) => inviteUser(tx, tenantId, { email: leaving.email, fullName: 'Người nghỉ', role: 'sales' }, owner));
    expect(back).toMatchObject({ id: leaving.id, status: 'invited' });
    // Chủ cửa hàng cuối cùng không nghỉ việc được.
    await expect(run((tx) => offboardUser(tx, tenantId, owner.id, { handoverTo: keeper.id }, { type: 'user', id: keeper.id }))).rejects.toThrow('ít nhất một Chủ');
  });

  it('lời mời hết hạn thì không đăng nhập được, gửi lại thì gia hạn', async () => {
    const u = await run((tx) => inviteUser(tx, tenantId, { email: `hethan.${suffix}@m1.vn`, fullName: 'Hết hạn', role: 'support' }, owner));
    await run((tx) => tx.updateTable('users').set({ invite_expires_at: new Date(Date.now() - 1000) }).where('id', '=', u.id).execute());
    expect((await run((tx) => listUsers(tx, { status: 'expired' }))).map((x) => x.id)).toContain(u.id);
    expect(await run((tx) => resolveLogin(tx, { mode: 'dev', sub: u.id }))).toEqual({ error: 'Lời mời đã hết hạn, liên hệ chủ cửa hàng để được mời lại' });
    const again = await run((tx) => resendInvite(tx, tenantId, u.id, owner));
    expect(new Date(again.invite_expires_at!).getTime()).toBeGreaterThan(Date.now() + 6 * 86400_000);
    expect('user' in (await run((tx) => resolveLogin(tx, { mode: 'dev', sub: u.id })))).toBe(true);
  });

  it('cài đặt cửa hàng: sửa thông tin và giờ làm việc, chặn giờ sai', async () => {
    const s = await run((tx) => updateTenantSettings(tx, tenantId, { address: '1 Lê Lợi', businessHours: { mon: ['08:00', '17:30'] } }, owner));
    expect(s).toMatchObject({ address: '1 Lê Lợi', business_hours: { mon: ['08:00', '17:30'] } });
    const { UpdateTenantInput } = await import('../src');
    expect(UpdateTenantInput.safeParse({ businessHours: { mon: ['18:00', '08:00'] } }).success).toBe(false);
    expect(UpdateTenantInput.safeParse({ timezone: 'Sao/Hoa' }).success).toBe(false);
    // crm_app không tự đổi gói hay trạng thái của cửa hàng.
    await expect(run((tx) => tx.updateTable('tenants').set({ plan: 'pro' }).where('id', '=', tenantId).execute())).rejects.toThrow();
  });

  it('khóa dịch vụ: đúng phạm vi mới dùng được, sai thì báo chung', async () => {
    const k = await withSystem(db, (tx) => createServiceKey(tx, `test ${suffix}`, ['tenant:provision']));
    await expect(withSystem(db, (tx) => verifyServiceKey(tx, k.key, 'tenant:provision'))).resolves.toMatchObject({ name: `test ${suffix}` });
    await expect(withSystem(db, (tx) => verifyServiceKey(tx, k.key, 'khac'))).rejects.toThrow('Khóa dịch vụ không hợp lệ');
    await expect(withSystem(db, (tx) => verifyServiceKey(tx, 'crmsk_sai', 'tenant:provision'))).rejects.toThrow('Khóa dịch vụ không hợp lệ');
  });
});
