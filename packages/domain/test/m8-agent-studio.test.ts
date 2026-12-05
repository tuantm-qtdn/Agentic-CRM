import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createDb, migrate, seedDemo, withTenant, DEMO_TENANT_ID, type Db, type Tx } from '@crm/db';
import type { Actor } from '@crm/contracts';
import {
  agentBudget, agentStats, createKnowledge, decideApproval, deleteKnowledge, describeToolCall, expireApprovals, finishRun, getAiSettings, importKnowledgeFile, knowledgeFor,
  listApprovals, listKnowledge, monthStartVn, parseKnowledgeFile, rankKnowledge, requestApproval, searchRuns, startRun, tokenCost, updateAgentConfig, updateAiSettings, updateKnowledge,
} from '../src';

const url = process.env.TEST_DATABASE_URL;
const T = DEMO_TENANT_ID;

describe('M8: tách tệp và tìm kiến thức', () => {
  it('md tách theo tiêu đề, csv thành câu, đuôi lạ báo lỗi', () => {
    const md = parseKnowledgeFile('chinh-sach.md', '# Đổi trả\nĐổi trong 7 ngày.\n\n## Giao hàng\nGiao toàn quốc 2-4 ngày.');
    expect(md.map((d) => d.title)).toEqual(['Đổi trả', 'Giao hàng']);
    const csv = parseKnowledgeFile('bang_gia.csv', 'Sản phẩm,Giá\n"Kem, chống nắng",265000\nSữa rửa mặt,180000');
    expect(csv[0]!.title).toBe('bang gia');
    expect(csv[0]!.content).toBe('Sản phẩm: Kem, chống nắng; Giá: 265000\nSản phẩm: Sữa rửa mặt; Giá: 180000');
    expect(() => parseKnowledgeFile('a.pdf', 'x')).toThrow(/PDF hoặc Word/);
    expect(() => parseKnowledgeFile('a.txt', '   ')).toThrow(/trống/);
  });

  it('xếp hạng theo câu hỏi không dấu; không khớp thì lấy FAQ trước; giữ trong ngân sách ký tự', () => {
    const docs = [
      { id: '1', title: 'Giao hàng', content: 'Giao toàn quốc trong 2-4 ngày, nội thành 24h.', kind: 'policy' },
      { id: '2', title: 'Đổi trả', content: 'Đổi trả trong 7 ngày nếu còn tem mác.', kind: 'policy' },
      { id: '3', title: 'Hỏi đáp chung', content: 'Shop mở cửa 8h-21h.', kind: 'faq' },
    ];
    expect(rankKnowledge(docs, 'doi tra may ngay vay shop')[0]!.title).toBe('Đổi trả');
    expect(rankKnowledge(docs, 'xin chào')[0]!.kind).toBe('faq');
    const big = [{ id: '9', title: 'Dài', content: 'a '.repeat(5000), kind: 'other' }];
    expect(rankKnowledge(big, 'a', 500)[0]!.text.length).toBeLessThanOrEqual(500);
  });

  it('chi phí, đầu tháng giờ Việt Nam, mô tả yêu cầu duyệt', () => {
    expect(tokenCost({ priceInPer1M: 4000, priceOutPer1M: 16000 }, 1_000_000, 500_000)).toBe(12000);
    expect(monthStartVn(new Date('2026-11-30T18:00:00Z')).toISOString()).toBe('2026-11-30T17:00:00.000Z');
    expect(describeToolCall('create_order', { items: [{ productId: 'p1', quantity: 2 }], recipientName: 'Hằng', cod: true }, { p1: 'Kem chống nắng' }))
      .toBe('Tạo đơn nháp: 2 x Kem chống nắng; người nhận Hằng; thu tiền khi nhận');
  });
});

