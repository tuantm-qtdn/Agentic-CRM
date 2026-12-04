import { describe, expect, it } from 'vitest';
import { can, createVerifier, signDevToken } from '../src';

describe('RBAC', () => {
  it('agent AI không được hoàn tiền hay cấu hình tích hợp', () => {
    expect(can('agent', 'conversation:reply')).toBe(true);
    expect(can('agent', 'payment:refund')).toBe(false);
    expect(can('agent', 'integration:configure')).toBe(false);
    expect(can('owner', 'user:manage')).toBe(true);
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
