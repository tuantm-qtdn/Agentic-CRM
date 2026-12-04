import { CanActivate, createParamDecorator, ExecutionContext, ForbiddenException, Inject, Injectable, SetMetadata, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { hasPermission, type DataScope, type Permission, type Principal } from '@crm/auth';
import { withTenant, type Db } from '@crm/db';
import { resolveLogin, type DataAccess } from '@crm/domain';
import type { Actor } from '@crm/contracts';
import type { AppConfig } from './config.js';
import { CONFIG, DB, VERIFIER } from './tokens.js';

export const PUBLIC = 'crm:public';
export const PERMISSION = 'crm:permission';

/** Bỏ qua xác thực (health, webhook có chữ ký riêng, đăng nhập dev). */
export const Public = () => SetMetadata(PUBLIC, true);
/** Yêu cầu quyền cụ thể theo vai trò (RBAC). */
export const RequirePermission = (p: Permission) => SetMetadata(PERMISSION, p);

/** Lấy danh tính đã xác thực trong controller. */
export const Auth = createParamDecorator((_: unknown, ctx: ExecutionContext): Principal => ctx.switchToHttp().getRequest().principal);

export const actorOf = (p: Principal): Actor => ({ type: p.kind === 'agent' ? 'agent' : p.kind === 'service' ? 'system' : 'user', id: p.userId });

/** Phạm vi dữ liệu của người gọi; agent và dịch vụ nội bộ không bị giới hạn (ngoài RLS theo tenant). */
export const accessOf = (p: Principal): DataAccess | undefined =>
  p.kind === 'user' ? { scope: p.dataScope ?? 'all', userId: p.userId, branchId: p.branchId } : undefined;

const CACHE_MS = 30_000;
const cache = new Map<string, { at: number; value: Principal | string }>();

/** Xóa cache quyền của một tenant (sau khi đổi vai trò, khóa người dùng...). Các instance khác tự hết hạn sau 30 giây. */
export function invalidatePrincipals(tenantId: string): void {
  for (const k of cache.keys()) if (k.startsWith(`${tenantId}:`)) cache.delete(k);
}

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Inject(VERIFIER) private readonly verify: (t: string) => Promise<Principal>,
    @Inject(DB) private readonly db: Db,
    @Inject(CONFIG) private readonly cfg: AppConfig,
  ) {}

  /** Người dùng thật: nạp vai trò, quyền, phạm vi, trạng thái từ DB (token chỉ chứng minh danh tính). */
  private async resolve(token: Principal): Promise<Principal> {
    if (token.kind !== 'user') return token;
    const key = `${token.tenantId}:${token.userId}`;
    const hit = cache.get(key);
    let value = hit && Date.now() - hit.at < CACHE_MS ? hit.value : undefined;
    if (value === undefined) {
      const r = await withTenant(this.db, token.tenantId, (tx) => resolveLogin(tx, {
        mode: this.cfg.OIDC_JWKS_URL ? 'oidc' : 'dev', sub: token.userId, email: token.email, emailVerified: token.emailVerified,
      }));
      value = 'error' in r ? r.error! : {
        ...token, userId: r.user.id, email: r.user.email, role: r.user.role, branchId: r.user.branchId,
        permissions: r.role?.permissions ?? [], dataScope: (r.role?.dataScope ?? 'own') as DataScope,
      };
      cache.set(key, { at: Date.now(), value });
      if (cache.size > 10_000) cache.delete(cache.keys().next().value!);
    }
    if (typeof value === 'string') throw new UnauthorizedException(value);
    return value;
  }

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const targets = [ctx.getHandler(), ctx.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(PUBLIC, targets)) return true;
    const req = ctx.switchToHttp().getRequest();
    const header: string | undefined = req.headers.authorization;
    if (!header?.startsWith('Bearer ')) throw new UnauthorizedException('Thiếu token');
    try {
      req.principal = await this.verify(header.slice(7));
    } catch (err) {
      throw new UnauthorizedException((err as Error).message);
    }
    req.principal = await this.resolve(req.principal);
    const perm = this.reflector.getAllAndOverride<Permission | undefined>(PERMISSION, targets);
    if (perm && !hasPermission(req.principal, perm)) throw new ForbiddenException(`Vai trò ${req.principal.role} không có quyền ${perm}`);
    return true;
  }
}
