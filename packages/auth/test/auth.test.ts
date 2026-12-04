import { describe, expect, it } from 'vitest';
import { can, createVerifier, hasPermission, signDevToken } from '../src';

describe('RBAC', () => {
  it('agent AI không được hoàn tiền hay cấu hình tích hợp', () => {
    expect(can('agent', 'conversation:reply')).toBe(true);
    expect(can('agent', 'payment:refund')).toBe(false);
    expect(can('agent', 'integration:configure')).toBe(false);
    expect(can('owner', 'user:manage')).toBe(true);
    expect(can('vai_tro_la', 'contact:read')).toBe(false);
  });
  it('quyền nạp từ DB thắng quyền mặc định của vai trò', () => {
    expect(hasPermission({ role: 'owner', permissions: ['contact:read'] }, 'user:manage')).toBe(false);
    expect(hasPermission({ role: 'nv_kho', permissions: ['order:read'] }, 'order:read')).toBe(true);
    expect(hasPermission({ role: 'agent' }, 'conversation:reply')).toBe(true);
  });
});

describe('token dev', () => {
  it('ký và xác minh, trả về principal', async () => {
    const secret = 'dev-secret-at-least-32-characters-long!!';
    const token = await signDevToken({ tenantId: '0193a0b2-7c1e-7000-8000-000000000001', userId: 'u1', role: 'sales', kind: 'user' }, secret);
    const p = await createVerifier({ devSecret: secret })(token);
    expect(p).toMatchObject({ userId: 'u1', role: 'sales' });
    await expect(createVerifier({ devSecret: 'khac-hoan-toan-khong-giong-secret-cu!!' })(token)).rejects.toThrow();
  });
});

describe('token OIDC (Keycloak)', () => {
  it('xác minh qua JWKS, kiểm tra issuer/audience, giữ email_verified', async () => {
    const { createServer } = await import('node:http');
    const { exportJWK, generateKeyPair, SignJWT } = await import('jose');
    const { publicKey, privateKey } = await generateKeyPair('RS256');
    const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
    const server = createServer((_, res) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ keys: [jwk] })); });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as { port: number }).port;
    const issuer = 'http://kc.local/realms/crm';
    const sign = (aud: string) => new SignJWT({ tenant_id: '0193a0b2-7c1e-7000-8000-000000000001', email: 'a@b.vn', email_verified: true })
      .setProtectedHeader({ alg: 'RS256', kid: 'k1' }).setSubject('kc-user-1').setIssuer(issuer).setAudience(aud).setIssuedAt().setExpirationTime('5m').sign(privateKey);
    try {
      const verify = createVerifier({ issuer, audience: 'crm-api', jwksUrl: `http://127.0.0.1:${port}/certs` });
      expect(await verify(await sign('crm-api'))).toMatchObject({ userId: 'kc-user-1', kind: 'user', email: 'a@b.vn', emailVerified: true });
      await expect(verify(await sign('app-khac'))).rejects.toThrow();
    } finally {
      server.close();
    }
  });
});
