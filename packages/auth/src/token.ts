import { createRemoteJWKSet, jwtVerify, SignJWT, type JWTPayload } from 'jose';
import { Roles, type Role } from '@crm/contracts';

export interface Principal {
  tenantId: string;
  userId: string;
  role: Role;
  kind: 'user' | 'agent' | 'service';
  email?: string;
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
interface CrmClaims extends JWTPayload { tenant_id?: string; role?: string; kind?: Principal['kind']; email?: string }

export function createVerifier(o: VerifierOptions) {
  const jwks = o.jwksUrl ? createRemoteJWKSet(new URL(o.jwksUrl)) : undefined;
  const secret = o.devSecret ? new TextEncoder().encode(o.devSecret) : undefined;
  if (!jwks && !secret) throw new Error('Cần OIDC_JWKS_URL hoặc AUTH_DEV_SECRET');

  return async function verify(token: string): Promise<Principal> {
    const { payload } = jwks
      ? await jwtVerify<CrmClaims>(token, jwks, { issuer: o.issuer, audience: o.audience })
      : await jwtVerify<CrmClaims>(token, secret!, { issuer: o.issuer ?? 'agentic-crm-dev' });
    if (!payload.tenant_id || !payload.sub) throw new Error('Token thiếu tenant_id hoặc sub');
    const role = (payload.role ?? 'sales') as Role;
    if (!Roles.includes(role)) throw new Error(`Vai trò không hợp lệ: ${role}`);
    return { tenantId: payload.tenant_id, userId: payload.sub, role, kind: payload.kind ?? 'user', email: payload.email };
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
