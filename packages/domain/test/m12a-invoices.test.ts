import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, migrate, withSystem, withTenant, type Db, type Tx } from '@crm/db';
import { permissionsOf } from '@crm/auth';
import type { Actor } from '@crm/contracts';
import {
  cancelInvoice, createContact, CreateContactInput, createInvoiceDraft, createOrder, createProduct, createReplacementDraft, getInvoice, invoiceStats, issueInvoice, listInvoices,
  clearSampleData, parseQuestion, runQueryPlan, ListQuery, loadSampleData, orderInvoiceInfo, previewClearSample, recordPayment, refundPayment, saveInvoiceSettings, signupTenant, updateInvoiceBuyer, type InvoiceIssuer, type InvoiceIssuePayload,
} from '../src';

const url = process.env.TEST_DATABASE_URL;

/** Nhà cung cấp giả trong test: đếm số lần gọi, chống trùng theo khoá như VNPT */
function fakeIssuer() {
  const byKey = new Map<string, { invoiceNo: string; issuedAt: string }>();
  const calls: { action: string; p: InvoiceIssuePayload }[] = [];
  let n = 0;
  const issuer: InvoiceIssuer = {
    provider: 'mock',
    async call(action, p) {
      calls.push({ action, p });
      if (p.buyer.taxCode === '0000000000') throw new Error('Nhà cung cấp hoá đơn từ chối: mã số thuế người mua không hợp lệ');
      const found = byKey.get(p.key);
      if (found) return found;
      const r = { invoiceNo: String(++n).padStart(8, '0'), issuedAt: new Date().toISOString(), lookupCode: `GL${n}` };
      byKey.set(p.key, r);
      return r;
    },
  };
  return { issuer, calls };
}

describe('M12a: quyền hoá đơn (không cần DB)', () => {
  it('kế toán, chủ, quản lý phát hành (quản lý mời được kế toán); sale không thấy hoá đơn', () => {
    expect(permissionsOf('accountant')).toEqual(expect.arrayContaining(['invoice:view', 'invoice:issue']));
    expect(permissionsOf('owner')).toEqual(expect.arrayContaining(['invoice:view', 'invoice:issue']));
    expect(permissionsOf('manager')).toEqual(expect.arrayContaining(['invoice:view', 'invoice:issue']));
    expect(permissionsOf('sales')).not.toContain('invoice:view');
    expect(permissionsOf('sales')).not.toContain('invoice:issue');
    expect(permissionsOf('agent')).not.toContain('invoice:issue');
  });
});

