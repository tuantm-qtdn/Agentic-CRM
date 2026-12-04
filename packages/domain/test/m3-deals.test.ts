import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, migrate, newId, seedDemo, withSystem, withTenant, type Db } from '@crm/db';
import type { Actor } from '@crm/contracts';
import {
  createContact, CreateContactInput, createDeal, deletePipeline, getDeal, listPipelines, listReasons, loseDeal, moveDealStage, orderFromDeal, pipelineBoard,
  PipelineInput, reopenDeal, savePipeline, setDealItems, signupTenant, updateDeal, updateSalesSettings, winDeal,
} from '../src';

const url = process.env.TEST_DATABASE_URL;

describe('M3: pipeline và giai đoạn (không cần DB)', () => {
  it('pipeline cần đúng một Thắng, một Thua và ít nhất một giai đoạn đang xử lý; tên không trùng', () => {
    const ok = { name: 'B2B', stages: [{ name: 'Mới', probability: 10 }, { name: 'Thắng', probability: 100, kind: 'won' }, { name: 'Thua', probability: 0, kind: 'lost' }] };
    expect(PipelineInput.safeParse(ok).success).toBe(true);
    expect(PipelineInput.safeParse({ ...ok, stages: ok.stages.filter((s) => s.kind !== 'won').concat({ name: 'X', probability: 1 }) }).success).toBe(false);
    expect(PipelineInput.safeParse({ ...ok, stages: [...ok.stages, { name: 'mới', probability: 20 }] }).success).toBe(false);
  });
});

