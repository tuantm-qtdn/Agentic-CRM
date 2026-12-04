import { DataScopes, isPermission, isSystemRole, permissionsOf, Permissions, SYSTEM_ROLES, type DataScope } from '@crm/auth';
import { createEvent, Topics, type Actor } from '@crm/contracts';
import { newId, type Tx } from '@crm/db';
import { enqueue } from '@crm/kafka';
import { sql } from '@crm/db';
import { z } from 'zod';
import { audit } from './agents';
import { DomainError, invalid, notFound } from './errors';

/** Vai trò đã áp cấu hình của tenant (vai trò hệ thống chưa sửa thì dùng mặc định). */
export interface EffectiveRole { key: string; name: string; description: string | null; permissions: string[]; dataScope: DataScope; isSystem: boolean; customized: boolean }

export async function getRole(tx: Tx, key: string): Promise<EffectiveRole | undefined> {
  const row = await tx.selectFrom('roles').selectAll().where('key', '=', key).executeTakeFirst();
  if (row) return { key, name: row.name, description: row.description, permissions: row.permissions.filter(isPermission), dataScope: row.data_scope as DataScope, isSystem: isSystemRole(key), customized: true };
  if (isSystemRole(key)) return { key, name: SYSTEM_ROLES[key].name, description: null, permissions: [...permissionsOf(key)], dataScope: SYSTEM_ROLES[key].dataScope, isSystem: true, customized: false };
  return undefined;
}

/** Mọi vai trò của tenant (hệ thống + tùy chỉnh), kèm số người dùng. Không liệt kê vai trò `agent` (dành cho AI). */
export async function listRoles(tx: Tx) {
  const rows = await tx.selectFrom('roles').select('key').execute();
  const keys = [...new Set([...Object.keys(SYSTEM_ROLES).filter((k) => k !== 'agent'), ...rows.map((r) => r.key)])];
  const counts = await tx.selectFrom('users').select(['role', (eb) => eb.fn.countAll<string>().as('n')]).groupBy('role').execute();
  const roles = await Promise.all(keys.map((k) => getRole(tx, k)));
  return roles.filter((r): r is EffectiveRole => !!r && r.key !== 'agent')
    .map((r) => ({ ...r, userCount: Number(counts.find((c) => c.role === r.key)?.n ?? 0) }));
}

export const SaveRoleInput = z.object({
  key: z.string().regex(/^[a-z][a-z0-9_]{1,39}$/, 'Mã vai trò chỉ gồm chữ thường, số, gạch dưới'),
  name: z.string().trim().min(1).max(80),
  description: z.string().max(300).nullish(),
  permissions: z.array(z.string()).max(Permissions.length),
  dataScope: z.enum(DataScopes as [DataScope, ...DataScope[]]),
});

/** Tạo/sửa vai trò. Vai trò owner luôn giữ quyền quản trị người dùng để tenant không tự khóa mình. */
export async function saveRole(tx: Tx, tenantId: string, input: z.infer<typeof SaveRoleInput>, actor: Actor) {
  if (input.key === 'agent') throw invalid('Vai trò AI Agent không chỉnh ở đây');
  const bad = input.permissions.filter((p) => !isPermission(p));
  if (bad.length) throw invalid(`Quyền không tồn tại: ${bad.join(', ')}`);
  const permissions = [...new Set(input.permissions)];
  if (input.key === 'owner' && !permissions.includes('user:manage')) throw invalid('Vai trò Chủ cửa hàng phải giữ quyền quản trị người dùng');
  const before = await getRole(tx, input.key);
  await tx.insertInto('roles').values({
    tenant_id: tenantId, key: input.key, name: input.name, description: input.description ?? null,
    permissions, data_scope: input.dataScope, is_system: isSystemRole(input.key),
  }).onConflict((oc) => oc.columns(['tenant_id', 'key']).doUpdateSet({
    name: input.name, description: input.description ?? null, permissions, data_scope: input.dataScope, updated_at: sql`now()`,
  })).execute();
  const after = await getRole(tx, input.key);
  await audit(tx, tenantId, actor, before ? 'role.update' : 'role.create', 'roles', null, before ?? null, after);
  return after!;
}

/** Xóa vai trò tùy chỉnh, hoặc đưa vai trò hệ thống về mặc định. */
export async function deleteRole(tx: Tx, tenantId: string, key: string, actor: Actor) {
  const before = await getRole(tx, key);
  if (!before) throw notFound('vai trò');
  if (!before.isSystem) {
    const used = await tx.selectFrom('users').select('id').where('role', '=', key).executeTakeFirst();
    if (used) throw new DomainError('conflict', 'Vai trò đang được gán cho người dùng, hãy đổi vai trò của họ trước');
  }
  await tx.deleteFrom('roles').where('key', '=', key).execute();
  await audit(tx, tenantId, actor, before.isSystem ? 'role.reset' : 'role.delete', 'roles', null, before, null);
}

