import { describe, expect, it } from 'vitest';
import { LlmGateway, maskPii, MockProvider, unmaskPii, VnptProvider, OpenAiCompatibleProvider } from '../src';

const tenantId = '0193a0b2-7c1e-7000-8000-000000000001';

describe('che PII', () => {
  it('che SĐT, email và khôi phục lại', () => {
    const { text, map } = maskPii('Em là Lan, sđt 0901 234 567, email lan@example.vn');
    expect(text).not.toContain('0901');
    expect(text).toContain('<PHONE_1>');
    expect(text).toContain('<EMAIL_1>');
    expect(unmaskPii(text, map)).toBe('Em là Lan, sđt 0901 234 567, email lan@example.vn');
  });
});

describe('LlmGateway', () => {
  it('dự phòng sang provider kế tiếp khi VNPT chưa cấu hình', async () => {
    const mock = new MockProvider();
    const usage: string[] = [];
    const gw = new LlmGateway({
      providers: [new VnptProvider(), mock],
      routing: { system: { default: { providers: ['vnpt', 'mock'] } } },
      onUsage: (u) => usage.push(`${u.provider}:${u.ok}`),
    });
    const res = await gw.chat({ tenantId, task: 'agent_chat', messages: [{ role: 'user', content: 'Gọi em số 0912345678 nhé' }] });
    expect(res.provider).toBe('mock');
    expect(usage).toEqual(['vnpt:false', 'mock:true']);
    expect(mock.calls[0].messages[0].content).toContain('<PHONE_1>');
    expect(res.message.content).toContain('0912345678');
  });

  it('tenant tự cắm LLM được ưu tiên hơn cấu hình hệ thống', () => {
    const gw = new LlmGateway({
      providers: [new MockProvider('mock'), new MockProvider('byo:t1')],
      routing: { system: { default: { providers: ['mock'] } }, tenants: { [tenantId]: { agent_chat: { providers: ['byo:t1', 'mock'] } } } },
    });
    expect(gw.resolve(tenantId, 'agent_chat').providers[0]).toBe('byo:t1');
    expect(gw.resolve(tenantId, 'classify').providers[0]).toBe('mock');
  });

  it('mở circuit breaker sau nhiều lỗi liên tiếp', async () => {
    let t = 0;
    const flaky = new MockProvider('flaky', undefined, 100);
    const backup = new MockProvider('backup');
    const gw = new LlmGateway({ providers: [flaky, backup], routing: { system: { default: { providers: ['flaky', 'backup'] } } }, breakerThreshold: 2, now: () => t });
    for (let i = 0; i < 3; i++) await gw.chat({ tenantId, task: 'classify', messages: [{ role: 'user', content: 'x' }] });
    expect(flaky.calls).toHaveLength(2);
    t = 60_000;
    await gw.chat({ tenantId, task: 'classify', messages: [{ role: 'user', content: 'x' }] });
    expect(flaky.calls).toHaveLength(3);
  });
});

describe('OpenAI-compatible', () => {
  it('chuyển tool call từ định dạng wire', async () => {
    const fakeFetch = (async () => new Response(JSON.stringify({
      choices: [{ finish_reason: 'tool_calls', message: { content: null, tool_calls: [{ id: 'c1', function: { name: 'search_products', arguments: '{"query":"kem chống nắng"}' } }] } }],
      usage: { prompt_tokens: 12, completion_tokens: 3 },
    }), { status: 200 })) as unknown as typeof fetch;
    const p = new OpenAiCompatibleProvider({ baseUrl: 'http://llm.local/v1', defaultModel: 'm', fetch: fakeFetch });
    const r = await p.chat({ tenantId, task: 'agent_chat', messages: [{ role: 'user', content: 'hi' }], tools: [{ name: 'search_products', description: '', parameters: {} }] });
    expect(r.finishReason).toBe('tool_calls');
    expect(r.message.toolCalls?.[0]).toMatchObject({ name: 'search_products', arguments: { query: 'kem chống nắng' } });
  });
});