describe.skipIf(!url)('M12a: hoá đơn điện tử (cần TEST_DATABASE_URL)', () => {
  let db: Db;
  let tenantId: string;
  let owner: Actor;
  let branch: string;
  let contactId: string;
  let productId: string;
  const suffix = Date.now().toString(36);
  const run = <T>(fn: (tx: Tx) => Promise<T>) => withTenant(db, tenantId, fn);
  const newPaidOrder = async (qty = 2) => {
    const o = await run((tx) => createOrder(tx, tenantId, { contactId, items: [{ productId, quantity: qty }], shippingFeeVnd: 30_000 }, owner, { branchId: branch }));
    const total = Number((await run((tx) => tx.selectFrom('orders').select('total_vnd').where('id', '=', o.id).executeTakeFirstOrThrow())).total_vnd);
    await run((tx) => recordPayment(tx, tenantId, o.id, { amountVnd: total, method: 'transfer' }, owner));
    return { ...o, total };
  };

  beforeAll(async () => {
    db = createDb({ connectionString: url, max: 3 });
    await migrate(db);
    const r = await withSystem(db, (tx) => signupTenant(tx, { name: `Shop HĐ ${suffix}`, ownerEmail: `chu.${suffix}@hd.vn`, ownerName: 'Chủ HĐ' }));
    tenantId = r.tenant.id;
    owner = { type: 'user', id: r.owner!.id };
    branch = (await run((tx) => tx.selectFrom('branches').select('id').executeTakeFirstOrThrow())).id;
    const company = await run((tx) => tx.insertInto('companies').values({ tenant_id: tenantId, name: 'Công ty TNHH Ánh Dương', tax_code: '0312345678', address: '12 Lê Lợi, Q1, TP.HCM', email: 'ketoan@anhduong.vn' }).returning('id').executeTakeFirstOrThrow());
    contactId = (await run((tx) => createContact(tx, tenantId, CreateContactInput.parse({ fullName: `Anh Dương ${suffix}`, phone: '0987000111', companyId: company.id }), owner))).id;
    productId = (await run((tx) => createProduct(tx, tenantId, { sku: `QUAT-${suffix}`, name: 'Quạt đứng', priceVnd: 500_000, vatRate: 10, openingStock: 100 }, owner, { branchId: branch }))).id;
  });
  afterAll(async () => { await db?.destroy(); });

  it('chưa bật hoá đơn thì thu đủ không tạo nháp; bật rồi thì thu đủ tạo nháp, dòng hàng và tiền lấy từ đơn, người mua là công ty của khách', async () => {
    const o0 = await newPaidOrder(1);
    expect((await run((tx) => orderInvoiceInfo(tx, o0.id, true))).invoices).toEqual([]);

    await run((tx) => saveInvoiceSettings(tx, tenantId, { enabled: true, mode: 'draft', templateCode: '1', series: 'C26TAA' }, owner));
    const o = await newPaidOrder(2);
    const info = await run((tx) => orderInvoiceInfo(tx, o.id, true));
    expect(info).toMatchObject({ hasInvoice: false, status: 'draft' });
    const inv = await run((tx) => getInvoice(tx, info.invoices[0]!.id));
    expect(inv).toMatchObject({ kind: 'original', status: 'draft', series: 'C26TAA', template_code: '1', order_code: o.code });
    expect(Number(inv.total_vnd)).toBe(o.total);
    expect((inv.lines as unknown as any[]).map((l) => [l.name, l.quantity, l.vatRate])).toEqual([['Quạt đứng', 2, 10], ['Phí vận chuyển', 1, 0]]);
    expect(inv.buyer).toMatchObject({ type: 'company', companyName: 'Công ty TNHH Ánh Dương', taxCode: '0312345678', email: 'ketoan@anhduong.vn' });
    // Sale chỉ thấy có hay chưa, không thấy danh sách hoá đơn
    expect(await run((tx) => orderInvoiceInfo(tx, o.id, false))).toMatchObject({ hasInvoice: false, invoices: [] });
    // Đơn chưa thu đủ thì không tạo nháp tay được
    const unpaid = await run((tx) => createOrder(tx, tenantId, { contactId, items: [{ productId, quantity: 1 }] }, owner, { branchId: branch }));
    await expect(run((tx) => createInvoiceDraft(tx, tenantId, unpaid.id, owner))).rejects.toThrow('chưa thu đủ');
    // Tạo nháp lần nữa trả lại nháp cũ
    expect((await run((tx) => createInvoiceDraft(tx, tenantId, o.id, owner))).created).toBe(false);
  });

  it('phát hành ra số hoá đơn; bấm phát hành hai lần chỉ một hoá đơn, chỉ gọi nhà cung cấp một lần', async () => {
    const o = await newPaidOrder(1);
    const id = (await run((tx) => orderInvoiceInfo(tx, o.id, true))).invoices[0]!.id;
    const { issuer, calls } = fakeIssuer();
    let emails = 0;
    const first = await run((tx) => issueInvoice(tx, tenantId, id, owner, issuer, { sendEmail: async () => { emails++; } }));
    expect(first).toMatchObject({ status: 'issued', invoice_no: '00000001', provider: 'mock' });
    const again = await run((tx) => issueInvoice(tx, tenantId, id, owner, issuer));
    expect(again.invoice_no).toBe('00000001');
    expect(calls).toHaveLength(1);
    expect(emails).toBe(1);
    // Hai lần bấm cùng lúc: khoá dòng nên chỉ một lần gọi
    const o2 = await newPaidOrder(1);
    const id2 = (await run((tx) => orderInvoiceInfo(tx, o2.id, true))).invoices[0]!.id;
    const f2 = fakeIssuer();
    await Promise.all([run((tx) => issueInvoice(tx, tenantId, id2, owner, f2.issuer)), run((tx) => issueInvoice(tx, tenantId, id2, owner, f2.issuer))]);
    expect(f2.calls).toHaveLength(1);
    expect(await run((tx) => orderInvoiceInfo(tx, o2.id, false))).toMatchObject({ hasInvoice: true });
    const tl = await run((tx) => tx.selectFrom('timeline_events').select('summary').where('ref_id', '=', id).where('kind', '=', 'invoice.issued').execute());
    expect(tl[0]!.summary).toContain('00000001');
  });

  it('nhà cung cấp báo lỗi thì giữ trạng thái Lỗi kèm lý do; sửa người mua rồi thử lại thì phát hành được', async () => {
    const o = await newPaidOrder(1);
    const id = (await run((tx) => orderInvoiceInfo(tx, o.id, true))).invoices[0]!.id;
    await run((tx) => updateInvoiceBuyer(tx, tenantId, id, { type: 'company', name: 'Anh Dương', companyName: 'Công ty Sai MST', taxCode: '0000000000' }, owner));
    const { issuer } = fakeIssuer();
    const failed = await run((tx) => issueInvoice(tx, tenantId, id, owner, issuer));
    expect(failed).toMatchObject({ status: 'failed', attempts: 1 });
    expect(failed.error).toContain('mã số thuế');
    await expect(run((tx) => updateInvoiceBuyer(tx, tenantId, id, { type: 'company', name: 'Anh Dương', companyName: 'Công ty X' }, owner))).rejects.toThrow();
    await run((tx) => updateInvoiceBuyer(tx, tenantId, id, { type: 'company', name: 'Anh Dương', companyName: 'Công ty TNHH Ánh Dương', taxCode: '0312345678' }, owner));
    const ok = await run((tx) => issueInvoice(tx, tenantId, id, owner, issuer));
    expect(ok).toMatchObject({ status: 'issued', attempts: 2, error: null });
  });

  it('hoàn 50% sau khi đã phát hành thì có nháp điều chỉnh giảm, báo kế toán; hoàn thêm thì cộng dồn, không vượt hoá đơn gốc', async () => {
    const o = await newPaidOrder(2);
    const id = (await run((tx) => orderInvoiceInfo(tx, o.id, true))).invoices[0]!.id;
    const { issuer, calls } = fakeIssuer();
    await run((tx) => issueInvoice(tx, tenantId, id, owner, issuer));
    const half = Math.round(o.total / 2);
    await run((tx) => refundPayment(tx, tenantId, o.id, { amountVnd: half, method: 'transfer', note: 'Khách trả 1 quạt' }, owner));
    let all = await run((tx) => listInvoices(tx, ListQuery.parse({}), { orderId: o.id }));
    const adj = all.items.find((x: any) => x.kind === 'adjustment') as any;
    expect(adj).toMatchObject({ status: 'draft', original_id: id });
    expect(Number(adj.total_vnd)).toBe(-half);
    const n = await run((tx) => tx.selectFrom('notifications').select('title').where('link', '=', `/invoices?open=${adj.id}`).execute());
    expect(n.length).toBeGreaterThan(0);
    // Hoàn nốt: cộng dồn vào nháp đang chờ, tối đa bằng hoá đơn gốc
    await run((tx) => refundPayment(tx, tenantId, o.id, { amountVnd: o.total - half, method: 'transfer', note: 'Trả nốt' }, owner));
    all = await run((tx) => listInvoices(tx, ListQuery.parse({}), { orderId: o.id }));
    const adjs = all.items.filter((x: any) => x.kind === 'adjustment') as any[];
    expect(adjs).toHaveLength(1);
    expect(Number(adjs[0].total_vnd)).toBe(-o.total);
    // Phát hành điều chỉnh: gọi adjust kèm hoá đơn gốc; hoá đơn gốc chuyển "Đã điều chỉnh"
    const issued = await run((tx) => issueInvoice(tx, tenantId, adjs[0].id, owner, issuer));
    expect(issued.status).toBe('issued');
    expect(calls.at(-1)).toMatchObject({ action: 'adjust', p: { original: { key: id } } });
    expect((await run((tx) => getInvoice(tx, id))).status).toBe('adjusted');
  });

  it('hoàn tiền khi hoá đơn còn nháp thì huỷ nháp; thay thế hoá đơn đã phát hành; huỷ hoá đơn gọi nhà cung cấp', async () => {
    const o = await newPaidOrder(1);
    const id = (await run((tx) => orderInvoiceInfo(tx, o.id, true))).invoices[0]!.id;
    await run((tx) => refundPayment(tx, tenantId, o.id, { amountVnd: 10_000, method: 'cash', note: 'Bớt giá' }, owner));
    expect((await run((tx) => getInvoice(tx, id))).status).toBe('cancelled');

    const o2 = await newPaidOrder(1);
    const id2 = (await run((tx) => orderInvoiceInfo(tx, o2.id, true))).invoices[0]!.id;
    const { issuer, calls } = fakeIssuer();
    await run((tx) => issueInvoice(tx, tenantId, id2, owner, issuer));
    const rep = await run((tx) => createReplacementDraft(tx, tenantId, id2, { reason: 'Sai địa chỉ người mua' }, owner));
    expect(rep).toMatchObject({ kind: 'replacement', status: 'draft', original_id: id2 });
    await expect(run((tx) => createReplacementDraft(tx, tenantId, id2, { reason: 'Lần nữa' }, owner))).rejects.toThrow('đang chờ');
    await run((tx) => issueInvoice(tx, tenantId, rep.id, owner, issuer));
    expect(calls.at(-1)!.action).toBe('replace');
    expect((await run((tx) => getInvoice(tx, id2))).status).toBe('replaced');

    const o3 = await newPaidOrder(1);
    const id3 = (await run((tx) => orderInvoiceInfo(tx, o3.id, true))).invoices[0]!.id;
    await run((tx) => issueInvoice(tx, tenantId, id3, owner, issuer));
    const cancelled: string[] = [];
    await expect(run((tx) => cancelInvoice(tx, tenantId, id3, { reason: 'x' }, owner, async (r) => { cancelled.push(r.key); }))).rejects.toThrow();
    const c = await run((tx) => cancelInvoice(tx, tenantId, id3, { reason: 'Khách không lấy hàng' }, owner, async (r) => { cancelled.push(r.key); }));
    expect(c.status).toBe('cancelled');
    expect(cancelled).toEqual([id3]);
    // Huỷ rồi thì tạo được nháp mới cho đơn
    expect((await run((tx) => createInvoiceDraft(tx, tenantId, o3.id, owner))).created).toBe(true);
  });

  it('M9 hỏi "tháng này xuất bao nhiêu hoá đơn" ra số hoá đơn gốc đã phát hành', async () => {
    const plan = parseQuestion('Tháng này xuất bao nhiêu hoá đơn?');
    expect(plan).toMatchObject({ metric: 'invoices', period: 'this_month' });
    const r = await run((tx) => runQueryPlan(tx, plan, undefined));
    expect(r.total).toBeGreaterThanOrEqual(4);
  });

  it('thống kê theo tháng, đơn đã thu đủ chưa có hoá đơn', async () => {
    const s = await run((tx) => invoiceStats(tx));
    expect(s.byStatus.issued!.count).toBeGreaterThanOrEqual(4);
    // Đơn đầu tiên (trước khi bật hoá đơn) và đơn có nháp bị huỷ
    expect(s.paidWithoutInvoice).toBeGreaterThanOrEqual(1);
  });

  it('dữ liệu mẫu bán lẻ: có hoá đơn đã phát hành, một hoá đơn lỗi, khách công ty có mã số thuế; xoá dữ liệu mẫu thì hoá đơn mẫu chuyển Đã huỷ', async () => {
    const r = await withSystem(db, (tx) => signupTenant(tx, { name: `Bán lẻ mẫu HĐ ${suffix}`, ownerEmail: `mau.${suffix}@hd.vn`, ownerName: 'Chủ mẫu', industry: 'retail' }));
    const t = r.tenant.id;
    const a: Actor = { type: 'user', id: r.owner!.id };
    await withTenant(db, t, (tx) => loadSampleData(tx, t, a));
    const rows = await withTenant(db, t, (tx) => tx.selectFrom('invoices').select(['status', 'buyer']).execute());
    expect(rows.filter((x) => x.status === 'issued').length).toBeGreaterThanOrEqual(2);
    expect(rows.filter((x) => x.status === 'failed')).toHaveLength(1);
    expect(rows.some((x) => (x.buyer as any).taxCode === '0312345678')).toBe(true);
    const preview = await withTenant(db, t, (tx) => previewClearSample(tx, t));
    await withTenant(db, t, (tx) => clearSampleData(tx, t, preview.total, a));
    const after = await withTenant(db, t, (tx) => tx.selectFrom('invoices').select('status').execute());
    expect(after.every((x) => x.status === 'cancelled')).toBe(true);
    expect(await withTenant(db, t, (tx) => tx.selectFrom('companies').select('id').where('tax_code', '=', '0312345678').execute())).toHaveLength(0);
  }, 60_000);
});
