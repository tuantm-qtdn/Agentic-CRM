import { describe, expect, it } from 'vitest';
import { LlmGateway, MockProvider, type ChatRequest, type Message } from '@crm/llm';
import type { Principal } from '@crm/auth';
import { decide, runAgent, ToolRegistry } from '../src';

const tenantId = '0193a0b2-7c1e-7000-8000-000000000001';
const agent: Principal = { tenantId, userId: 'agent:sales_chat', role: 'agent', kind: 'agent' };

function scripted(...turns: ((req: ChatRequest) => Message)[]) {
  let i = 0;
  return new MockProvider('mock', (req) => turns[Math.min(i++, turns.length - 1)](req));
}

function registry(log: string[]) {
  return new ToolRegistry()
    .register({ name: 'search_products', description: 'Tìm sản phẩm', parameters: {}, risk: 'read', permission: 'contact:read',
      execute: async () => { log.push('search'); return [{ name: 'Kem chống nắng', priceVnd: 265000, stock: 80 }]; } })
    .register({ name: 'send_payment_link', description: 'Gửi link thanh toán', parameters: {}, risk: 'send', permission: 'conversation:reply',
      execute: async () => { log.push('send'); return { ok: true }; } })
    .register({ name: 'refund', description: 'Hoàn tiền', parameters: {}, risk: 'money', permission: 'payment:read',
      execute: async () => { log.push('refund'); return { ok: true }; } });
}

const gw = (p: MockProvider) => new LlmGateway({ providers: [p], routing: { system: { default: { providers: ['mock'] } } } });

describe('chính sách tool', () => {
  it('bảng quyết định theo mức tự chủ', () => {
    expect(decide('draft', 'read', true)).toBe('execute');
    expect(decide('draft', 'send', true)).toBe('skip_draft');
    expect(decide('auto_with_approval', 'send', true)).toBe('execute');
    expect(decide('auto_with_approval', 'money', true)).toBe('approve');
    expect(decide('auto', 'destructive', true)).toBe('approve');
    expect(decide('auto', 'read', false)).toBe('deny');
  });
});

describe('runAgent', () => {
  it('tra cứu sản phẩm qua tool rồi trả lời bằng giá từ DB', async () => {
    const log: string[] = [];
    const p = scripted(
      () => ({ role: 'assistant', content: '', toolCalls: [{ id: '1', name: 'search_products', arguments: { query: 'kem chong nang' } }] }),
      (req) => ({ role: 'assistant', content: `Dạ còn hàng ạ, ${JSON.parse(req.messages.at(-1)!.content)[0].priceVnd}đ` }),
    );
    const r = await runAgent(gw(p), registry(log), { runId: 'r1', tenantId, principal: agent, autonomy: 'auto_with_approval', systemPrompt: 's', messages: [{ role: 'user', content: 'kem chong nang con ko shop' }] });
    expect(r.status).toBe('completed');
    expect(r.reply).toContain('265000');
    expect(log).toEqual(['search']);
  });

  it('chế độ nháp không gửi tin cho khách', async () => {
    const log: string[] = [];
    const p = scripted(
      () => ({ role: 'assistant', content: '', toolCalls: [{ id: '1', name: 'send_payment_link', arguments: {} }] }),
      () => ({ role: 'assistant', content: 'Em gửi link thanh toán ạ' }),
    );
    const r = await runAgent(gw(p), registry(log), { runId: 'r2', tenantId, principal: agent, autonomy: 'draft', systemPrompt: 's', messages: [{ role: 'user', content: 'chot don' }] });
    expect(r.status).toBe('draft');
    expect(log).toEqual([]);
  });

  it('hành động tiền bạc phải chờ duyệt', async () => {
    const log: string[] = [];
    const p = scripted(() => ({ role: 'assistant', content: '', toolCalls: [{ id: '1', name: 'refund', arguments: { orderId: 'o1' } }] }));
    const r = await runAgent(gw(p), registry(log), { runId: 'r3', tenantId, principal: agent, autonomy: 'auto_with_approval', systemPrompt: 's', messages: [{ role: 'user', content: 'hoan tien cho em' }] });
    expect(r.status).toBe('waiting_approval');
    expect(r.pendingApproval?.tool).toBe('refund');
    expect(log).toEqual([]);
  });

  it('LLM lỗi hết chuỗi thì chuyển cho người', async () => {
    const r = await runAgent(gw(new MockProvider('mock', undefined, 99)), registry([]), { runId: 'r4', tenantId, principal: agent, autonomy: 'auto', systemPrompt: 's', messages: [{ role: 'user', content: 'hi' }] });
    expect(r.status).toBe('handed_off');
  });
});

describe('M8: quy tắc từng công cụ và chạy thử', () => {
  it('quy tắc chỉ siết chặt hơn mức tự chủ', () => {
    expect(decide('auto', 'send', true, 'approve')).toBe('approve');
    expect(decide('auto_with_approval', 'write', true, 'approve')).toBe('approve');
    expect(decide('draft', 'send', true, 'approve')).toBe('skip_draft');
    expect(decide('auto', 'read', true, 'approve')).toBe('execute');
    expect(decide('auto', 'send', true, 'block')).toBe('deny');
    expect(decide('auto', 'money', true, undefined)).toBe('execute');
  });

  it('công cụ bị chặn không đưa cho LLM; "luôn chờ duyệt" thì dừng chờ người', async () => {
    const reg = registry([]);
    expect(reg.specsFor(agent, undefined, { refund: 'block' }).map((t) => t.name)).not.toContain('refund');
    expect(reg.list().map((t) => t.name)).toEqual(['search_products', 'send_payment_link', 'refund']);
    const log: string[] = [];
    const p = scripted(() => ({ role: 'assistant', content: '', toolCalls: [{ id: '1', name: 'send_payment_link', arguments: { orderCode: 'DH1' } }] }));
    const r = await runAgent(gw(p), registry(log), { runId: 'r5', tenantId, principal: agent, autonomy: 'auto', toolRules: { send_payment_link: 'approve' }, systemPrompt: 's', messages: [{ role: 'user', content: 'gui link' }] });
    expect(r.status).toBe('waiting_approval');
    expect(log).toEqual([]);
  });

  it('chạy thử: công cụ đọc vẫn chạy, gửi khách chỉ ghi lại, không thực thi', async () => {
    const log: string[] = [];
    const p = scripted(
      () => ({ role: 'assistant', content: '', toolCalls: [{ id: '1', name: 'search_products', arguments: {} }, { id: '2', name: 'send_payment_link', arguments: {} }] }),
      () => ({ role: 'assistant', content: 'Dạ em gửi link ạ' }),
    );
    const r = await runAgent(gw(p), registry(log), { runId: 'r6', tenantId, principal: agent, autonomy: 'auto', dryRun: true, systemPrompt: 's', messages: [{ role: 'user', content: 'mua' }] });
    expect(log).toEqual(['search']);
    expect(r.reply).toBe('Dạ em gửi link ạ');
    const sendStep = r.steps.find((s) => s.name === 'send_payment_link');
    expect(JSON.stringify(sendStep?.output)).toMatch(/Chạy thử/);
  });
});
