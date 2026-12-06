import { DataScopes, isPermission, isSystemRole, permissionsOf, Permissions, SYSTEM_ROLES, type DataScope } from '@crm/auth';
import { createEvent, Topics, type Actor } from '@crm/contracts';
import { newId, type Tx } from '@crm/db';
import { enqueue } from '@crm/kafka';
import { sql } from '@crm/db';
import { json } from './json';
import { z } from 'zod';
import { audit } from './audit';
import { isOnDuty } from './presence';
import { DomainError, invalid, notFound } from './errors';

/** Vai trò đã áp cấu hình của tenant (vai trò hệ thống chưa sửa thì dùng mặc định). */
export interface EffectiveRole { key: string; name: string; description: string | null; permissions: string[]; dataScope: DataScope; isSystem: boolean; customized: boolean }

export async function getRole(tx: Tx, key: string): Promise<EffectiveRole | undefined> {
  const row = await tx.selectFrom('roles').selectAll().where('key', '=', key).executeTakeFirst();
  if (row) {
    const permissions = row.permissions.filter(isPermission);
    // P3: vai trò hệ thống có dòng lưu nhưng trùng hệt mặc định (ví dụ đổi phạm vi rồi đổi lại) thì không coi là đã sửa
    const sameAsDefault = isSystemRole(key) && row.name === SYSTEM_ROLES[key].name && !row.description && row.data_scope === SYSTEM_ROLES[key].dataScope
      && [...permissions].sort().join() === [...permissionsOf(key)].sort().join();
    return { key, name: row.name, description: row.description, permissions, dataScope: row.data_scope as DataScope, isSystem: isSystemRole(key), customized: !sameAsDefault };
  }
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

const userColumns = ['id', 'email', 'full_name', 'phone', 'role', 'branch_id', 'team_id', 'status', 'invited_at', 'invite_expires_at', 'last_login_at', 'left_at', 'created_at'] as const;

/** Thời hạn lời mời (luật L10 của M1). */
export const INVITE_TTL_DAYS = 7;
const inviteExpiry = () => new Date(Date.now() + INVITE_TTL_DAYS * 86400_000);

/** Trạng thái hiển thị: lời mời quá hạn hiện là "expired" (không lưu, tính từ invite_expires_at). */
export function displayStatus(u: { status: string; invite_expires_at: Date | string | null }): string {
  return u.status === 'invited' && u.invite_expires_at && new Date(u.invite_expires_at).getTime() < Date.now() ? 'expired' : u.status;
}

export async function listUsers(tx: Tx, q: { query?: string; role?: string; branchId?: string; teamId?: string; status?: string } = {}) {
  let qb = tx.selectFrom('users').select([...userColumns]).where('role', '!=', 'agent');
  if (q.role) qb = qb.where('role', '=', q.role);
  if (q.branchId) qb = qb.where('branch_id', '=', q.branchId);
  if (q.teamId) qb = qb.where('team_id', '=', q.teamId);
  if (q.status === 'expired') qb = qb.where('status', '=', 'invited').where('invite_expires_at', '<', new Date());
  else if (q.status) qb = qb.where('status', '=', q.status);
  else qb = qb.where('status', '!=', 'left');
  if (q.query) {
    const like = `%${q.query.trim().toLowerCase()}%`;
    qb = qb.where((eb) => eb.or([eb(eb.fn('lower', ['full_name']), 'like', like), eb(eb.fn('lower', ['email']), 'like', like), eb('phone', 'like', like)]));
  }
  const rows = await qb.select(['presence', 'last_seen_at']).orderBy('full_name').limit(500).execute();
  return rows.map(({ presence, last_seen_at, ...u }) => ({ ...u, status: displayStatus(u), onDuty: isOnDuty({ presence, last_seen_at }) }));
}

/**
 * Người đang quản trị nhân viên (luật L03): Chủ cửa hàng làm được mọi việc;
 * người khác chỉ mời/sửa nhân viên có vai trò không phải Chủ và có quyền nằm trong quyền của mình.
 * Không truyền = dịch vụ nội bộ (không giới hạn).
 */
export interface Manager { role: string; permissions: readonly string[] }

async function assertCanManageRole(tx: Tx, by: Manager | undefined, roleKey: string, verb: string) {
  if (!by || by.role === 'owner') return;
  if (roleKey === 'owner') throw new DomainError('forbidden', `Chỉ Chủ cửa hàng mới ${verb} người có vai trò Chủ cửa hàng`);
  const role = await getRole(tx, roleKey);
  if (role && role.permissions.some((p) => !by.permissions.includes(p))) {
    throw new DomainError('forbidden', `Không thể ${verb} người có vai trò nhiều quyền hơn vai trò của bạn`);
  }
}

export const InviteUserInput = z.object({
  email: z.string().trim().toLowerCase().email('Email không hợp lệ'),
  fullName: z.string().trim().min(1).max(120),
  phone: z.string().trim().max(20).nullish(),
  role: z.string().min(1),
  branchId: z.string().uuid().nullish(),
  teamId: z.string().uuid().nullish(),
});

async function assertRoleAndBranch(tx: Tx, role: string | undefined, branchId: string | null | undefined) {
  // agent (AI) và workflow (M18) là vai trò máy, không gán cho người dùng
  if (role !== undefined && (role === 'agent' || role === 'workflow' || !(await getRole(tx, role)))) throw invalid('Vai trò không tồn tại');
  if (branchId && !(await tx.selectFrom('branches').select('id').where('id', '=', branchId).executeTakeFirst())) throw invalid('Chi nhánh không tồn tại');
}

/** Nhóm phải thuộc chi nhánh của người dùng (luật: một người tối đa một nhóm, nhóm nằm trong chi nhánh). */
async function assertTeam(tx: Tx, teamId: string | null | undefined, branchId: string | null | undefined) {
  if (!teamId) return;
  const team = await tx.selectFrom('teams').select(['id', 'branch_id']).where('id', '=', teamId).executeTakeFirst();
  if (!team) throw invalid('Nhóm không tồn tại');
  if (team.branch_id !== branchId) throw invalid('Nhóm phải thuộc chi nhánh của nhân viên');
}

/** Gắn tài khoản toàn cục (theo email) cho một người dùng của cửa hàng. */
async function ensureAccount(tx: Tx, email: string, fullName: string): Promise<string> {
  const r = await sql<{ id: string }>`select crm_ensure_account(${email}, ${fullName}) as id`.execute(tx);
  return r.rows[0]!.id;
}

/**
 * Mời nhân viên: tạo thành viên trạng thái "invited" (hết hạn sau 7 ngày), kích hoạt khi họ đăng nhập lần đầu.
 * Người đã nghỉ việc được mời lại trên chính bản ghi cũ (lịch sử giữ nguyên). Phát sự kiện để gửi email mời.
 */
export async function inviteUser(tx: Tx, tenantId: string, raw: z.infer<typeof InviteUserInput>, actor: Actor, by?: Manager) {
  const input = { ...raw, email: raw.email.trim().toLowerCase() };
  await assertRoleAndBranch(tx, input.role, input.branchId);
  await assertTeam(tx, input.teamId, input.branchId);
  await assertCanManageRole(tx, by, input.role, 'mời');
  const exists = await tx.selectFrom('users').select(['id', 'status']).where('email', '=', input.email).executeTakeFirst();
  if (exists && exists.status !== 'left') throw new DomainError('conflict', 'Email này đã có tài khoản');
  const accountId = await ensureAccount(tx, input.email, input.fullName);
  const values = {
    full_name: input.fullName, phone: input.phone ?? null, role: input.role, branch_id: input.branchId ?? null, team_id: input.teamId ?? null,
    status: 'invited', active: true, invited_at: new Date(), invite_expires_at: inviteExpiry(), invited_by: actor.type === 'user' ? actor.id : null,
    account_id: accountId, left_at: null, handover_to: null,
  };
  const user = exists
    ? await tx.updateTable('users').set(values).where('id', '=', exists.id).returning([...userColumns]).executeTakeFirstOrThrow()
    : await tx.insertInto('users').values({ tenant_id: tenantId, id: newId(), email: input.email, external_id: null, ...values })
      .returning([...userColumns]).executeTakeFirstOrThrow();
  await audit(tx, tenantId, actor, exists ? 'user.reinvite' : 'user.invite', 'users', user.id, null, user);
  await enqueue(tx, Topics.UserInvited, createEvent({ type: Topics.UserInvited, tenantId, actor, data: { userId: user.id, email: user.email, fullName: user.full_name } }));
  return user;
}

/** Gửi lại lời mời (kể cả đã hết hạn): gia hạn thêm 7 ngày và phát lại sự kiện gửi email. */
export async function resendInvite(tx: Tx, tenantId: string, userId: string, actor: Actor, by?: Manager) {
  const before = await tx.selectFrom('users').select([...userColumns]).where('id', '=', userId).where('role', '!=', 'agent').executeTakeFirst();
  if (!before) throw notFound('người dùng');
  if (before.status !== 'invited') throw invalid('Người này không ở trạng thái chờ nhận lời mời');
  await assertCanManageRole(tx, by, before.role, 'mời');
  const user = await tx.updateTable('users').set({ invited_at: new Date(), invite_expires_at: inviteExpiry() })
    .where('id', '=', userId).returning([...userColumns]).executeTakeFirstOrThrow();
  await audit(tx, tenantId, actor, 'user.reinvite', 'users', userId, before, user);
  await enqueue(tx, Topics.UserInvited, createEvent({ type: Topics.UserInvited, tenantId, actor, data: { userId: user.id, email: user.email, fullName: user.full_name } }));
  return user;
}

export const UpdateUserInput = z.object({
  fullName: z.string().trim().min(1).max(120).optional(),
  phone: z.string().trim().max(20).nullish(),
  role: z.string().min(1).optional(),
  branchId: z.string().uuid().nullish(),
  teamId: z.string().uuid().nullish(),
  status: z.enum(['active', 'locked']).optional(),
});

/** Còn Chủ cửa hàng nào đang hoạt động (đang dùng hoặc đã mời) ngoài người này không (luật L01). */
async function otherOwnerExists(tx: Tx, userId: string): Promise<boolean> {
  return !!(await tx.selectFrom('users').select('id').where('role', '=', 'owner').where('status', 'in', ['active', 'invited']).where('id', '!=', userId).executeTakeFirst());
}

/** Sửa người dùng. Không tự khóa/hạ quyền chính mình và luôn còn ít nhất một chủ cửa hàng đang hoạt động. */
export async function updateUser(tx: Tx, tenantId: string, userId: string, input: z.infer<typeof UpdateUserInput>, actor: Actor, by?: Manager) {
  const before = await tx.selectFrom('users').select([...userColumns]).where('id', '=', userId).where('role', '!=', 'agent').executeTakeFirst();
  if (!before) throw notFound('người dùng');
  if (before.status === 'left') throw invalid('Nhân viên đã nghỉ việc, hãy mời lại nếu cần');
  await assertRoleAndBranch(tx, input.role, input.branchId);
  await assertCanManageRole(tx, by, before.role, 'sửa');
  if (input.role) await assertCanManageRole(tx, by, input.role, 'gán vai trò cho');
  const branchId = input.branchId !== undefined ? input.branchId : before.branch_id;
  // Đổi chi nhánh mà không chọn nhóm mới thì rời nhóm cũ.
  const teamId = input.teamId !== undefined ? input.teamId : (input.branchId !== undefined && input.branchId !== before.branch_id ? null : before.team_id);
  await assertTeam(tx, teamId, branchId);
  const self = actor.type === 'user' && actor.id === userId;
  if (self && input.status === 'locked') throw invalid('Không thể tự khóa tài khoản của mình');
  if (self && input.role && input.role !== before.role) throw invalid('Không thể tự đổi vai trò của mình');
  const losesOwner = before.role === 'owner' && before.status !== 'locked' && ((input.role && input.role !== 'owner') || input.status === 'locked');
  if (losesOwner && !(await otherOwnerExists(tx, userId))) throw invalid('Phải còn ít nhất một Chủ cửa hàng đang hoạt động');
  const set: Record<string, unknown> = {};
  if (input.fullName !== undefined) set.full_name = input.fullName;
  if (input.phone !== undefined) set.phone = input.phone ?? null;
  if (input.role !== undefined) set.role = input.role;
  if (input.branchId !== undefined) set.branch_id = input.branchId ?? null;
  if (teamId !== before.team_id) set.team_id = teamId ?? null;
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

// ---------- Nghỉ việc và bàn giao ----------

const OPEN_LEAD_STATUSES = ['new', 'working', 'qualified'];

/** Số bản ghi đang do một nhân viên phụ trách (xem trước khi bàn giao). */
export async function handoverPreview(tx: Tx, userId: string) {
  const closedStages = tx.selectFrom('pipeline_stages').select('id').where((eb) => eb.or([eb('is_won', '=', true), eb('is_lost', '=', true)]));
  const num = (r: { n: string | number | bigint } | undefined) => Number(r?.n ?? 0);
  return {
    contacts: num(await tx.selectFrom('contacts').select((eb) => eb.fn.countAll<string>().as('n')).where('owner_id', '=', userId).where('deleted_at', 'is', null).executeTakeFirst()),
    leads: num(await tx.selectFrom('leads').select((eb) => eb.fn.countAll<string>().as('n')).where('owner_id', '=', userId).where('status', 'in', OPEN_LEAD_STATUSES).executeTakeFirst()),
    deals: num(await tx.selectFrom('deals').select((eb) => eb.fn.countAll<string>().as('n')).where('owner_id', '=', userId).where('stage_id', 'not in', closedStages).executeTakeFirst()),
    tasks: num(await tx.selectFrom('tasks').select((eb) => eb.fn.countAll<string>().as('n')).where('assignee_id', '=', userId).where('status', 'in', ['open', 'in_progress']).executeTakeFirst()),
    conversations: num(await tx.selectFrom('conversations').select((eb) => eb.fn.countAll<string>().as('n')).where('assignee_id', '=', userId).where('status', '!=', 'closed').executeTakeFirst()),
  };
}

export const OffboardInput = z.object({ handoverTo: z.string().uuid('Chọn người nhận bàn giao') });

/**
 * Cho nhân viên nghỉ việc (quy trình 2.5 của M1): chuyển khách, lead, deal đang mở, việc chưa xong,
 * hội thoại đang gán sang người nhận trong cùng giao dịch, rồi khóa vĩnh viễn. Lịch sử cũ giữ tên người cũ.
 */
export async function offboardUser(tx: Tx, tenantId: string, userId: string, input: z.infer<typeof OffboardInput>, actor: Actor, by?: Manager) {
  const before = await tx.selectFrom('users').select([...userColumns]).where('id', '=', userId).where('role', '!=', 'agent').executeTakeFirst();
  if (!before) throw notFound('người dùng');
  if (before.status === 'left') throw invalid('Nhân viên này đã nghỉ việc');
  if (actor.type === 'user' && actor.id === userId) throw invalid('Không thể tự cho mình nghỉ việc');
  if (input.handoverTo === userId) throw invalid('Người nhận bàn giao phải là người khác');
  await assertCanManageRole(tx, by, before.role, 'cho nghỉ việc');
  if (before.role === 'owner' && !(await otherOwnerExists(tx, userId))) throw invalid('Phải còn ít nhất một Chủ cửa hàng đang hoạt động');
  const target = await tx.selectFrom('users').select(['id', 'status', 'role']).where('id', '=', input.handoverTo).executeTakeFirst();
  if (!target || target.role === 'agent' || !['active', 'invited'].includes(target.status)) throw invalid('Người nhận bàn giao phải là nhân viên đang làm việc');

  const counts = await handoverPreview(tx, userId);
  const to = input.handoverTo;
  await tx.updateTable('contacts').set({ owner_id: to }).where('owner_id', '=', userId).where('deleted_at', 'is', null).execute();
  await tx.updateTable('leads').set({ owner_id: to }).where('owner_id', '=', userId).where('status', 'in', OPEN_LEAD_STATUSES).execute();
  await tx.updateTable('deals').set({ owner_id: to }).where('owner_id', '=', userId)
    .where('stage_id', 'not in', tx.selectFrom('pipeline_stages').select('id').where((eb) => eb.or([eb('is_won', '=', true), eb('is_lost', '=', true)]))).execute();
  await tx.updateTable('tasks').set({ assignee_id: to }).where('assignee_id', '=', userId).where('status', 'in', ['open', 'in_progress']).execute();
  await tx.updateTable('conversations').set({ assignee_id: to }).where('assignee_id', '=', userId).where('status', '!=', 'closed').execute();
  await tx.updateTable('teams').set({ leader_id: null }).where('leader_id', '=', userId).execute();
  const after = await tx.updateTable('users').set({ status: 'left', active: false, left_at: new Date(), handover_to: to, team_id: null })
    .where('id', '=', userId).returning([...userColumns]).executeTakeFirstOrThrow();
  const handover = await tx.insertInto('handovers').values({
    tenant_id: tenantId, id: newId(), from_user: userId, to_user: to, counts: json(counts), created_by: `${actor.type}:${actor.id}`,
  }).returningAll().executeTakeFirstOrThrow();
  await audit(tx, tenantId, actor, 'user.offboard', 'users', userId, before, { ...after, handover: counts, handover_to: to });
  await enqueue(tx, Topics.UserLeft, createEvent({ type: Topics.UserLeft, tenantId, actor, data: { userId, handoverTo: to, counts } }));
  return { user: after, handover };
}

/**
 * Tìm người dùng cho một token đã xác minh, trong cửa hàng hiện tại.
 * - Token dev: `sub` là id người dùng.
 * - Token OIDC: `sub` là id bên nhà cung cấp đăng nhập (external_id); lần đầu khớp theo email đã xác minh rồi liên kết.
 * - Hoặc `accountId` (tài khoản toàn cục đã xác định trước, dùng khi chuyển cửa hàng).
 * Tài khoản "invited" được kích hoạt ở lần đăng nhập đầu; lời mời quá hạn bị từ chối.
 */
export async function resolveLogin(tx: Tx, p: { mode: 'dev' | 'oidc'; sub: string; email?: string; emailVerified?: boolean; accountId?: string }) {
  let user = p.accountId
    ? await tx.selectFrom('users').selectAll().where('account_id', '=', p.accountId).executeTakeFirst()
    : p.mode === 'dev'
      ? await tx.selectFrom('users').selectAll().where('id', '=', p.sub).executeTakeFirst()
      : await tx.selectFrom('users').selectAll().where('external_id', '=', p.sub).executeTakeFirst();
  if (!user && p.mode === 'oidc' && p.email && p.emailVerified) {
    const byEmail = await tx.selectFrom('users').selectAll().where('email', '=', p.email.toLowerCase()).where('external_id', 'is', null).executeTakeFirst();
    if (byEmail) user = await tx.updateTable('users').set({ external_id: p.sub }).where('id', '=', byEmail.id).returningAll().executeTakeFirstOrThrow();
  }
  const tenant = await tx.selectFrom('tenants').select('status').executeTakeFirst();
  if (!tenant) return { error: 'Không tìm thấy cửa hàng' as const };
  if (tenant.status !== 'active') return { error: 'Cửa hàng đang tạm ngừng hoạt động' as const };
  if (!user || user.role === 'agent') return { error: 'Tài khoản chưa được cấp trong CRM, liên hệ chủ cửa hàng để được mời' as const };
  if (user.status === 'left') return { error: 'Tài khoản đã ngừng hoạt động tại cửa hàng này' as const };
  if (user.status === 'locked' || !user.active) return { error: 'Tài khoản đã bị khóa' as const };
  if (displayStatus(user) === 'expired') return { error: 'Lời mời đã hết hạn, liên hệ chủ cửa hàng để được mời lại' as const };
  if (!user.account_id) {
    user = { ...user, account_id: await ensureAccount(tx, user.email, user.full_name) };
    await tx.updateTable('users').set({ account_id: user.account_id }).where('id', '=', user.id).execute();
  }
  const stale = !user.last_login_at || Date.now() - new Date(user.last_login_at).getTime() > 3600_000;
  if (user.status === 'invited' || stale) {
    await tx.updateTable('users').set({ status: 'active', last_login_at: new Date() }).where('id', '=', user.id).execute();
  }
  const role = await getRole(tx, user.role);
  return { user: { id: user.id, email: user.email, role: user.role, branchId: user.branch_id, teamId: user.team_id, accountId: user.account_id }, role };
}

// ---------- Nhóm ----------

export async function listTeams(tx: Tx, branchId?: string) {
  let qb = tx.selectFrom('teams').select(['id', 'branch_id', 'name', 'leader_id', 'created_at']);
  if (branchId) qb = qb.where('branch_id', '=', branchId);
  const rows = await qb.orderBy('name').execute();
  const counts = await tx.selectFrom('users').select(['team_id', (eb) => eb.fn.countAll<string>().as('n')])
    .where('team_id', 'is not', null).where('status', '!=', 'left').groupBy('team_id').execute();
  return rows.map((t) => ({ ...t, userCount: Number(counts.find((c) => c.team_id === t.id)?.n ?? 0) }));
}

export const SaveTeamInput = z.object({
  branchId: z.string().uuid('Chọn chi nhánh'),
  name: z.string().trim().min(1).max(80),
  leaderId: z.string().uuid().nullish(),
});

/** Tạo/sửa nhóm trong một chi nhánh. Trưởng nhóm phải là nhân viên của chi nhánh đó và được xếp vào nhóm. */
export async function saveTeam(tx: Tx, tenantId: string, id: string | null, input: z.infer<typeof SaveTeamInput>, actor: Actor) {
  await assertRoleAndBranch(tx, undefined, input.branchId);
  if (!(await tx.selectFrom('branches').select('id').where('id', '=', input.branchId).executeTakeFirst())) throw invalid('Chi nhánh không tồn tại');
  const dup = await tx.selectFrom('teams').select('id').where('branch_id', '=', input.branchId)
    .where((eb) => eb(eb.fn('lower', ['name']), '=', input.name.toLowerCase())).executeTakeFirst();
  if (dup && dup.id !== id) throw new DomainError('conflict', 'Chi nhánh đã có nhóm cùng tên');
  if (input.leaderId) {
    const leader = await tx.selectFrom('users').select(['branch_id', 'status']).where('id', '=', input.leaderId).executeTakeFirst();
    if (!leader || leader.status === 'left') throw invalid('Trưởng nhóm không tồn tại');
    if (leader.branch_id !== input.branchId) throw invalid('Trưởng nhóm phải thuộc chi nhánh của nhóm');
  }
  const before = id ? await tx.selectFrom('teams').selectAll().where('id', '=', id).executeTakeFirst() : undefined;
  if (id && !before) throw notFound('nhóm');
  if (before && before.branch_id !== input.branchId) {
    const members = await tx.selectFrom('users').select('id').where('team_id', '=', id).where('status', '!=', 'left').executeTakeFirst();
    if (members) throw new DomainError('conflict', 'Nhóm còn thành viên, không chuyển sang chi nhánh khác được');
  }
  const values = { branch_id: input.branchId, name: input.name, leader_id: input.leaderId ?? null };
  const row = id
    ? await tx.updateTable('teams').set(values).where('id', '=', id).returningAll().executeTakeFirstOrThrow()
    : await tx.insertInto('teams').values({ tenant_id: tenantId, id: newId(), ...values }).returningAll().executeTakeFirstOrThrow();
  if (input.leaderId) await tx.updateTable('users').set({ team_id: row.id }).where('id', '=', input.leaderId).execute();
  await audit(tx, tenantId, actor, before ? 'team.update' : 'team.create', 'teams', row.id, before ?? null, row);
  return row;
}

export async function deleteTeam(tx: Tx, tenantId: string, id: string, actor: Actor) {
  const before = await tx.selectFrom('teams').selectAll().where('id', '=', id).executeTakeFirst();
  if (!before) throw notFound('nhóm');
  await tx.updateTable('users').set({ team_id: null }).where('team_id', '=', id).execute();
  await tx.deleteFrom('teams').where('id', '=', id).execute();
  await audit(tx, tenantId, actor, 'team.delete', 'teams', id, before, null);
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
