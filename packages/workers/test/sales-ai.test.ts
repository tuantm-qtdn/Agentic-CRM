import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, migrate, newId, withSystem, withTenant, type Db } from '@crm/db';
import type { Actor } from '@crm/contracts';
import { QUOTE_DRAFT_MARKER, quoteDraftPrompt } from '@crm/agent-core';
import {
  collectionReminders, confirmOrder, createContact, CreateContactInput, createOrder, createProduct, createQuote, parseQuoteDraft, quoteFromDraft, sendQuote, shipOrder, signupTenant,
  loadSampleData, updateCommerceSettings,
} from '@crm/domain';
import { createDefaultRegistry } from '@crm/integrations';
import { createLogger } from '@crm/observability';
import { buildSalesTools, quoteDraftDemo, sweepCollections } from '../src';

const url = process.env.TEST_DATABASE_URL;
const demo = (text: string) => parseQuoteDraft(quoteDraftDemo({ tenantId: 't', task: 'extract', messages: [{ role: 'system', content: quoteDraftPrompt() }, { role: 'user', content: text }] }).content);

describe('A4: trích báo giá từ câu lệnh (không cần DB)', () => {
  it('prompt có dấu nhận biết; JSON hợp lệ được nhận, giá LLM đưa vào bị bỏ, câu trả lời lạc đề thì null', () => {
    expect(quoteDraftPrompt().startsWith(QUOTE_DRAFT_MARKER)).toBe(true);
    const d = parseQuoteDraft('Đây ạ: {"customer":"chị Lan","phone":null,"items":[{"name":"kem","quantity":"2","priceVnd":1}],"discountVnd":"50000","validDays":null}');
    expect(d).toMatchObject({ customer: 'chị Lan', items: [{ name: 'kem', quantity: 2 }], discountVnd: 50_000 });
    expect(JSON.stringify(d)).not.toContain('priceVnd');
    expect(parseQuoteDraft('Dạ em chưa hiểu ạ')).toBeNull();
    expect(parseQuoteDraft('{"items":[]}')).toBeNull();
  });

  it('L5: số thập phân dấu phẩy, đơn vị md, số lượng đứng sau tên; câu lệnh nội thất 3 dòng và giảm 5%', () => {
    expect(demo('báo giá cho anh Hùng 0912345678: tủ bếp dưới 3,25 md, mặt đá 3,25 md, 1 máy hút mùi, giảm 5%')).toMatchObject({
      customer: 'anh Hùng', phone: '0912345678',
      items: [{ name: 'tủ bếp dưới', quantity: 3.25, discountPct: 5 }, { name: 'mặt đá', quantity: 3.25, discountPct: 5 }, { name: 'máy hút mùi', quantity: 1, discountPct: 5 }],
    });
    expect(demo('báo giá cho chị Hoa: 2,5 mét dài tủ áo, sàn gỗ 12 m2, 1 bộ bàn ăn 6 ghế')!.items).toMatchObject([
      { name: 'tủ áo', quantity: 2.5 }, { name: 'sàn gỗ', quantity: 12 }, { name: 'bàn ăn 6 ghế', quantity: 1 },
    ]);
    expect(quoteDraftPrompt()).toContain('dấu phẩy là dấu thập phân');
    expect(demo('Báo giá tủ bếp dưới 3,25 md, 1 máy hút mùi')!.items.map((i) => i.name)).toEqual(['tủ bếp dưới', 'máy hút mùi']);
    expect(demo('bao gia cho chi Lan 0912345678, 2 kem chong nang')).toMatchObject({ phone: '0912345678', items: [{ name: 'kem chong nang', quantity: 2 }] });
  });

  it('kịch bản giả lập giữ token SĐT đã che (gateway khôi phục sau)', () => {
    expect(demo('báo giá cho chị Mai <PHONE_1>: 1 máy lọc nước')).toMatchObject({ customer: 'chị Mai', phone: '<PHONE_1>', items: [{ name: 'máy lọc nước', quantity: 1 }] });
  });

  it('kịch bản giả lập tách được khách, SĐT, sản phẩm, số lượng, chiết khấu, hiệu lực', () => {
    expect(demo('báo giá cho chị Lan 0912345678: 2 kem chống nắng, 1 sữa rửa mặt, giảm 10%, hiệu lực 7 ngày')).toMatchObject({
      customer: 'chị Lan', phone: '0912345678', validDays: 7,
      items: [{ name: 'kem chống nắng', quantity: 2, discountPct: 10 }, { name: 'sữa rửa mặt', quantity: 1, discountPct: 10 }],
    });
    expect(demo('báo giá cho anh Minh: 3 nồi cơm điện và 1 ấm siêu tốc, giam 50k')).toMatchObject({
      customer: 'anh Minh', discountVnd: 50_000, items: [{ name: 'nồi cơm điện', quantity: 3 }, { name: 'ấm siêu tốc', quantity: 1 }],
    });
  });
});

