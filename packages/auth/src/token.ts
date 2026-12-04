import { createRemoteJWKSet, jwtVerify, SignJWT, type JWTPayload } from 'jose';
import type { DataScope, Permission } from './permissions';
import { can } from './permissions';

export interface Principal {
  tenantId: string;
  userId: string;
  /** Mã vai trò: vai trò hệ thống (owner, sales...) hoặc vai trò tùy chỉnh của tenant. */
  role: string;
  kind: 'user' | 'agent' | 'service';
  email?: string;
  /** Token OIDC: email đã được Keycloak xác minh (dùng để liên kết tài khoản lần đầu). */
  emailVerified?: boolean;
  /** Người dùng thật: quyền, phạm vi dữ liệu và chi nhánh nạp từ DB mỗi request (xem nest-common PrincipalResolver). */
  permissions?: readonly string[];
  dataScope?: DataScope;
  branchId?: string | null;
}

/** Kiểm tra quyền: ưu tiên quyền đã nạp từ DB, không có thì dùng mặc định của vai trò hệ thống (agent, dịch vụ). */
export function hasPermission(p: Pick<Principal, 'role' | 'permissions'>, permission: Permission): boolean {
  return p.permissions ? p.permissions.includes(permission) : can(p.role, permission);
}

export interface VerifierOptions {
  /** Production: Keycloak OIDC (issuer + JWKS). */
  issuer?: string;
  jwksUrl?: string;
  audience?: string;
  /** Dev/demo: khóa HS256 dùng chung. Không dùng ở production. */
  devSecret?: string;
}

/** Claim tùy chỉnh do Keycloak mapper hoặc token dev cung cấp. */
interface CrmClaims extends JWTPayload { tenant_id?: string; role?: string; kind?: Principal['kind']; email?: string; email_verified?: boolean }

export function createVerifier(o: VerifierOptions) {
  const jwks = o.jwksUrl ? createRemoteJWKSet(new URL(o.jwksUrl)) : undefined;
  const secret = o.devSecret ? new TextEncoder().encode(o.devSecret) : undefined;
  if (!jwks && !secret) throw new Error('Cần OIDC_JWKS_URL hoặc AUTH_DEV_SECRET');

  return async function verify(token: string): Promise<Principal> {
    const { payload } = jwks
      ? await jwtVerify<CrmClaims>(token, jwks, { issuer: o.issuer, audience: o.audience })
      : await jwtVerify<CrmClaims>(token, secret!, { issuer: o.issuer ?? 'agentic-crm-dev' });
    if (!payload.tenant_id || !payload.sub) throw new Error('Token thiếu tenant_id hoặc sub');
    // Vai trò trong token chỉ là gợi ý: với người dùng thật, vai trò và quyền được nạp lại từ DB.
    return { tenantId: payload.tenant_id, userId: payload.sub, role: payload.role ?? '', kind: payload.kind ?? 'user', email: payload.email, emailVerified: payload.email_verified };
  };
}

/** Phát token dev (HS256) cho môi trường dev/demo và cho agent gọi api nội bộ. */
export async function signDevToken(p: Principal, secret: string, ttl = '12h'): Promise<string> {
  return new SignJWT({ tenant_id: p.tenantId, role: p.role, kind: p.kind, email: p.email })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(p.userId)
    .setIssuer('agentic-crm-dev')
    .setIssuedAt()
    .setExpirationTime(ttl)
    .sign(new TextEncoder().encode(secret));
}
