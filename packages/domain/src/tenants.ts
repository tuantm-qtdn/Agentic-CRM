import { createHash, randomBytes } from 'node:crypto';
import { createEvent, Topics, type Actor } from '@crm/contracts';
import { newId, sql, type Tx } from '@crm/db';
import { enqueue } from '@crm/kafka';
import { z } from 'zod';
import { audit } from './audit';
import { DomainError, invalid, notFound } from './errors';
import { json } from './json';
import { removeVietnameseTones } from './phone';
import { applyIndustryPack, toIndustryKey } from './industry';
import { InboxSettings } from './inbox';

/** Số ngày dùng thử của cửa hàng mới. */
export const TRIAL_DAYS = 14;

// ---------- Đăng ký cửa hàng ----------

export const SignupTenantInput = z.object({
  name: z.string().trim().min(2, 'Tên cửa hàng từ 2 ký tự').max(80),
  ownerEmail: z.string().trim().toLowerCase().email('Email không hợp lệ'),
  ownerName: z.string().trim().min(1).max(120),
  phone: z.string().trim().max(20).nullish(),
  /** Mã ngành (spa, real_estate, retail, furniture, clinic). Chữ khác hoặc bỏ trống dùng gói bán lẻ. Chọn một lần, không đổi được sau (Q3). */
  industry: z.string().trim().max(80).nullish(),
  /** Mã tham chiếu của hệ thống gọi API: gọi lại cùng mã trả về cửa hàng đã tạo (idempotent). */
  externalRef: z.string().trim().min(1).max(120).nullish(),
  plan: z.string().trim().max(40).optional(),
});
export type SignupTenantInput = z.infer<typeof SignupTenantInput>;

