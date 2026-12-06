import { describe, expect, it } from 'vitest';
import { gatewayAuthorized } from '../src/llm/gateway-auth.js';

describe('LLM Gateway: ai được gọi /v1/chat', () => {
  it('có khóa thì phải đúng Bearer khóa', () => {
    expect(gatewayAuthorized('demo', 'khoa-dai-0123456789', 'Bearer khoa-dai-0123456789')).toBe(true);
    expect(gatewayAuthorized('demo', 'khoa-dai-0123456789', 'Bearer sai')).toBe(false);
    expect(gatewayAuthorized('dev', 'khoa-dai-0123456789', undefined)).toBe(false);
  });
  it('chưa đặt khóa: chỉ dev được gọi', () => {
    expect(gatewayAuthorized('dev', undefined, undefined)).toBe(true);
    expect(gatewayAuthorized(undefined, undefined, undefined)).toBe(true);
    for (const env of ['demo', 'staging', 'production']) expect(gatewayAuthorized(env, undefined, undefined)).toBe(false);
  });
});
