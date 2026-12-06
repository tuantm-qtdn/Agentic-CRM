import { Body, Controller, Delete, ForbiddenException, Get, Inject, Param, Post, Put, UnauthorizedException } from '@nestjs/common';
import { permissionsOf, signDevToken, type Principal } from '@crm/auth';
import { withSystem, withTenant, type Db } from '@crm/db';
import { enableTrialAgents, getRole, saveMyName, getUserProfile, industryCatalog, IndustryKey, listMemberships, loadSampleData, saveGridPref, saveUiPrefs, signupTenant, SignupTenantInput, type GridPref } from '@crm/domain';
import { ApiDoc, Auth, CONFIG, DB, NoTenant, Public, type AppConfig } from '@crm/nest-common';
import { z } from 'zod';

const Membership = z.object({ tenantId: z.string().uuid(), tenantName: z.string(), tenantSlug: z.string(), userId: z.string().uuid(), role: z.string(), status: z.string() });
const SelfSignup = SignupTenantInput.pick({ name: true, phone: true }).extend({ ownerName: z.string().trim().min(1).max(120).optional(), industry: IndustryKey.default('retail'),
  /** Dùng thử với dữ liệu mẫu của ngành (bật sẵn ở màn đăng ký) */
  withSample: z.boolean().default(false) });

const DevLogin = z.object({ tenantSlug: z.string().default('shop-demo'), email: z.string().email().default('chu@shop-demo.vn') });

@Controller('auth')
export class AuthController {
  constructor(@Inject(DB) private readonly db: Db, @Inject(CONFIG) private readonly cfg: AppConfig) {}

  /** Đăng nhập dev/demo bằng email (không mật khẩu). Production dùng Keycloak OIDC, endpoint này bị tắt. */
  @Public() @Post('dev-login')
  async devLogin(@Body() body: unknown) {
    if (this.cfg.APP_ENV === 'production' || !this.cfg.AUTH_DEV_SECRET) throw new ForbiddenException('Đăng nhập dev bị tắt');
    const { tenantSlug, email } = DevLogin.parse(body ?? {});
    const tenant = await withSystem(this.db, (tx) => tx.selectFrom('tenants').select(['id', 'name']).where('slug', '=', tenantSlug).executeTakeFirst());
    if (!tenant) throw new UnauthorizedException('Không có tenant');
    const user = await withTenant(this.db, tenant.id, (tx) => tx.selectFrom('users').selectAll().where('email', '=', email.toLowerCase()).where('role', '!=', 'agent').executeTakeFirst());
    if (!user) throw new UnauthorizedException('Không có người dùng');
    if (user.status === 'locked' || !user.active) throw new UnauthorizedException('Tài khoản đã bị khóa');
    const principal: Principal = { tenantId: tenant.id, userId: user.id, role: user.role, kind: 'user', email: user.email };
    return { token: await signDevToken(principal, this.cfg.AUTH_DEV_SECRET), user: { id: user.id, name: user.full_name, role: user.role }, tenant };
  }

  /** Danh mục ngành cho màn đăng ký cửa hàng (thẻ chọn ngành). */
  @Public() @Get('industries')
  @ApiDoc({ summary: 'Danh mục ngành để chọn khi đăng ký', response: z.array(z.object({ key: z.string(), name: z.string(), description: z.string(), version: z.number() })) })
  industries() {
    return industryCatalog();
  }

  /** Bật tự đăng ký cửa hàng hay chưa (màn đăng nhập hiện nút "Tạo cửa hàng mới"). */
  @Public() @Get('signup-enabled')
  signupEnabled() {
    return { enabled: this.cfg.SELF_SIGNUP === 'true' };
  }

  /** Các cửa hàng của tài khoản đang đăng nhập (để chọn hoặc chuyển cửa hàng, gửi kèm header X-Tenant-Id). */
  @NoTenant() @Get('memberships')
  @ApiDoc({ summary: 'Các cửa hàng mà tài khoản đang là thành viên', response: z.array(Membership) })
  async memberships(@Auth() p: Principal) {
    if (!p.accountId) return [];
    return withSystem(this.db, (tx) => listMemberships(tx, p.accountId!));
  }

