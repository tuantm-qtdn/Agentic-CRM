import { describe, expect, it } from 'vitest';
import { mockWebhookPolicy } from '../src/ingest/mock-policy.js';

describe('webhook adapter giả lập', () => {
  it('production không nhận webhook giả lập dù đã bật', () => {
    expect(mockWebhookPolicy('production', 'mock', true)).toBe('not_found');
    expect(mockWebhookPolicy('production', 'mock-zalo', false)).toBe('not_found');
  });
  it('demo, staging phải bật tích hợp giả lập', () => {
    for (const env of ['demo', 'staging'] as const) {
      expect(mockWebhookPolicy(env, 'mock', false)).toBe('not_enabled');
      expect(mockWebhookPolicy(env, 'mock-zalo', true)).toBe('allow');
    }
  });
  it('dev (máy lập trình, CI) nhận webhook giả lập khi chưa bật', () => {
    expect(mockWebhookPolicy('dev', 'mock', false)).toBe('allow');
  });
  it('adapter thật luôn phải bật tích hợp', () => {
    expect(mockWebhookPolicy('dev', 'zalo-oa', false)).toBe('not_enabled');
    expect(mockWebhookPolicy('production', 'vnpay', true)).toBe('allow');
  });
});