// ---------- Người dùng ----------

const userColumns = ['id', 'email', 'full_name', 'phone', 'role', 'branch_id', 'status', 'invited_at', 'last_login_at', 'created_at'] as const;

export async function listUsers(tx: Tx, q: { query?: string; role?: string; branchId?: string; status?: string } = {}) {
  let qb = tx.selectFrom('users').select([...userColumns]).where('role', '!=', 'agent');
  if (q.role) qb = qb.where('role', '=', q.role);
  if (q.branchId) qb = qb.where('branch_id', '=', q.branchId);
  if (q.status) qb = qb.where('status', '=', q.status);
  if (q.query) {
    const like = `%${q.query.trim().toLowerCase()}%`;
    qb = qb.where((eb) => eb.or([eb(eb.fn('lower', ['full_name']), 'like', like), eb(eb.fn('lower', ['email']), 'like', like), eb('phone', 'like', like)]));
  }
  return qb.orderBy('full_name').limit(500).execute();
}

export const InviteUserInput = z.object({
  email: z.string().trim().toLowerCase().email('Email không hợp lệ'),
  fullName: z.string().trim().min(1).max(120),
  phone: z.string().trim().max(20).nullish(),
  role: z.string().min(1),
  branchId: z.string().uuid().nullish(),
});

async function assertRoleAndBranch(tx: Tx, role: string | undefined, branchId: string | null | undefined) {
  if (role !== undefined && (role === 'agent' || !(await getRole(tx, role)))) throw invalid('Vai trò không tồn tại');
  if (branchId && !(await tx.selectFrom('branches').select('id').where('id', '=', branchId).executeTakeFirst())) throw invalid('Chi nhánh không tồn tại');
}

/** Mời nhân viên: tạo tài khoản trạng thái "invited", kích hoạt khi họ đăng nhập lần đầu. Phát sự kiện để gửi email mời. */
export async function inviteUser(tx: Tx, tenantId: string, raw: z.infer<typeof InviteUserInput>, actor: Actor) {
  const input = { ...raw, email: raw.email.trim().toLowerCase() };
  await assertRoleAndBranch(tx, input.role, input.branchId);
  const exists = await tx.selectFrom('users').select('id').where('email', '=', input.email).executeTakeFirst();
  if (exists) throw new DomainError('conflict', 'Email này đã có tài khoản');
  const user = await tx.insertInto('users').values({
    tenant_id: tenantId, id: newId(), email: input.email, full_name: input.fullName, phone: input.phone ?? null,
    role: input.role, branch_id: input.branchId ?? null, external_id: null, status: 'invited', invited_at: new Date(),
  }).returning([...userColumns]).executeTakeFirstOrThrow();
  await audit(tx, tenantId, actor, 'user.invite', 'users', user.id, null, user);
  await enqueue(tx, Topics.UserInvited, createEvent({ type: Topics.UserInvited, tenantId, actor, data: { userId: user.id, email: user.email, fullName: user.full_name } }));
  return user;
}

export const UpdateUserInput = z.object({
  fullName: z.string().trim().min(1).max(120).optional(),
  phone: z.string().trim().max(20).nullish(),
  role: z.string().min(1).optional(),
  branchId: z.string().uuid().nullish(),
  status: z.enum(['active', 'locked']).optional(),
});

/** Sửa người dùng. Không tự khóa/hạ quyền chính mình và luôn còn ít nhất một chủ cửa hàng đang hoạt động. */
export async function updateUser(tx: Tx, tenantId: string, userId: string, input: z.infer<typeof UpdateUserInput>, actor: Actor) {
  const before = await tx.selectFrom('users').select([...userColumns]).where('id', '=', userId).where('role', '!=', 'agent').executeTakeFirst();
  if (!before) throw notFound('người dùng');
  await assertRoleAndBranch(tx, input.role, input.branchId);
  const self = actor.type === 'user' && actor.id === userId;
  if (self && input.status === 'locked') throw invalid('Không thể tự khóa tài khoản của mình');
  if (self && input.role && input.role !== before.role) throw invalid('Không thể tự đổi vai trò của mình');
  const losesOwner = before.role === 'owner' && before.status !== 'locked' && ((input.role && input.role !== 'owner') || input.status === 'locked');
  if (losesOwner) {
    const others = await tx.selectFrom('users').select('id').where('role', '=', 'owner').where('status', '!=', 'locked').where('id', '!=', userId).executeTakeFirst();
    if (!others) throw invalid('Phải còn ít nhất một Chủ cửa hàng đang hoạt động');
  }
  const set: Record<string, unknown> = {};
  if (input.fullName !== undefined) set.full_name = input.fullName;
  if (input.phone !== undefined) set.phone = input.phone ?? null;
  if (input.role !== undefined) set.role = input.role;
  if (input.branchId !== undefined) set.branch_id = input.branchId ?? null;
  if (input.status !== undefined) {
    // Mở khóa người chưa từng đăng nhập thì trả về trạng thái "đã mời".
    set.status = input.status === 'active' && !before.last_login_at && before.invited_at ? 'invited' : input.status;
    set.active = input.status === 'active';
  }
  if (!Object.keys(set).length) return before;
  const after = await tx.updateTable('users').set(set).where('id', '=', userId).returning([...userColumns]).executeTakeFirstOrThrow();
  await audit(tx, tenantId, actor, 'user.update', 'users', userId, before, after);
  return after;
}

