import { CanActivate, ConflictException, createParamDecorator, ExecutionContext, ForbiddenException, Inject, Injectable, SetMetadata, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { hasPermission, permissionDeniedText, type DataScope, type Permission, type Principal } from '@crm/auth';
import { withSystem, withTenant, type Db } from '@crm/db';
import { findAccount, listMemberships, resolveLogin, type DataAccess, type Manager } from '@crm/domain';
import type { Actor } from '@crm/contracts';
import type { AppConfig } from './config.js';
import { CONFIG, DB, VERIFIER } from './tokens.js';

export const PUBLIC = 'crm:public';
export const PERMISSION = 'crm:permission';
export const NO_TENANT = 'crm:no-tenant';
/** Header chọn cửa hàng khi một tài khoản thuộc nhiều cửa hàng. */
export const TENANT_HEADER = 'x-tenant-id';

/** Bỏ qua xác thực (health, webhook có chữ ký riêng, đăng nhập dev). */
export const Public = () => SetMetadata(PUBLIC, true);
/** Chỉ cần xác thực tài khoản, chưa cần chọn cửa hàng (danh sách cửa hàng của tôi, tự đăng ký cửa hàng). */
export const NoTenant = () => SetMetadata(NO_TENANT, true);
/** Yêu cầu quyền cụ thể theo vai trò (RBAC). */
export const RequirePermission = (p: Permission) => SetMetadata(PERMISSION, p);

/** Lấy danh tính đã xác thực trong controller. */
export const Auth = createParamDecorator((_: unknown, ctx: ExecutionContext): Principal => ctx.switchToHttp().getRequest().principal);

export const actorOf = (p: Principal): Actor => ({ type: p.kind === 'agent' ? 'agent' : p.kind === 'service' ? 'system' : 'user', id: p.userId });

/** Phạm vi dữ liệu của người gọi; agent và dịch vụ nội bộ không bị giới hạn (ngoài RLS theo tenant). */
export const accessOf = (p: Principal): DataAccess | undefined =>
  p.kind === 'user' ? { scope: p.dataScope ?? 'all', userId: p.userId, branchId: p.branchId, teamId: p.teamId, sensitive: (p.permissions ?? []).includes('contact:sensitive'), role: p.role } : undefined;

/** Người đang quản trị nhân viên (luật phân cấp khi mời/sửa/cho nghỉ việc). */
export const managerOf = (p: Principal): Manager | undefined =>
  p.kind === 'user' ? { role: p.role, permissions: p.permissions ?? [] } : undefined;

const CACHE_MS = 30_000;
const cache = new Map<string, { at: number; value: Principal | string }>();

/** Xóa cache quyền của một tenant (sau khi đổi vai trò, khóa người dùng...). Các instance khác tự hết hạn sau 30 giây. */
export function invalidatePrincipals(tenantId: string): void {
  for (const [k, v] of cache) if (k.startsWith(`${tenantId}:`) || k.endsWith(`:${tenantId}`) || (typeof v.value !== 'string' && v.value.tenantId === tenantId)) cache.delete(k);
}

const modeOf = (cfg: AppConfig): 'dev' | 'oidc' => (cfg.OIDC_JWKS_URL ? 'oidc' : 'dev');

/** Tài khoản toàn cục của token (có thể thuộc nhiều cửa hàng); chưa có thì undefined. */
export function findTokenAccount(db: Db, cfg: AppConfig, token: Principal): Promise<string | undefined> {
  return withSystem(db, (tx) => findAccount(tx, {
    mode: modeOf(cfg), sub: token.userId, tenantId: token.tenantId || undefined, email: token.email, emailVerified: token.emailVerified,
  }));
}

/**
 * Người dùng thật: chọn cửa hàng (header X-Tenant-Id, không có thì cửa hàng trong token, hoặc cửa hàng duy nhất của tài khoản),
 * rồi nạp vai trò, quyền, phạm vi, trạng thái từ DB (token chỉ chứng minh danh tính). Dùng chung cho HTTP và realtime.
 */
export async function resolvePrincipal(db: Db, cfg: AppConfig, token: Principal, requested: string | undefined): Promise<Principal> {
  if (token.kind !== 'user') {
    if (requested && requested !== token.tenantId) throw new ForbiddenException('Token dịch vụ không được đổi cửa hàng');
    return token;
  }
  if (requested && !/^[0-9a-f-]{36}$/i.test(requested)) throw new UnauthorizedException('Mã cửa hàng không hợp lệ');
  const key = `${token.tenantId}:${token.userId}:${requested ?? ''}`;
  const hit = cache.get(key);
  let value = hit && Date.now() - hit.at < CACHE_MS ? hit.value : undefined;
  if (value === undefined) {
    let tenantId = requested ?? (token.tenantId || undefined);
    let accountId: string | undefined;
    // Đổi sang cửa hàng khác cửa hàng của token, hoặc token SSO không có cửa hàng: đi qua tài khoản toàn cục.
    if (!tenantId || tenantId !== token.tenantId) {
      accountId = await findTokenAccount(db, cfg, token);
      if (!accountId) throw new UnauthorizedException('Tài khoản chưa được cấp trong CRM, liên hệ chủ cửa hàng để được mời');
      if (!tenantId) {
        const ms = await withSystem(db, (tx) => listMemberships(tx, accountId!));
        if (ms.length === 0) throw new UnauthorizedException('Tài khoản chưa thuộc cửa hàng nào');
        if (ms.length > 1) throw new ConflictException('Tài khoản thuộc nhiều cửa hàng, hãy chọn cửa hàng');
        tenantId = ms[0]!.tenantId;
      }
    }
    const r = await withTenant(db, tenantId, (tx) => resolveLogin(tx, {
      mode: modeOf(cfg), sub: token.userId, email: token.email, emailVerified: token.emailVerified, accountId,
    }));
    value = 'error' in r ? r.error! : {
      ...token, tenantId: tenantId!, userId: r.user.id, email: r.user.email, role: r.user.role, branchId: r.user.branchId, teamId: r.user.teamId,
      accountId: r.user.accountId, permissions: r.role?.permissions ?? [], roleName: r.role && !r.role.isSystem ? r.role.name : undefined, dataScope: (r.role?.dataScope ?? 'own') as DataScope,
    };
    cache.set(key, { at: Date.now(), value });
    if (cache.size > 10_000) cache.delete(cache.keys().next().value!);
  }
  if (typeof value === 'string') throw new UnauthorizedException(value);
  return value;
}

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Inject(VERIFIER) private readonly verify: (t: string) => Promise<Principal>,
    @Inject(DB) private readonly db: Db,
    @Inject(CONFIG) private readonly cfg: AppConfig,
  ) {}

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
    if (this.reflector.getAllAndOverride<boolean>(NO_TENANT, targets)) {
      if (req.principal.kind !== 'user') throw new ForbiddenException('Chỉ dành cho người dùng');
      req.principal = { ...req.principal, accountId: (await findTokenAccount(this.db, this.cfg, req.principal)) ?? null };
      return true;
    }
    const requested = req.headers[TENANT_HEADER];
    req.principal = await resolvePrincipal(this.db, this.cfg, req.principal, typeof requested === 'string' && requested ? requested : undefined);
    const perm = this.reflector.getAllAndOverride<Permission | undefined>(PERMISSION, targets);
    if (perm && !hasPermission(req.principal, perm)) throw new ForbiddenException(permissionDeniedText(req.principal.role, perm, req.principal.roleName));
    return true;
  }
}