describe.skipIf(!url)('A1, A3, A4 trên dữ liệu thật (cần TEST_DATABASE_URL)', () => {
  let db: Db;
  let tenantId: string;
  let owner: Actor;
  let branch: string;
  let contactId: string;
  let codContact: string;
  let kem: string;
  let sua: string;
  const suffix = Date.now().toString(36);
  const run = <T>(fn: Parameters<typeof withTenant<T>>[2]) => withTenant(db, tenantId, fn);
  const log = createLogger('test', 'silent');

  beforeAll(async () => {
    db = createDb({ connectionString: url, max: 3 });
    await migrate(db);
    const r = await withSystem(db, (tx) => signupTenant(tx, { name: `Shop AI ${suffix}`, ownerEmail: `chu.${suffix}@ai.vn`, ownerName: 'Chủ AI' }));
    tenantId = r.tenant.id;
    owner = { type: 'user', id: r.owner!.id };
    branch = (await run((tx) => tx.selectFrom('branches').select('id').executeTakeFirstOrThrow())).id;
    contactId = (await run((tx) => createContact(tx, tenantId, CreateContactInput.parse({ fullName: `Chị Lan ${suffix}`, phone: '0912345678' }), owner))).id;
    codContact = (await run((tx) => createContact(tx, tenantId, CreateContactInput.parse({ fullName: `Anh Tùng ${suffix}`, phone: '0933333333' }), owner))).id;
    kem = (await run((tx) => createProduct(tx, tenantId, { sku: `KCN-${suffix}`, name: 'Kem chống nắng SPF50', priceVnd: 300_000, vatRate: 10, openingStock: 100 }, owner, { branchId: branch }))).id;
    sua = (await run((tx) => createProduct(tx, tenantId, { sku: `SRM-${suffix}`, name: 'Sữa rửa mặt dịu nhẹ', priceVnd: 150_000, vatRate: 10, openingStock: 100 }, owner, { branchId: branch }))).id;
    await run((tx) => tx.insertInto('integration_configs').values({ tenant_id: tenantId, id: newId(), kind: 'payment', adapter: 'mock', secret_ref: null }).execute());
  });
  afterAll(async () => { await db?.destroy(); });

  it('A3: nhắc thu tiền đơn nợ quá hạn và gọi lại báo giá sắp hết hạn; bỏ qua COD đang giao; quét lại không trùng; agent tắt thì không chạy', async () => {
    const old = new Date(Date.now() - 5 * 86_400_000);
    const debt = await run((tx) => createOrder(tx, tenantId, { contactId, items: [{ productId: kem, quantity: 2 }] }, owner, { branchId: branch }));
    const fresh = await run((tx) => createOrder(tx, tenantId, { contactId, items: [{ productId: kem, quantity: 1 }] }, owner, { branchId: branch }));
    const cod = await run((tx) => createOrder(tx, tenantId, { contactId: codContact, items: [{ productId: sua, quantity: 1 }], cod: true }, owner, { branchId: branch }));
    for (const o of [debt, fresh, cod]) await run((tx) => confirmOrder(tx, tenantId, o.id, owner));
    await run((tx) => shipOrder(tx, tenantId, cod.id, owner));
    await run((tx) => tx.updateTable('orders').set({ confirmed_at: old }).where('id', 'in', [debt.id, cod.id]).execute());
    const soon = await run((tx) => createQuote(tx, tenantId, { contactId, items: [{ productId: sua, quantity: 2 }], validUntil: new Date(Date.now() + 7 * 3600_000 + 86_400_000).toISOString().slice(0, 10) }, owner));
    const later = await run((tx) => createQuote(tx, tenantId, { contactId, items: [{ productId: sua, quantity: 1 }] }, owner));
    for (const q of [soon, later]) await run((tx) => sendQuote(tx, tenantId, q.id, owner));

    // Agent tắt (mặc định): không tạo việc
    expect(await sweepCollections(db, log)).toMatchObject({ debt: 0, quotes: 0 });
    expect(await run((tx) => tx.selectFrom('tasks').select('id').where('kind', 'is not', null).execute())).toHaveLength(0);

    await run((tx) => tx.updateTable('agent_configs').set({ autonomy: 'draft' }).where('agent_key', '=', 'collections').execute());
    await sweepCollections(db, log);
    const tasks = await run((tx) => tx.selectFrom('tasks').select(['kind', 'ref_type', 'ref_id', 'title', 'assignee_id', 'contact_id', 'created_by_type']).where('kind', 'is not', null).orderBy('kind').execute());
    expect(tasks.map((t) => [t.kind, t.ref_id])).toEqual([['debt_reminder', debt.id], ['quote_follow_up', soon.id]]);
    expect(tasks[0]).toMatchObject({ ref_type: 'order', assignee_id: owner.id, contact_id: contactId, created_by_type: 'agent' });
    expect(tasks[0]!.title).toContain(debt.code);
    expect(tasks[0]!.title).toContain('600.000đ');
    expect(tasks[1]!.title).toContain(soon.code);

    // Quét lại: không tạo trùng; lượt chạy agent chỉ ghi khi có việc mới
    expect(await run((tx) => collectionReminders(tx, tenantId))).toMatchObject({ debt: 0, quotes: 0 });
    const runs = await run((tx) => tx.selectFrom('agent_runs').select(['status', 'output']).where('agent_key', '=', 'collections').execute());
    expect(runs).toEqual([{ status: 'completed', output: { debt: 1, quotes: 1 } }]);

    // Cửa hàng đổi số ngày nhắc: đơn mới xác nhận hôm nay chưa đến hạn nhắc dù đặt 1 ngày
    await run((tx) => updateCommerceSettings(tx, tenantId, { debtReminderDays: 1 }, owner));
    expect(await run((tx) => collectionReminders(tx, tenantId))).toMatchObject({ debt: 0 });
    expect(await run((tx) => collectionReminders(tx, tenantId, new Date(Date.now() + 2 * 86_400_000)))).toMatchObject({ debt: 1 });
  });

  it('A4: tạo báo giá nháp từ câu lệnh, tìm khách theo SĐT, sản phẩm theo tên không dấu, giá theo danh mục, báo dòng không tìm thấy', async () => {
    const d = demo('bao gia cho chi Lan 0912345678: 2 kem chong nang, 1 sua rua mat, 1 may say toc, giam 10%');
    expect(d).not.toBeNull();
    const r = await run((tx) => quoteFromDraft(tx, tenantId, d!, owner, { branchId: branch }));
    expect(r.contact.id).toBe(contactId);
    expect(r.unmatched).toEqual(['may say toc']);
    expect(r.quote).toMatchObject({ status: 'draft', contact_id: contactId });
    expect(r.quote.items.map((i: any) => [i.product_id, i.quantity, Number(i.unit_price_vnd), Number(i.discount_pct)])).toEqual([[kem, 2, 300_000, 10], [sua, 1, 150_000, 10]]);
    expect(Number(r.quote.total_vnd)).toBe(675_000);

    // Không có khách nào khớp: báo rõ để nhân viên chọn khách
    await expect(run((tx) => quoteFromDraft(tx, tenantId, { customer: 'Ông Không Có', items: [{ name: 'kem', quantity: 1 }] } as any, owner))).rejects.toThrow(/Không tìm thấy khách/);
    // Không sản phẩm nào khớp: không tạo báo giá
    await expect(run((tx) => quoteFromDraft(tx, tenantId, { items: [{ name: 'tủ lạnh', quantity: 1 }] } as any, owner, { contactId }))).rejects.toThrow(/Không tìm thấy sản phẩm/);
    // Chiết khấu vượt hạn mức vẫn bị chặn như tạo tay
    await expect(run((tx) => quoteFromDraft(tx, tenantId, { items: [{ name: 'kem', quantity: 1, discountPct: 90 }] } as any, owner, { contactId }))).rejects.toThrow(/chiết khấu|Chiết khấu/);
  });

  it('L5: câu lệnh nội thất: số lẻ theo md, chọn đúng sản phẩm trùng nhiều từ nhất, dòng không khớp được liệt kê', async () => {
    await run((tx) => updateCommerceSettings(tx, tenantId, { quantityDecimals: { md: 2 } }, owner));
    const mk = (sku: string, name: string, unit: string, priceVnd: number) =>
      run((tx) => createProduct(tx, tenantId, { sku: `${sku}-${suffix}`, name, unit, priceVnd, vatRate: 10, trackStock: false }, owner, { branchId: branch }));
    const duoi = (await mk('TBD', 'Tủ bếp dưới MDF chống ẩm', 'md', 4_000_000)).id;
    await mk('TBT', 'Tủ bếp trên Acrylic bóng gương', 'md', 3_500_000);
    const da = (await mk('MDB', 'Mặt đá bếp granite', 'md', 2_000_000)).id;
    const hut = (await mk('MHM', 'Máy hút mùi âm tủ 70cm', 'cái', 6_000_000)).id;
    const d = demo('báo giá cho chị Lan 0912345678: tủ bếp dưới 3,25 md, mặt đá 3,25 md, 1 máy hút mùi, 2 ghế massage, giảm 5%');
    const r = await run((tx) => quoteFromDraft(tx, tenantId, d!, owner, { branchId: branch }));
    expect(r.quote.items.map((i: any) => [i.product_id, Number(i.quantity), Number(i.discount_pct)])).toEqual([[duoi, 3.25, 5], [da, 3.25, 5], [hut, 1, 5]]);
    // "ghế massage" không khớp quá nửa từ với sản phẩm nào: báo chưa tìm thấy thay vì khớp nhầm
    expect(r.unmatched).toEqual(['ghế massage']);
  });

  it('L5: đúng sản phẩm của gói nội thất (tủ bếp dưới và trên cùng có): đủ dòng, khớp nhiều sản phẩm thì báo chưa tìm thấy', async () => {
    const r = await withSystem(db, (tx) => signupTenant(tx, { name: `Nội thất ${suffix}`, ownerEmail: `nt.${suffix}@ai.vn`, ownerName: 'Chủ NT', industry: 'furniture' }));
    const t = r.tenant.id;
    const o: Actor = { type: 'user', id: r.owner!.id };
    const nt = <T>(fn: Parameters<typeof withTenant<T>>[2]) => withTenant(db, t, fn);
    await nt((tx) => loadSampleData(tx, t, o));
    const c = (await nt((tx) => tx.selectFrom('contacts').select('id').executeTakeFirstOrThrow())).id;
    const lines = async (text: string) => {
      const q = await nt((tx) => quoteFromDraft(tx, t, demo(text)!, o, { contactId: c }));
      return { lines: q.matched.map((m) => [m.name, m.quantity]), unmatched: q.unmatched };
    };
    const tu = 'Tủ bếp dưới MDF chống ẩm phủ Melamine', da = 'Mặt đá bếp granite', hut = 'Máy hút mùi âm tủ 70cm';
    // Đã chọn khách nên câu lệnh không có "báo giá cho ...:"
    expect(await lines('tủ bếp dưới 3,25 md, mặt đá 3,25 md, 1 máy hút mùi, giảm 5%')).toEqual({ lines: [[tu, 3.25], [da, 3.25], [hut, 1]], unmatched: [] });
    expect(await lines('tủ bếp dưới 3,25 mét dài, 1 máy hút mùi')).toEqual({ lines: [[tu, 3.25], [hut, 1]], unmatched: [] });
    expect(await lines('3,25 mét dài tủ bếp dưới, 1 máy hút mùi')).toEqual({ lines: [[tu, 3.25], [hut, 1]], unmatched: [] });
    expect(await lines('tủ bếp dưới MDF 3,25 mét dài')).toEqual({ lines: [[tu, 3.25]], unmatched: [] });
    // Mở đầu "Báo giá" không có dấu hai chấm: dòng đầu vẫn là sản phẩm
    expect(await lines('Báo giá tủ bếp dưới 3,25 md, mặt đá 3,25 md, 1 máy hút mùi, giảm 5%')).toEqual({ lines: [[tu, 3.25], [da, 3.25], [hut, 1]], unmatched: [] });
    // Dòng không có số lượng cũng không bị bỏ: không khớp thì nằm trong danh sách chưa tìm thấy
    expect(await lines('tủ bếp dưới 3,25 md, ghế massage toàn thân')).toEqual({ lines: [[tu, 3.25]], unmatched: ['ghế massage toàn thân'] });
    expect(await lines('tủ bếp 2 md, 1 máy hút mùi')).toEqual({ lines: [[hut, 1]], unmatched: ['tủ bếp (khớp nhiều sản phẩm)'] });
  }, 60_000);

  it('A1: tool xem đơn của khách, tạo đơn kèm giao hàng và bỏ chiết khấu LLM chèn vào, tạo link thanh toán đúng số còn nợ', async () => {
    const tools = buildSalesTools(db, createDefaultRegistry(), { conversationId: newId(), contactId: codContact });
    const ctx = { tenantId, principal: { tenantId, userId: 'sales_chat', role: 'agent' } as any, runId: newId() };
    const created = await tools.get('create_order')!.execute({
      items: [{ productId: sua, quantity: 2, discountPct: 50 }], recipientName: 'Anh Tùng', recipientPhone: '0933333333', shipAddress: '12 Lê Lợi, Huế', cod: true,
    } as any, ctx) as { orderCode: string; totalVnd: number };
    expect(created.totalVnd).toBe(300_000);
    const o = await run((tx) => tx.selectFrom('orders').selectAll().where('code', '=', created.orderCode).executeTakeFirstOrThrow());
    expect(o).toMatchObject({ source: 'chat', recipient_name: 'Anh Tùng', ship_address: '12 Lê Lợi, Huế', cod: true, status: 'draft' });

    const mine = await tools.get('get_my_orders')!.execute({}, ctx) as any[];
    expect(mine[0]).toMatchObject({ orderCode: created.orderCode, status: 'chờ xác nhận', paymentStatus: 'chưa thanh toán', dueVnd: 300_000 });
    expect(mine.some((x) => x.status === 'đang giao')).toBe(true);

    const link = await tools.get('create_payment_link')!.execute({ orderCode: created.orderCode.toLowerCase() }, ctx) as any;
    expect(link).toMatchObject({ orderCode: created.orderCode, amountVnd: 300_000 });
    expect(link.payUrl).toContain(created.orderCode);
    const reqs = await run((tx) => tx.selectFrom('payment_requests').select(['amount_vnd', 'status']).where('order_id', '=', o.id).execute());
    expect(reqs.map((x) => [Number(x.amount_vnd), x.status])).toEqual([[300_000, 'pending']]);
    // Đơn của khách khác thì không tạo được
    expect(await tools.get('create_payment_link')!.execute({ orderCode: 'DH000000AAAAA' }, ctx)).toMatchObject({ error: expect.stringContaining('Không tìm thấy') });
  });
});
