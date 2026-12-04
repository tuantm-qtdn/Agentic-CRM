import { Body, Controller, Delete, ForbiddenException, Get, Inject, Param, Post, Put, UnauthorizedException } from '@nestjs/common';
import { permissionsOf, signDevToken, type Principal } from '@crm/auth';
import { withSystem, withTenant, type Db } from '@crm/db';
import { getRole, getUserProfile, saveGridPref, saveUiPrefs, type GridPref } from '@crm/domain';
import { Auth, CONFIG, DB, Public, type AppConfig } from '@crm/nest-common';
import { z } from 'zod';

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

  @Get('me')
  async me(@Auth() p: Principal) {
    const u = p.kind === 'user' ? await withTenant(this.db, p.tenantId, (tx) => getUserProfile(tx, p.userId)) : undefined;
    const tenant = await withSystem(this.db, (tx) => tx.selectFrom('tenants').select(['id', 'name', 'slug']).where('id', '=', p.tenantId).executeTakeFirst());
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