describe.skipIf(!url)('M3: cơ hội (cần TEST_DATABASE_URL)', () => {
  let db: Db;
  let tenantId: string;
  let owner: Actor;
  let pipelineId: string;
  let contactId: string;
  let products: { id: string; price: number }[] = [];
  const suffix = Date.now().toString(36);
  const run = <T>(fn: Parameters<typeof withTenant<T>>[2]) => withTenant(db, tenantId, fn);
  const stageByName = async (name: string) => (await run((tx) => listPipelines(tx))).find((p) => p.id === pipelineId)!.stages.find((s) => s.name === name)!;

  beforeAll(async () => {
    db = createDb({ connectionString: url, max: 3 });
    await migrate(db);
    await seedDemo(db);
    const r = await withSystem(db, (tx) => signupTenant(tx, { name: `Shop Deal ${suffix}`, ownerEmail: `chu.${suffix}@deal.vn`, ownerName: 'Chủ Deal' }));
    tenantId = r.tenant.id;
    owner = { type: 'user', id: r.owner!.id };
    await run(async (tx) => {
      for (const [sku, price] of [['A', 1_000_000], ['B', 250_000]] as const) {
        const id = newId();
        await tx.insertInto('products').values({ tenant_id: tenantId, id, sku: `${sku}-${suffix}`, name: `Sản phẩm ${sku}`, price_vnd: price, stock: 100 }).execute();
        products.push({ id, price });
      }
    });
    contactId = (await run((tx) => createContact(tx, tenantId, CreateContactInput.parse({ fullName: `Khách deal ${suffix}` }), owner))).id;
    pipelineId = (await run((tx) => listPipelines(tx)))[0]!.id;
  });
  afterAll(async () => { await db?.destroy(); });

  it('cửa hàng mới có pipeline mặc định 6 giai đoạn có xác suất (Q5)', async () => {
    const [p] = await run((tx) => listPipelines(tx));
    expect(p!.stages.map((s) => [s.name, s.probability, s.kind])).toEqual([
      ['Mới', 10, 'open'], ['Đã tư vấn', 30, 'open'], ['Đã báo giá', 50, 'open'], ['Đàm phán', 70, 'open'], ['Thắng', 100, 'won'], ['Thua', 0, 'lost'],
    ]);
  });

  it('sản phẩm trong cơ hội lấy giá từ danh mục, chiết khấu trong giới hạn; giá trị tính lại (L01)', async () => {
    const deal = await run((tx) => createDeal(tx, tenantId, { title: 'Đơn đồng phục', contactId, pipelineId, amountVnd: 5 }, owner));
    // Nhân viên chỉ được chiết khấu tối đa 20% (mặc định)
    await expect(run((tx) => setDealItems(tx, tenantId, deal.id, { items: [{ productId: products[0]!.id, quantity: 1, discountPct: 30 }] }, owner))).rejects.toThrow(/tối đa 20%/);
    const d = await run((tx) => setDealItems(tx, tenantId, deal.id, { items: [{ productId: products[0]!.id, quantity: 2, discountPct: 10 }, { productId: products[1]!.id, quantity: 4, discountPct: 0 }] }, owner));
    // 2 x 1.000.000 x 90% + 4 x 250.000 = 2.800.000
    expect(Number(d.amount_vnd)).toBe(2_800_000);
    expect(d.items.map((i) => Number(i.unit_price_vnd))).toEqual([1_000_000, 250_000]);
    // Người có quyền cài đặt không bị giới hạn
    const d2 = await run((tx) => setDealItems(tx, tenantId, deal.id, { items: [{ productId: products[0]!.id, quantity: 1, discountPct: 50 }] }, owner, { unlimitedDiscount: true }));
    expect(Number(d2.amount_vnd)).toBe(500_000);
    // Có sản phẩm thì không sửa tay giá trị
    await expect(run((tx) => updateDeal(tx, tenantId, deal.id, { amountVnd: 1 }, owner))).rejects.toThrow(/tính từ sản phẩm/);
  });

  it('đổi giai đoạn ghi lịch sử (L06); thua bắt lý do (L03); đã chốt không kéo lùi, chỉ mở lại (L04)', async () => {
    const deal = await run((tx) => createDeal(tx, tenantId, { title: 'Báo giá B2B', contactId, pipelineId, amountVnd: 10_000_000 }, owner));
    const quoted = await stageByName('Đã báo giá');
    const lost = await stageByName('Thua');
    let d = await run((tx) => moveDealStage(tx, tenantId, deal.id, { stageId: quoted.id }, owner));
    expect(d.stage?.name).toBe('Đã báo giá');
    expect(d.weighted_vnd).toBe(5_000_000);
    expect(d.history.map((h) => h.to_name)).toEqual(['Đã báo giá', 'Mới']);
    await expect(run((tx) => moveDealStage(tx, tenantId, deal.id, { stageId: lost.id }, owner))).rejects.toThrow(/lý do thua/);
    const reasons = await run((tx) => listReasons(tx, 'deal_lost'));
    const other = reasons.find((r) => r.needs_note)!;
    await expect(run((tx) => loseDeal(tx, tenantId, deal.id, { reasonId: other.id }, owner))).rejects.toThrow(/ghi chú/);
    d = await run((tx) => loseDeal(tx, tenantId, deal.id, { reasonId: reasons[0]!.id }, owner));
    expect(d.status).toBe('lost');
    expect(d.lost_reason_label).toBe('Giá cao');
    expect(d.closed_at).toBeTruthy();
    // L04: không kéo lùi
    await expect(run((tx) => moveDealStage(tx, tenantId, deal.id, { stageId: quoted.id }, owner))).rejects.toThrow(/Mở lại/);
    d = await run((tx) => reopenDeal(tx, tenantId, deal.id, owner));
    expect(d.status).toBe('open');
    expect(d.stage?.name).toBe('Đã báo giá');
    expect(d.lost_reason_id).toBeNull();
    const audit = await run((tx) => tx.selectFrom('audit_logs').select('action').where('entity_id', '=', deal.id).execute());
    expect(audit.map((a) => a.action)).toEqual(expect.arrayContaining(['deal.create', 'deal.lost', 'deal.reopen']));
    const events = await run((tx) => tx.selectFrom('outbox').select('topic').where(sqlJsonDeal(deal.id)).execute());
    expect(events.map((e) => e.topic)).toEqual(expect.arrayContaining(['sales.deal.created.v1', 'sales.deal.stage_changed.v1', 'sales.deal.closed.v1']));
  });

  it('thắng rồi tạo đơn từ sản phẩm; đã có đơn thì không mở lại', async () => {
    const deal = await run((tx) => createDeal(tx, tenantId, { title: 'Thắng nhanh', contactId, pipelineId }, owner));
    await expect(run((tx) => orderFromDeal(tx, tenantId, deal.id, owner))).rejects.toThrow(/đã thắng/);
    await run((tx) => setDealItems(tx, tenantId, deal.id, { items: [{ productId: products[1]!.id, quantity: 3 }] }, owner));
    await run((tx) => winDeal(tx, tenantId, deal.id, owner));
    const r = await run((tx) => orderFromDeal(tx, tenantId, deal.id, owner));
    expect(r.order.totalVnd).toBe(750_000);
    expect(r.deal.order?.code).toBe(r.order.code);
    await expect(run((tx) => reopenDeal(tx, tenantId, deal.id, owner))).rejects.toThrow(/đã tạo đơn/);
  });

  it('Kanban: tổng tiền, tổng có trọng số, thẻ nằm yên quá hạn (LP-09)', async () => {
    const deal = await run((tx) => createDeal(tx, tenantId, { title: 'Nằm yên', contactId, pipelineId, amountVnd: 2_000_000 }, owner));
    await run((tx) => tx.updateTable('deals').set({ stage_changed_at: new Date(Date.now() - 8 * 86_400_000) }).where('id', '=', deal.id).execute());
    const b = await run((tx) => pipelineBoard(tx, pipelineId, {}));
    const first = b.stages[0]!;
    const card = first.deals.find((d) => d.id === deal.id)!;
    expect(card.rotting).toBe(true);
    expect(card.days_in_stage).toBe(8);
    expect(first.amount_vnd).toBe(first.deals.reduce((a, d) => a + Number(d.amount_vnd), 0));
    expect(first.weighted_vnd).toBe(Math.round(first.amount_vnd * 0.1));
    expect(b.totals.open_amount_vnd).toBe(b.stages.filter((s) => s.kind === 'open').reduce((a, s) => a + s.amount_vnd, 0));
    const filtered = await run((tx) => pipelineBoard(tx, pipelineId, { q: 'Nằm yên' }));
    expect(filtered.stages.flatMap((s) => s.deals).map((d) => d.title)).toEqual(['Nằm yên']);
  });

  it('sửa pipeline: giai đoạn còn cơ hội không xóa được; thêm pipeline theo giới hạn gói; pipeline có cơ hội không xóa', async () => {
    const [p] = await run((tx) => listPipelines(tx));
    const stages = p!.stages.map((s) => ({ id: s.id, name: s.name, probability: s.probability, kind: s.kind, rotDays: s.rot_days }));
    await expect(run((tx) => savePipeline(tx, tenantId, p!.id, { name: p!.name, active: true, stages: stages.filter((s) => s.name !== 'Mới') }, owner))).rejects.toThrow(/còn \d+ cơ hội/);
    const renamed = await run((tx) => savePipeline(tx, tenantId, p!.id, { name: 'Bán lẻ', active: true, stages: stages.map((s) => s.name === 'Đàm phán' ? { ...s, probability: 80 } : s) }, owner));
    expect(renamed.name).toBe('Bán lẻ');
    expect(renamed.stages.find((s) => s.name === 'Đàm phán')!.probability).toBe(80);

    await withSystem(db, (tx) => tx.updateTable('tenants').set({ pipeline_max: 2 }).where('id', '=', tenantId).execute());
    const b2b = await run((tx) => savePipeline(tx, tenantId, null, { name: 'Dự án B2B', active: true, stages: [{ name: 'Khảo sát', probability: 20, kind: 'open' }, { name: 'Thắng', probability: 100, kind: 'won' }, { name: 'Thua', probability: 0, kind: 'lost' }] }, owner));
    expect(b2b.stages.map((s) => s.name)).toEqual(['Khảo sát', 'Thắng', 'Thua']);
    await expect(run((tx) => savePipeline(tx, tenantId, null, { name: 'Thứ ba', active: true, stages: [{ name: 'A', probability: 20, kind: 'open' }, { name: 'Thắng', probability: 100, kind: 'won' }, { name: 'Thua', probability: 0, kind: 'lost' }] }, owner))).rejects.toThrow(/tối đa 2 pipeline/);
    await expect(run((tx) => deletePipeline(tx, tenantId, p!.id, owner))).rejects.toThrow(/chỉ ẩn/);
    await run((tx) => deletePipeline(tx, tenantId, b2b.id, owner));
    expect((await run((tx) => listPipelines(tx, true))).map((x) => x.name)).toEqual(['Bán lẻ']);
  });

  it('phạm vi dữ liệu: sale chỉ thấy cơ hội mình phụ trách (L02)', async () => {
    const saleId = newId();
    await run((tx) => tx.insertInto('users').values({ tenant_id: tenantId, id: saleId, email: `sale.${suffix}@deal.vn`, full_name: 'Sale Deal', role: 'sales', branch_id: null, external_id: null, status: 'active' }).execute());
    const mine = await run((tx) => createDeal(tx, tenantId, { title: 'Của sale', contactId, pipelineId }, { type: 'user', id: saleId } as Actor));
    const access = { scope: 'own' as const, userId: saleId };
    const b = await run((tx) => pipelineBoard(tx, pipelineId, {}, access));
    expect(b.stages.flatMap((s) => s.deals).map((d) => d.id)).toEqual([mine.id]);
    const others = b.stages.flatMap((s) => s.deals).length;
    expect(others).toBe(1);
    await expect(run(async (tx) => getDeal(tx, (await tx.selectFrom('deals').select('id').where('title', '=', 'Nằm yên').executeTakeFirstOrThrow()).id, access))).rejects.toThrow(/cơ hội/);
    await run((tx) => updateSalesSettings(tx, tenantId, { deals: { maxDiscountPct: 5 } }, owner));
    await expect(run((tx) => setDealItems(tx, tenantId, mine.id, { items: [{ productId: products[0]!.id, quantity: 1, discountPct: 6 }] }, owner, { access }))).rejects.toThrow(/tối đa 5%/);
  });
});

/** Sự kiện outbox của một cơ hội (payload chứa dealId). */
function sqlJsonDeal(dealId: string) {
  return (eb: any) => eb(eb.ref('payload'), '@>', JSON.stringify({ data: { dealId } }));
}