/**
 * Tìm người dùng cho một token đã xác minh.
 * - Token dev: `sub` là id người dùng.
 * - Token OIDC (Keycloak): `sub` là id bên Keycloak (external_id); lần đầu khớp theo email đã xác minh rồi liên kết.
 * Tài khoản "invited" được kích hoạt ở lần đăng nhập đầu.
 */
export async function resolveLogin(tx: Tx, p: { mode: 'dev' | 'oidc'; sub: string; email?: string; emailVerified?: boolean }) {
  let user = p.mode === 'dev'
    ? await tx.selectFrom('users').selectAll().where('id', '=', p.sub).executeTakeFirst()
    : await tx.selectFrom('users').selectAll().where('external_id', '=', p.sub).executeTakeFirst();
  if (!user && p.mode === 'oidc' && p.email && p.emailVerified) {
    const byEmail = await tx.selectFrom('users').selectAll().where('email', '=', p.email.toLowerCase()).where('external_id', 'is', null).executeTakeFirst();
    if (byEmail) user = await tx.updateTable('users').set({ external_id: p.sub }).where('id', '=', byEmail.id).returningAll().executeTakeFirstOrThrow();
  }
  if (!user) return { error: 'Tài khoản chưa được cấp trong CRM, liên hệ chủ cửa hàng để được mời' as const };
  if (user.status === 'locked' || !user.active) return { error: 'Tài khoản đã bị khóa' as const };
  const stale = !user.last_login_at || Date.now() - new Date(user.last_login_at).getTime() > 3600_000;
  if (user.status === 'invited' || stale) {
    await tx.updateTable('users').set({ status: 'active', last_login_at: new Date() }).where('id', '=', user.id).execute();
  }
  const role = await getRole(tx, user.role);
  return { user: { id: user.id, email: user.email, role: user.role, branchId: user.branch_id }, role };
}

// ---------- Chi nhánh ----------

export async function listBranches(tx: Tx) {
  const rows = await tx.selectFrom('branches').select(['id', 'name', 'created_at']).orderBy('name').execute();
  const users = await tx.selectFrom('users').select(['branch_id', (eb) => eb.fn.countAll<string>().as('n')]).where('branch_id', 'is not', null).groupBy('branch_id').execute();
  return rows.map((b) => ({ ...b, userCount: Number(users.find((u) => u.branch_id === b.id)?.n ?? 0) }));
}

export const SaveBranchInput = z.object({ name: z.string().trim().min(1).max(120) });

export async function saveBranch(tx: Tx, tenantId: string, id: string | null, input: z.infer<typeof SaveBranchInput>, actor: Actor) {
  const dup = await tx.selectFrom('branches').select('id').where('name', '=', input.name).executeTakeFirst();
  if (dup && dup.id !== id) throw new DomainError('conflict', 'Đã có chi nhánh cùng tên');
  if (!id) {
    const row = await tx.insertInto('branches').values({ tenant_id: tenantId, id: newId(), name: input.name }).returningAll().executeTakeFirstOrThrow();
    await audit(tx, tenantId, actor, 'branch.create', 'branches', row.id, null, row);
    return row;
  }
  const before = await tx.selectFrom('branches').selectAll().where('id', '=', id).executeTakeFirst();
  if (!before) throw notFound('chi nhánh');
  const row = await tx.updateTable('branches').set({ name: input.name }).where('id', '=', id).returningAll().executeTakeFirstOrThrow();
  await audit(tx, tenantId, actor, 'branch.update', 'branches', id, before, row);
  return row;
}

export async function deleteBranch(tx: Tx, tenantId: string, id: string, actor: Actor) {
  const before = await tx.selectFrom('branches').selectAll().where('id', '=', id).executeTakeFirst();
  if (!before) throw notFound('chi nhánh');
  const used = await tx.selectFrom('users').select('id').where('branch_id', '=', id).executeTakeFirst()
    ?? await tx.selectFrom('contacts').select('id').where('branch_id', '=', id).executeTakeFirst();
  if (used) throw new DomainError('conflict', 'Chi nhánh còn nhân viên hoặc khách hàng, hãy chuyển họ sang chi nhánh khác trước');
  await tx.deleteFrom('branches').where('id', '=', id).execute();
  await audit(tx, tenantId, actor, 'branch.delete', 'branches', id, before, null);
}