  /**
   * Tự đăng ký cửa hàng mới (bật bằng SELF_SIGNUP=true). Người gọi đã đăng nhập (OIDC: email đã xác minh)
   * và trở thành Chủ cửa hàng mới. Hệ thống bên ngoài dùng POST /provisioning/tenants.
   */
  @NoTenant() @Post('signup')
  @ApiDoc({ summary: 'Tự đăng ký cửa hàng mới (khi bật SELF_SIGNUP)', body: SelfSignup })
  async signup(@Auth() p: Principal, @Body() body: unknown) {
    if (this.cfg.SELF_SIGNUP !== 'true') throw new ForbiddenException('Chưa mở tự đăng ký cửa hàng');
    if (!p.email || (this.cfg.OIDC_JWKS_URL && !p.emailVerified)) throw new ForbiddenException('Cần đăng nhập bằng email đã xác minh');
    const input = SelfSignup.parse(body ?? {});
    const { withSample, ...rest } = input;
    const r = await withSystem(this.db, (tx) => signupTenant(tx, { ...rest, ownerEmail: p.email!, ownerName: input.ownerName ?? p.email! }, { type: 'user', id: p.accountId ?? p.userId }));
    // Nạp mẫu trong transaction riêng của cửa hàng mới (RLS), sau khi cửa hàng đã tạo xong
    // Kèm dữ liệu mẫu thì bật sẵn Trợ lý nhân viên (A4) và Hỏi đáp số liệu (A7) ở mức nháp để thử ngay
    if (withSample && r.created && r.owner) {
      const actor = { type: 'user' as const, id: r.owner.id };
      await withTenant(this.db, r.tenant.id, async (tx) => { await loadSampleData(tx, r.tenant.id, actor); await enableTrialAgents(tx, r.tenant.id, actor); });
    }
    return { tenant: r.tenant, owner: r.owner };
  }

  @Get('me')
  async me(@Auth() p: Principal) {
    const u = p.kind === 'user' ? await withTenant(this.db, p.tenantId, (tx) => getUserProfile(tx, p.userId)) : undefined;
    const tenant = await withSystem(this.db, (tx) => tx.selectFrom('tenants').select(['id', 'name', 'slug', 'timezone']).where('id', '=', p.tenantId).executeTakeFirst());
    const extra = p.kind === 'user' ? await withTenant(this.db, p.tenantId, async (tx) => ({
      roleInfo: await getRole(tx, p.role),
      branch: p.branchId ? await tx.selectFrom('branches').select(['id', 'name']).where('id', '=', p.branchId).executeTakeFirst() : undefined,
    })) : undefined;
    return {
      ...p, permissions: p.permissions ?? permissionsOf(p.role), tenant,
      role_name: extra?.roleInfo?.name ?? p.role, branch: extra?.branch ?? null,
      full_name: u?.full_name ?? p.email ?? p.userId, ui_prefs: u?.ui_prefs ?? {}, grid_prefs: u?.grid_prefs ?? {},
    };
  }

  /** Người dùng tự đặt tên hiển thị (tài khoản mới chỉ có email). */
  @Put('me/name')
  @ApiDoc({ summary: 'Đặt tên hiển thị của chính mình', body: z.object({ fullName: z.string() }) })
  async myName(@Auth() p: Principal, @Body() body: { fullName?: unknown }) {
    return withTenant(this.db, p.tenantId, (tx) => saveMyName(tx, p.userId, body?.fullName));
  }

  /** Lưu theme/giao diện của người dùng (đồng bộ giữa các máy). */
  @Put('me/ui-prefs')
  async uiPrefs(@Auth() p: Principal, @Body() body: unknown) {
    await withTenant(this.db, p.tenantId, (tx) => saveUiPrefs(tx, p.userId, body));
    return { ok: true };
  }

  /** Lưu cấu hình cột (ẩn/thứ tự) của một lưới. */
  @Put('me/grid-prefs/:key')
  gridPref(@Auth() p: Principal, @Param('key') key: string, @Body() body: GridPref) {
    return withTenant(this.db, p.tenantId, (tx) => saveGridPref(tx, p.userId, key, body ?? { order: [], hidden: [] }));
  }

  @Delete('me/grid-prefs/:key')
  resetGridPref(@Auth() p: Principal, @Param('key') key: string) {
    return withTenant(this.db, p.tenantId, (tx) => saveGridPref(tx, p.userId, key, null));
  }
}