const slugify = (name: string) => removeVietnameseTones(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'cua-hang';

/**
 * Tạo cửa hàng mới (chạy với withSystem): tenant, chi nhánh "Cửa hàng chính", Chủ cửa hàng, pipeline mặc định,
 * cấu hình agent mặc định; gói dùng thử 14 ngày. Phát `tenant.created` để gửi email chào mừng và các module tự khởi tạo.
 * Cùng `externalRef` thì trả về cửa hàng đã có, không tạo trùng.
 */
export async function signupTenant(tx: Tx, input: SignupTenantInput, actor: Actor = { type: 'system', id: 'signup' }, opts: { slug?: string } = {}) {
  if (input.externalRef) {
    const existing = await tx.selectFrom('tenants').select(['id', 'slug', 'name']).where('external_ref', '=', input.externalRef).executeTakeFirst();
    if (existing) {
      const owner = await tx.selectFrom('users').select(['id', 'email']).where('tenant_id', '=', existing.id).where('role', '=', 'owner').orderBy('created_at').executeTakeFirst();
      return { tenant: existing, owner: owner ?? null, created: false };
    }
  }
  const tenantId = newId();
  // Mã cố định chỉ dùng cho cửa hàng demo nạp sẵn (seedDemoStores); đăng ký thường sinh mã ngẫu nhiên
  const slug = opts.slug ?? `${slugify(input.name)}-${randomBytes(3).toString('hex')}`;
  const tenant = await tx.insertInto('tenants').values({
    id: tenantId, slug, name: input.name, plan: input.plan ?? 'trial', external_ref: input.externalRef ?? null,
    industry: toIndustryKey(input.industry), phone: input.phone ?? null, trial_ends_at: new Date(Date.now() + TRIAL_DAYS * 86400_000),
  }).returning(['id', 'slug', 'name']).executeTakeFirstOrThrow();
  const branchId = newId();
  await tx.insertInto('branches').values({ tenant_id: tenantId, id: branchId, name: 'Cửa hàng chính' }).execute();
  const accountId = (await sql<{ id: string }>`select crm_ensure_account(${input.ownerEmail}, ${input.ownerName}) as id`.execute(tx)).rows[0]!.id;
  const owner = await tx.insertInto('users').values({
    tenant_id: tenantId, id: newId(), email: input.ownerEmail, full_name: input.ownerName, role: 'owner', branch_id: branchId,
    external_id: null, account_id: accountId, status: 'invited', invited_at: new Date(), phone: input.phone ?? null,
  }).returning(['id', 'email']).executeTakeFirstOrThrow();
  await seedTenantDefaults(tx, tenantId);
  await applyIndustryPack(tx, tenantId, actor);
  await audit(tx, tenantId, actor, 'tenant.create', 'tenants', tenantId, null, { ...tenant, owner: owner.email });
  await enqueue(tx, Topics.TenantCreated, createEvent({
    type: Topics.TenantCreated, tenantId, actor,
    data: { tenantId, name: tenant.name, ownerUserId: owner.id, ownerEmail: owner.email, externalRef: input.externalRef ?? null },
  }));
  return { tenant, owner, created: true };
}

/** Các agent (tắt sẵn). Pipeline, lý do, trường, mẫu... đến từ gói ngành (applyIndustryPack). */
async function seedTenantDefaults(tx: Tx, tenantId: string) {
  await tx.insertInto('agent_configs').values(
    ['sales_chat', 'lead_nurture', 'collections', 'copilot', 'support', 'analytics'].map((agent_key) => ({ tenant_id: tenantId, id: newId(), agent_key, autonomy: 'off' })),
  ).execute();
  // Cửa hàng mới: hội thoại của khách chưa ai phụ trách chia xoay vòng cho nhân viên bán hàng đang trực (cửa hàng cũ giữ cài đặt cũ)
  await tx.insertInto('inbox_settings').values({ tenant_id: tenantId, id: newId(), branch_id: null, settings: json(InboxSettings.parse({ assignment: { mode: 'round_robin', teamId: null } })) }).execute();
}

/** Agent bật sẵn ở mức nháp (người duyệt) cho cửa hàng tạo kèm dữ liệu mẫu, để thử ngay Trợ lý nhân viên và Hỏi đáp số liệu */
export const TRIAL_AGENTS = ['copilot', 'analytics'] as const;

/** Bật các agent dùng thử ở mức nháp; agent chủ đã cấu hình (khác "tắt") thì giữ nguyên. */
export async function enableTrialAgents(tx: Tx, tenantId: string, actor: Actor) {
  const rows = await tx.updateTable('agent_configs').set({ autonomy: 'draft', updated_at: new Date() })
    .where('tenant_id', '=', tenantId).where('agent_key', 'in', [...TRIAL_AGENTS]).where('autonomy', '=', 'off')
    .returning(['agent_key']).execute();
  if (rows.length) await audit(tx, tenantId, actor, 'agent.trial_enable', 'agent_configs', tenantId, null, { agents: rows.map((r) => r.agent_key), autonomy: 'draft' });
  return { enabled: rows.map((r) => r.agent_key) };
}

// ---------- Cài đặt cửa hàng ----------

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const Day = z.tuple([z.string().regex(HHMM, 'Giờ dạng HH:mm'), z.string().regex(HHMM, 'Giờ dạng HH:mm')])
  .refine(([a, b]) => a < b, 'Giờ mở cửa phải trước giờ đóng cửa');
export const BusinessHours = z.object({
  mon: Day.optional(), tue: Day.optional(), wed: Day.optional(), thu: Day.optional(), fri: Day.optional(), sat: Day.optional(), sun: Day.optional(),
});

export const UpdateTenantInput = z.object({
  name: z.string().trim().min(2).max(80).optional(),
  phone: z.string().trim().max(20).nullish(),
  address: z.string().trim().max(300).nullish(),
  timezone: z.string().trim().refine((tz) => { try { new Intl.DateTimeFormat('vi', { timeZone: tz }); return true; } catch { return false; } }, 'Múi giờ không hợp lệ').optional(),
  businessHours: BusinessHours.optional(),
  /** Tự gộp hồ sơ trùng chắc chắn (cùng SĐT hoặc email); tắt thì mọi cặp trùng chờ người duyệt. */
  autoMergeDuplicates: z.boolean().optional(),
});

const tenantColumns = ['id', 'slug', 'name', 'plan', 'status', 'industry', 'phone', 'address', 'timezone', 'business_hours', 'trial_ends_at', 'created_at', 'updated_at', 'auto_merge_duplicates'] as const;

/** Thông tin cửa hàng hiện tại (RLS chỉ cho thấy tenant của mình). */
export async function getTenantSettings(tx: Tx) {
  const row = await tx.selectFrom('tenants').select([...tenantColumns]).executeTakeFirst();
  if (!row) throw notFound('cửa hàng');
  return row;
}

export async function updateTenantSettings(tx: Tx, tenantId: string, input: z.infer<typeof UpdateTenantInput>, actor: Actor) {
  const before = await getTenantSettings(tx);
  const set: Record<string, unknown> = { updated_at: new Date() };
  if (input.name !== undefined) set.name = input.name;
  if (input.phone !== undefined) set.phone = input.phone ?? null;
  if (input.address !== undefined) set.address = input.address ?? null;
  if (input.timezone !== undefined) set.timezone = input.timezone;
  if (input.businessHours !== undefined) set.business_hours = json(input.businessHours);
  if (input.autoMergeDuplicates !== undefined) set.auto_merge_duplicates = input.autoMergeDuplicates;
  const after = await tx.updateTable('tenants').set(set).where('id', '=', tenantId).returning([...tenantColumns]).executeTakeFirstOrThrow();
  await audit(tx, tenantId, actor, 'tenant.update', 'tenants', tenantId, before, after);
  return after;
}

// ---------- Tài khoản và thành viên (chạy với withSystem) ----------

/**
 * Tìm tài khoản toàn cục cho một token đã xác minh.
 * - dev: `sub` là id người dùng trong cửa hàng của token.
 * - oidc: `subject` = "<issuer>|<sub>"; lần đầu liên kết theo email đã xác minh.
 */
export async function findAccount(tx: Tx, p: { mode: 'dev' | 'oidc'; sub: string; tenantId?: string; subject?: string; email?: string; emailVerified?: boolean }) {
  if (p.mode === 'dev') {
    if (!p.tenantId) return undefined;
    const u = await tx.selectFrom('users').select(['account_id', 'email', 'full_name']).where('tenant_id', '=', p.tenantId).where('id', '=', p.sub).executeTakeFirst();
    if (!u) return undefined;
    if (u.account_id) return u.account_id;
    return (await sql<{ id: string }>`select crm_ensure_account(${u.email}, ${u.full_name}) as id`.execute(tx)).rows[0]!.id;
  }
  const subject = p.subject ?? p.sub;
  const bySubject = await tx.selectFrom('accounts').select('id').where('oidc_subject', '=', subject).executeTakeFirst();
  if (bySubject) return bySubject.id;
  if (!p.email || !p.emailVerified) return undefined;
  const byEmail = await tx.selectFrom('accounts').select(['id', 'oidc_subject']).where('email', '=', p.email.toLowerCase()).executeTakeFirst();
  if (!byEmail || byEmail.oidc_subject) return undefined;
  await tx.updateTable('accounts').set({ oidc_subject: subject }).where('id', '=', byEmail.id).execute();
  return byEmail.id;
}

/** Các cửa hàng mà tài khoản đang là thành viên (không tính đã nghỉ, đã khóa, cửa hàng ngừng hoạt động). */
export async function listMemberships(tx: Tx, accountId: string) {
  const rows = await tx.selectFrom('users')
    .innerJoin('tenants', 'tenants.id', 'users.tenant_id')
    .select(['tenants.id as tenantId', 'tenants.name as tenantName', 'tenants.slug as tenantSlug', 'users.id as userId', 'users.role', 'users.status', 'users.invite_expires_at'])
    .where('users.account_id', '=', accountId).where('users.status', 'in', ['active', 'invited']).where('tenants.status', '=', 'active')
    .orderBy('tenants.name').execute();
  return rows.filter((r) => !(r.status === 'invited' && r.invite_expires_at && new Date(r.invite_expires_at).getTime() < Date.now()))
    .map(({ invite_expires_at: _, ...r }) => r);
}

// ---------- Khóa dịch vụ (API cho hệ thống bên ngoài) ----------

export const SERVICE_KEY_PREFIX = 'crmsk_';
const hashKey = (key: string) => createHash('sha256').update(key).digest('hex');

/** Tạo khóa dịch vụ (withSystem). Trả về khóa gốc đúng một lần; DB chỉ lưu SHA-256. */
export async function createServiceKey(tx: Tx, name: string, scopes: string[]) {
  if (!name.trim()) throw invalid('Cần tên khóa');
  const key = `${SERVICE_KEY_PREFIX}${randomBytes(24).toString('base64url')}`;
  const row = await tx.insertInto('service_keys').values({ id: newId(), name: name.trim(), key_hash: hashKey(key), scopes })
    .returning(['id', 'name', 'scopes', 'created_at']).executeTakeFirstOrThrow();
  return { ...row, key };
}

/** Kiểm tra khóa dịch vụ có phạm vi `scope` (withSystem). Sai hoặc đã thu hồi thì báo lỗi chung, không lộ lý do. */
export async function verifyServiceKey(tx: Tx, key: string | undefined, scope: string) {
  const row = key?.startsWith(SERVICE_KEY_PREFIX)
    ? await tx.selectFrom('service_keys').select(['id', 'name', 'scopes', 'revoked_at']).where('key_hash', '=', hashKey(key)).executeTakeFirst()
    : undefined;
  if (!row || row.revoked_at || !row.scopes.includes(scope)) throw new DomainError('forbidden', 'Khóa dịch vụ không hợp lệ');
  await tx.updateTable('service_keys').set({ last_used_at: new Date() }).where('id', '=', row.id).execute();
  return { id: row.id, name: row.name };
}
