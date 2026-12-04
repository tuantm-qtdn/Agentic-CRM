import { CanActivate, createParamDecorator, ExecutionContext, ForbiddenException, Inject, Injectable, SetMetadata, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { can, type Permission, type Principal } from '@crm/auth';
import type { Actor } from '@crm/contracts';
import { VERIFIER } from './tokens.js';

const PUBLIC = 'crm:public';
const PERMISSION = 'crm:permission';

/** Bỏ qua xác thực (health, webhook có chữ ký riêng, đăng nhập dev). */
export const Public = () => SetMetadata(PUBLIC, true);
/** Yêu cầu quyền cụ thể theo vai trò (RBAC). */
export const RequirePermission = (p: Permission) => SetMetadata(PERMISSION, p);

/** Lấy danh tính đã xác thực trong controller. */
export const Auth = createParamDecorator((_: unknown, ctx: ExecutionContext): Principal => ctx.switchToHttp().getRequest().principal);

export const actorOf = (p: Principal): Actor => ({ type: p.kind === 'agent' ? 'agent' : p.kind === 'service' ? 'system' : 'user', id: p.userId });

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private readonly reflector: Reflector, @Inject(VERIFIER) private readonly verify: (t: string) => Promise<Principal>) {}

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
    const perm = this.reflector.getAllAndOverride<Permission | undefined>(PERMISSION, targets);
    if (perm && !can(req.principal.role, perm)) throw new ForbiddenException(`Vai trò ${req.principal.role} không có quyền ${perm}`);
    return true;
  }
}