describe.skipIf(!url)('M8 Agent Studio: kiến thức, duyệt, hạn mức, thống kê (cần TEST_DATABASE_URL)', () => {
  let db: Db;
  const run = randomUUID().slice(0, 6);
  const u1 = randomUUID();
  const A: Actor = { type: 'user', id: u1 };
  const tx = <R>(fn: (t: Tx) => Promise<R>) => withTenant(db, T, fn);

  beforeAll(async () => {
    db = createDb({ connectionString: url, max: 3 });
    await migrate(db);
    await seedDemo(db);
    await tx((t) => t.insertInto('users').values({ tenant_id: T, id: u1, email: `${u1}@m8.test`, full_name: `Duyệt ${run}`, role: 'manager', branch_id: null, external_id: null, status: 'active' }).execute());
  });
  afterAll(async () => { await db?.destroy(); });

  it('kho kiến thức: thêm, tải tệp, tắt thì agent không đọc, xóa', async () => {
    const doc = await tx((t) => createKnowledge(t, T, { title: `Bảo hành ${run}`, content: `Bảo hành máy ${run} 12 tháng tại cửa hàng.`, kind: 'policy' }, A));
    const imp = await tx((t) => importKnowledgeFile(t, T, { fileName: `faq-${run}.md`, text: `# Mở cửa ${run}\nMở cửa 8h đến 21h.\n# Ship ${run}\nPhí ship 30k.`, kind: 'faq' }, A));
    expect(imp.created).toBe(2);
    expect((await tx((t) => listKnowledge(t, { q: run }))).length).toBe(3);
    expect((await tx((t) => knowledgeFor(t, `bao hanh ${run}`)))[0]).toContain('12 tháng');
    await tx((t) => updateKnowledge(t, T, doc.id, { enabled: false }, A));
    expect((await tx((t) => knowledgeFor(t, `bao hanh ${run}`))).join('\n')).not.toContain('12 tháng');
    await tx((t) => deleteKnowledge(t, T, doc.id, A));
    expect((await tx((t) => listKnowledge(t, { q: `Bảo hành ${run}` }))).length).toBe(0);
  });

  it('yêu cầu duyệt có mô tả, sửa tham số rồi duyệt; không cho thêm trường; quá hạn thì hết hạn', async () => {
    const r1 = await tx((t) => startRun(t, T, 'sales_chat', 'message.received', { conversationId: randomUUID() }));
    const a1 = await tx((t) => requestApproval(t, T, r1.id, { tool: 'create_payment_link', args: { orderCode: 'DH9', note: 'gấp' }, risk: 'send', agentKey: 'sales_chat' }));
    expect(a1.summary).toBe('Gửi link thanh toán: đơn DH9; ghi chú gấp');
    expect(a1.due_at).toBeTruthy();
    await expect(tx((t) => decideApproval(t, T, a1.id, true, A, { role: 'owner', editedArgs: { amount: 1 } }))).rejects.toThrow(/thêm trường mới/);
    const d1 = await tx((t) => decideApproval(t, T, a1.id, true, A, { role: 'owner', editedArgs: { orderCode: 'DH9', note: 'giao chiều' } }));
    expect(d1.edited_args).toEqual({ orderCode: 'DH9', note: 'giao chiều' });
    expect(d1.summary).toContain('giao chiều');
    const decided = await tx((t) => listApprovals(t, { status: 'decided', agentKey: 'sales_chat' }));
    expect(decided.find((x) => x.id === a1.id)?.decided_by_name).toBe(`Duyệt ${run}`);

    const r2 = await tx((t) => startRun(t, T, 'sales_chat', 'message.received', {}));
    await tx((t) => t.updateTable('agent_runs').set({ status: 'waiting_approval' }).where('id', '=', r2.id).execute());
    const a2 = await tx((t) => requestApproval(t, T, r2.id, { tool: 'create_order', args: {}, risk: 'write', agentKey: 'sales_chat' }));
    expect(await tx((t) => expireApprovals(t, new Date(Date.now() + 25 * 3600_000)))).toBeGreaterThanOrEqual(1);
    await expect(tx((t) => decideApproval(t, T, a2.id, true, A, { role: 'owner' }))).rejects.toThrow(/hết hạn/);
    expect((await tx((t) => t.selectFrom('agent_runs').select('status').where('id', '=', r2.id).executeTakeFirstOrThrow())).status).toBe('handed_off');
  });

  it('hạn mức token tháng của agent và cửa hàng; thống kê, chi phí theo đơn giá', async () => {
    const key = `test_${run}`;
    await tx((t) => t.insertInto('agent_configs').values({ tenant_id: T, id: randomUUID(), agent_key: key }).execute());
    const r = await tx((t) => startRun(t, T, key, 'studio.test', {}));
    await tx((t) => finishRun(t, T, r.id, { status: 'completed', output: {}, tokensIn: 3000, tokensOut: 1000, provider: 'mock', steps: [] }));
    expect((await tx((t) => agentBudget(t, key))).over).toBeNull();
    await tx((t) => updateAgentConfig(t, T, key, { monthlyTokenLimit: 4000, goal: 'Chốt đơn', toolRules: { create_order: 'approve' } }, A));
    expect((await tx((t) => agentBudget(t, key))).over).toMatch(/hết hạn mức 4\.000 token/);

    const before = await tx((t) => getAiSettings(t));
    await tx((t) => updateAiSettings(t, T, { priceInPer1M: 10000, priceOutPer1M: 20000 }, A));
    const runs = await tx((t) => searchRuns(t, { agentKey: key }));
    expect(runs[0]!.cost).toBe(50);
    const stats = await tx((t) => agentStats(t, { days: 7 }));
    const row = stats.agents.find((a) => a.agentKey === key)!;
    expect(row).toMatchObject({ runs: 1, completed: 1, tokensIn: 3000, tokensOut: 1000, cost: 50 });
    await tx((t) => updateAiSettings(t, T, before, A));
  });
});
