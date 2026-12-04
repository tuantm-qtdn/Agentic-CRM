import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, migrate, newId, seedDemo, withSystem, withTenant, type Db } from '@crm/db';
import type { Actor } from '@crm/contracts';
import {
  captureLead, convertLeadToDeal, createContact, CreateContactInput, createDeal, leadAiContext, listPipelines, listReasons, loseDeal, parseLeadScore,
  quickOrderFromLead, salesReport, scoreLead, setDealItems, setLeadStatus, signupTenant, updateDeal, winDeal,
} from '../src';

const url = process.env.TEST_DATABASE_URL;

describe('M3: đọc kết quả A2 (không cần DB)', () => {
  it('lấy JSON trong câu trả lời, giới hạn ±20, sai định dạng thì bỏ qua', () => {
    expect(parseLeadScore('Kết quả: {"delta": 12, "reason": "Khách hỏi giá và số lượng"}')).toEqual({ delta: 12, reason: 'Khách hỏi giá và số lượng' });
    expect(parseLeadScore('{"delta": 55, "reason": "Rất nóng"}')?.delta).toBe(20);
    expect(parseLeadScore('{"delta": -40.6, "reason": "Spam"}')?.delta).toBe(-20);
    expect(parseLeadScore('không có json')).toBeNull();
    expect(parseLeadScore('{"delta": "x", "reason": "a"}')).toBeNull();
    expect(parseLeadScore('{"delta": 5}')).toBeNull();
  });
});

