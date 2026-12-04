import { Body, Controller, ForbiddenException, Get, Inject, Post, UnauthorizedException } from '@nestjs/common';
import { permissionsOf, signDevToken, type Principal } from '@crm/auth';
import type { Role } from '@crm/contracts';
import { withSystem, withTenant, type Db } from '@crm/db';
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
    const user = await withTenant(this.db, tenant.id, (tx) => tx.selectFrom('users').selectAll().where('email', '=', email).where('active', '=', true).executeTakeFirst());
    if (!user) throw new UnauthorizedException('Không có người dùng');
    const principal: Principal = { tenantId: tenant.id, userId: user.id, role: user.role as Role, kind: 'user', email: user.email };
    return { token: await signDevToken(principal, this.cfg.AUTH_DEV_SECRET), user: { id: user.id, name: user.full_name, role: user.role }, tenant };
  }

  @Get('me')
  me(@Auth() p: Principal) {
    return { ...p, permissions: permissionsOf(p.role) };
  }
}