describe.skipIf(!url)('M3: A2 chấm điểm và báo cáo bán hàng (cần TEST_DATABASE_URL)', () => {
  let db: Db;
  let tenantId: string;
  let owner: Actor;
  let productId: string;
  const suffix = Date.now().toString(36);
  const run = <T>(fn: Parameters<typeof withTenant<T>>[2]) => withTenant(db, tenantId, fn);
  const contact = (name: string, phone?: string) => run((tx) => createContact(tx, tenantId, CreateContactInput.parse({ fullName: `${name} ${suffix}`, phone }), owner));
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' });

  beforeAll(async () => {
    db = createDb({ connectionString: url, max: 3 });
    await migrate(db);
    await seedDemo(db);
    const r = await withSystem(db, (tx) => signupTenant(tx, { name: `Shop BC ${suffix}`, ownerEmail: `chu.${suffix}@bc.vn`, ownerName: 'Chủ BC' }));
    tenantId = r.tenant.id;
    owner = { type: 'user', id: r.owner!.id };
    productId = newId();
    await run((tx) => tx.insertInto('products').values({ tenant_id: tenantId, id: productId, sku: `P-${suffix}`, name: 'Áo', price_vnd: 200_000, stock: 100 }).execute());
  });
  afterAll(async () => { await db?.destroy(); });

  it('A2 cộng hoặc trừ tối đa 20 trên điểm quy tắc, lý do hiện trong bảng điểm; chấm lại phải cách 10 phút', async () => {
    const c = await contact('A2', `09${String(Date.now()).slice(-8)}`);
    const { lead } = await run((tx) => captureLead(tx, tenantId, { contactId: c.id, source: 'zalo', need: 'Cần 50 áo đồng phục giao trước Tết' }, owner));
    const base = lead.score as number;
    await expect(run((tx) => scoreLead(tx, lead.id, 25, 'quá'))).rejects.toThrow(/tối đa 20/);
    const r = await run((tx) => scoreLead(tx, lead.id, 12, 'Khách hỏi số lượng và hạn giao', { tenantId, actor: { type: 'agent', id: 'lead_nurture' } }));
    expect(r.score).toBe(base + 12);
    expect(r.parts).toContainEqual({ label: 'AI: Khách hỏi số lượng và hạn giao', points: 12 });
    // Vừa chấm thì chưa chấm lại; 11 phút sau thì được
    expect(await run((tx) => leadAiContext(tx, lead.id))).toBeNull();
    const later = await run((tx) => leadAiContext(tx, lead.id, new Date(Date.now() + 11 * 60_000)));
    expect(later?.facts).toContain('Nguồn: Zalo');
    expect(later?.facts.join(' ')).toContain('50 áo');
    const audit = await run((tx) => tx.selectFrom('audit_logs').select(['action', 'actor_type']).where('entity_id', '=', lead.id).where('action', '=', 'lead.ai_score').executeTakeFirst());
    expect(audit?.actor_type).toBe('agent');
  });

  it('báo cáo: phễu, tỷ lệ thắng theo nguồn và người, lý do thua, dự báo, tốc độ', async () => {
    const [pipeline] = await run((tx) => listPipelines(tx));
    // Lead 1 (giới thiệu) → cơ hội → thắng 400.000
    const c1 = await contact('BC1');
    const l1 = (await run((tx) => captureLead(tx, tenantId, { contactId: c1.id, source: 'referral', ownerId: owner.id }, owner))).lead;
    const { deal: d1 } = await run((tx) => convertLeadToDeal(tx, tenantId, l1.id, { pipelineId: pipeline!.id }, owner));
    await run((tx) => setDealItems(tx, tenantId, d1.id, { items: [{ productId, quantity: 2 }] }, owner));
    await run((tx) => winDeal(tx, tenantId, d1.id, owner));
    // Lead 2 (giới thiệu) → tạo đơn ngay (tính là thắng)
    const c2 = await contact('BC2');
    const l2 = (await run((tx) => captureLead(tx, tenantId, { contactId: c2.id, source: 'referral', ownerId: owner.id }, owner))).lead;
    await run((tx) => quickOrderFromLead(tx, tenantId, l2.id, { items: [{ productId, quantity: 1 }] }, owner));
    // Lead 3 (Zalo) không phù hợp
    const c3 = await contact('BC3');
    const l3 = (await run((tx) => captureLead(tx, tenantId, { contactId: c3.id, source: 'zalo', ownerId: owner.id }, owner))).lead;
    const [reason] = await run((tx) => listReasons(tx, 'lead_disqualified'));
    await run((tx) => setLeadStatus(tx, tenantId, l3.id, { status: 'disqualified', reasonId: reason!.id }, owner));
    // Cơ hội thua vì giá, và một cơ hội đang mở dự kiến chốt tháng này
    const d2 = await run((tx) => createDeal(tx, tenantId, { title: 'Thua', contactId: c3.id, pipelineId: pipeline!.id, amountVnd: 1_000_000 }, owner));
    const lostReasons = await run((tx) => listReasons(tx, 'deal_lost'));
    await run((tx) => loseDeal(tx, tenantId, d2.id, { reasonId: lostReasons[0]!.id }, owner));
    const d3 = await run((tx) => createDeal(tx, tenantId, { title: 'Đang mở', contactId: c3.id, pipelineId: pipeline!.id, amountVnd: 2_000_000 }, owner));
    await run((tx) => updateDeal(tx, tenantId, d3.id, { expectedCloseDate: today }, owner));

    const r = await run((tx) => salesReport(tx, { from: today, to: today }));
    // Gồm cả lead Zalo của test A2 phía trên (tạo cùng ngày)
    expect(r.funnel).toMatchObject({ leads: 4, converted: 2, won: 2, disqualified: 1, winRate: 50 });
    const referral = r.bySource.find((s) => s.source === 'referral')!;
    expect(referral).toMatchObject({ label: 'giới thiệu', leads: 2, converted: 2, won: 2, wonAmount: 400_000, winRate: 100 });
    expect(r.bySource.find((s) => s.source === 'zalo')).toMatchObject({ leads: 2, won: 0, winRate: 0 });
    expect(r.deals).toMatchObject({ created: 3, won: 1, lost: 1, winRate: 50, wonAmount: 400_000 });
    expect(r.byOwner[0]).toMatchObject({ ownerName: 'Chủ BC', won: 1, lost: 1, winRate: 50 });
    expect(r.lostReasons).toEqual([{ label: 'Giá cao', count: 1, amount: 1_000_000 }]);
    const month = r.forecast.find((f) => f.month === today.slice(0, 7))!;
    // Đang mở ở giai đoạn đầu (10%): 2.000.000 → dự báo 200.000
    expect(month).toMatchObject({ count: 1, amount: 2_000_000, weighted: 200_000 });
    expect(r.velocity.map((v) => v.stage)).toContain('Mới');
    await expect(run((tx) => salesReport(tx, { from: today, to: '2000-01-01' }))).rejects.toThrow(/trước ngày kết thúc/);
  });
});
