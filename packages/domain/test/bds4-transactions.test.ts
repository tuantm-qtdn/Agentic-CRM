import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, migrate, withSystem, withTenant, type Db } from '@crm/db';
import type { Actor } from '@crm/contracts';
import {
  addAttachment, addTxnDocument, advanceTransaction, cancelQueueEntry, cancelTransaction, changeTxnUnit, contractData, createContractTemplate, createOrder, createPriceSheet,
  createProduct, createProject, createTransaction, dbFileStore, decideTxnCancel, docxBlocks, expireQueueOffers, expireStaleHolds, generateContract, getProjectTxnConfig,
  getTransaction, holdUnit, inspectTemplate, joinUnitQueue, listTransactions, listUnitQueue, normalizeMilestones, recordTxnPayment, refundTxnPayment, releaseHold,
  reorderUnitQueue, sampleContractTemplate, saveBlock, saveProjectTxnConfig, seedSamplePricing, signupTenant, transferTransaction, unitStates, updateTransaction,
  vnMoneyWords, DEFAULT_TXN_MILESTONES,
} from '../src';

const url = process.env.TEST_DATABASE_URL;

describe('BĐS 4: cấu hình mốc và số tiền bằng chữ (không cần DB)', () => {
  it('mốc không đi lùi pha, cần mốc cọc, mã không trùng', () => {
    expect(normalizeMilestones(DEFAULT_TXN_MILESTONES)).toHaveLength(7);
    const m = (key: string, phase: 'held' | 'deposited' | 'sold') => ({ key, label: key, phase, unitStatus: null, money: null, docs: [] });
    expect(() => normalizeMilestones([m('a', 'deposited'), m('b', 'held')])).toThrow(/không được đứng sau/);
    expect(() => normalizeMilestones([m('a', 'held'), m('b', 'held')])).toThrow(/Đặt cọc trở đi/);
    expect(() => normalizeMilestones([m('a', 'held'), m('a', 'deposited')])).toThrow(/trùng/);
  });
  it('đọc số tiền thành chữ', () => {
    expect(vnMoneyWords(3_220_000_000)).toBe('Ba tỷ hai trăm hai mươi triệu đồng');
    expect(vnMoneyWords(1_000_005)).toBe('Một triệu không trăm lẻ năm đồng');
    expect(vnMoneyWords(125_000_000)).toBe('Một trăm hai mươi lăm triệu đồng');
    expect(vnMoneyWords(21_000_000)).toBe('Hai mươi mốt triệu đồng');
    expect(vnMoneyWords(2_015_000_000)).toBe('Hai tỷ không trăm mười lăm triệu đồng');
  });
  it('mẫu Word ví dụ đọc được biến, biến lạ bị báo', () => {
    const info = inspectTemplate(sampleContractTemplate());
    expect(info.unknown).toEqual([]);
    expect(info.variables).toEqual(expect.arrayContaining(['nguoi_mua.ho_ten', 'can.ma', 'gia.tong', 'lich_thanh_toan', '#cac_dot', '/cac_dot']));
  });
});

describe.skipIf(!url)('BĐS 4: giao dịch căn, giấy tờ theo mốc, huỷ, đổi căn, chuyển nhượng, ráp căn, hợp đồng mẫu (cần TEST_DATABASE_URL)', () => {
  let db: Db;
  const suffix = Date.now().toString(36);
  beforeAll(async () => { db = createDb({ connectionString: url, max: 3 }); await migrate(db); });
  afterAll(async () => { await db?.destroy(); });

  it('luồng đầy đủ', async () => {
    const r = await withSystem(db, (tx) => signupTenant(tx, { name: `bds4 ${suffix}`, ownerEmail: `bds4.${suffix}@bds4.vn`, ownerName: 'Chủ sàn', industry: 'real_estate' }));
    const t = r.tenant.id;
    const owner: Actor = { type: 'user', id: r.owner!.id };
    const run = <T>(fn: Parameters<typeof withTenant<T>>[2]) => withTenant(db, t, fn);
    const pj = await run((tx) => createProject(tx, t, { code: 'HM', name: 'Hưng Mỹ', propertyType: 'apartment', developer: 'CĐT Hưng Mỹ' }, owner));
    const bl = await run((tx) => saveBlock(tx, t, pj.id, null, { name: 'B' }, owner));
    const plans = await run((tx) => seedSamplePricing(tx, t, pj.id, owner));
    const mk = (sku: string, price: number) => run((tx) => createProduct(tx, t, {
      sku, name: `Căn ${sku}`, priceVnd: price, unit: 'căn', trackStock: true, openingStock: 1, projectId: pj.id, blockId: bl.id, floor: '8', custom: { loai_can: '2PN', dt_thong_thuy: 66 },
    }, owner));
    const u1 = await mk('HM-B-0801', 3_000_000_000);
    const u2 = await mk('HM-B-0802', 3_200_000_000);
    const u3 = await mk('HM-B-0803', 2_800_000_000);
    const mkUser = (role: string, name: string) => run(async (tx) => (await tx.insertInto('users').values({ tenant_id: t, id: crypto.randomUUID(), email: `${role}.${name.length}.${suffix}@bds4.vn`, full_name: name, role, status: 'active' }).returning('id').executeTakeFirstOrThrow()).id);
    const sale: Actor = { type: 'user', id: await mkUser('sales', 'Sale An') };
    const sale2: Actor = { type: 'user', id: await mkUser('sales', 'Sale Bình Minh') };
    const manager: Actor = { type: 'user', id: await mkUser('manager', 'Quản lý Cường') };
    const saleAccess = { scope: 'own' as const, userId: sale.id };
    const sale2Access = { scope: 'own' as const, userId: sale2.id };
    const mkContact = (name: string, ownerId: string) => run(async (tx) => (await tx.insertInto('contacts').values({ tenant_id: t, id: crypto.randomUUID(), full_name: name, owner_id: ownerId, phone: `09${Math.floor(Math.random() * 1e8)}` }).returning('id').executeTakeFirstOrThrow()).id);
    const kA = await mkContact('Khách Anh', sale.id);
    const kB = await mkContact('Khách Bảo', sale2.id);
    const kC = await mkContact('Khách Châu', sale.id);
    const upload = (txnId: string, milestone: string, docKey: string, by: Actor, access?: typeof saleAccess) => run(async (tx) => {
      const att = await addAttachment(tx, t, { entity: 'transaction', entityId: txnId, fileName: `${docKey}.pdf`, data: Buffer.from('%PDF-1.4 thu') }, by, { store: dbFileStore, maxBytes: 1e6 });
      return addTxnDocument(tx, t, txnId, { milestone, docKey }, att.id, by, access);
    });

    // Phiếu tính giá: đợt đầu "Đặt cọc" cố định nên tiền cọc của giao dịch lấy theo phiếu
    const sheet = await run((tx) => createPriceSheet(tx, t, { productId: u1.id, planId: plans.standardId, contactId: kA }, sale));
    const g = await run((tx) => createTransaction(tx, t, { productId: u1.id, contactId: kA, priceSheetId: sheet.id, coOwners: [{ name: 'Vợ khách Anh', relation: 'vợ', idNumber: '079000000001' }] }, sale, { access: saleAccess }));
    expect(g).toMatchObject({ milestone: 'hold', status: 'active', total_vnd: sheet.net_vnd, phase: 'held', stock_state: 'none' });
    expect(g.deposit_vnd).toBe(sheet.snapshot.calc.schedule[0]!.amountVnd);
    expect(g.hold?.status).toBe('active');
    let st = (await run((tx) => unitStates(tx, [u1.id]))).get(u1.id)!;
    expect(st.state).toBe('held');

    // Căn đang có giao dịch: khách khác không giữ được, không lên đơn được; vào hàng chờ ráp căn
    await expect(run((tx) => holdUnit(tx, t, { productId: u1.id, contactId: kB }, sale2, { access: sale2Access }))).rejects.toThrow(/đang có giao dịch/);
    await expect(run((tx) => createOrder(tx, t, { contactId: kB, items: [{ productId: u1.id, quantity: 1 }] } as never, sale2))).rejects.toThrow(/đang có giao dịch/);
    const q1 = await run((tx) => joinUnitQueue(tx, t, { productId: u1.id, contactId: kB }, sale2, { access: sale2Access }));
    expect(q1.rank).toBe(1);
    await expect(run((tx) => joinUnitQueue(tx, t, { productId: u1.id, contactId: kB }, sale2))).rejects.toThrow(/đã ở trong hàng chờ/);
    await expect(run((tx) => joinUnitQueue(tx, t, { productId: u3.id, contactId: kB }, sale2))).rejects.toThrow(/đang trống/);
    // Sale khác thấy hàng chờ nhưng không thấy tên khách của người khác
    const seen = await run((tx) => listUnitQueue(tx, { productId: u1.id }, saleAccess));
    expect(seen[0]).toMatchObject({ rank: 1, contact_name: null });

    // Giữ chỗ của giao dịch không trả lẻ được ở bảng hàng
    await expect(run((tx) => releaseHold(tx, t, g.hold_id!, {}, sale))).rejects.toThrow(/thuộc giao dịch/);

    // Booking: thiếu phiếu thu và chưa thu tiền booking thì chặn; sale không cho qua được
    await expect(run((tx) => advanceTransaction(tx, t, g.id, { to: 'booking' }, sale, { access: saleAccess }))).rejects.toThrow(/thiếu Phiếu thu tiền booking; chưa thu đủ tiền booking/);
    await expect(run((tx) => advanceTransaction(tx, t, g.id, { to: 'booking', override: true, overrideReason: 'gấp' }, sale, { access: saleAccess }))).rejects.toThrow(/Chỉ quản lý/);
    await run((tx) => recordTxnPayment(tx, t, g.id, { purpose: 'booking', amountVnd: 50_000_000 }, sale, { access: saleAccess }));
    await upload(g.id, 'booking', 'phieu_thu_booking', sale, saleAccess);
    const gb = await run((tx) => advanceTransaction(tx, t, g.id, { to: 'booking' }, sale, { access: saleAccess }));
    expect(gb).toMatchObject({ milestone: 'booking', paid_vnd: 50_000_000 });
    expect(gb.booking_until).toBeTruthy();
    expect((await run((tx) => tx.selectFrom('products').select('unit_status').where('id', '=', u1.id).executeTakeFirst()))?.unit_status).toBe('booking');

    // Đặt cọc: thiếu giấy tờ → quản lý cho qua có lý do; căn chuyển "đã cọc" (giữ tồn), giữ chỗ chuyển thành giao dịch
    await expect(run((tx) => advanceTransaction(tx, t, g.id, { to: 'deposit' }, sale, { access: saleAccess }))).rejects.toThrow(/CCCD người mua/);
    await run((tx) => recordTxnPayment(tx, t, g.id, { purpose: 'deposit', amountVnd: g.deposit_vnd }, sale, { access: saleAccess }));
    await upload(g.id, 'deposit', 'cccd_nguoi_mua', sale, saleAccess);
    await upload(g.id, 'deposit', 'phieu_thu_coc', sale, saleAccess);
    await expect(run((tx) => advanceTransaction(tx, t, g.id, { to: 'deposit', override: true }, manager, { approver: true }))).rejects.toThrow(/Ghi lý do cho qua/);
    const gd = await run((tx) => advanceTransaction(tx, t, g.id, { to: 'deposit', override: true, overrideReason: 'HĐ cọc đang chờ CĐT ký, bổ sung sau' }, manager, { approver: true }));
    expect(gd).toMatchObject({ milestone: 'deposit', phase: 'deposited', stock_state: 'reserved' });
    expect(gd.events[0]).toMatchObject({ kind: 'override', to_value: 'deposit' });
    expect(gd.hold?.status).toBe('converted');
    st = (await run((tx) => unitStates(tx, [u1.id]))).get(u1.id)!;
    expect(st.state).toBe('deposited');
    expect(gd.milestones.find((m) => m.key === 'deposit')!.missingDocs).toEqual(['Hợp đồng đặt cọc đã ký']);

    // Huỷ cọc: sale chỉ đề nghị, quản lý duyệt; hoàn một phần → phần còn lại là mất cọc; ráp căn mời người đầu hàng
    const req = await run((tx) => cancelTransaction(tx, t, g.id, { outcome: 'refund', refundVnd: 30_000_000, reason: 'Khách đổi ý, xin hoàn một phần' }, sale, { access: saleAccess }));
    expect(req.cancel_request).toMatchObject({ outcome: 'refund', refundVnd: 30_000_000 });
    await expect(run((tx) => advanceTransaction(tx, t, g.id, { to: 'contract' }, sale, { access: saleAccess }))).rejects.toThrow(/chờ duyệt huỷ/);
    const notes = await run((tx) => tx.selectFrom('notifications').select('user_id').where('title', 'like', `%Duyệt huỷ giao dịch ${g.code}%`).execute());
    expect(notes.map((n) => n.user_id).sort()).toEqual([manager.id, owner.id].sort());
    await expect(run((tx) => decideTxnCancel(tx, t, g.id, { approve: false }, manager))).rejects.toThrow(/ghi lý do/);
    const gc = await run((tx) => decideTxnCancel(tx, t, g.id, { approve: true, note: 'Đồng ý theo HĐ cọc' }, manager));
    expect(gc).toMatchObject({ status: 'cancelled', cancel_outcome: 'refund', stock_state: 'none' });
    expect(gc.forfeited_vnd).toBe(50_000_000 + g.deposit_vnd - 30_000_000);
    st = (await run((tx) => unitStates(tx, [u1.id]))).get(u1.id)!;
    expect(st.state).toBe('available');
    const offered = await run((tx) => listUnitQueue(tx, { productId: u1.id }));
    expect(offered[0]).toMatchObject({ status: 'offered', contact_id: kB });
    const offerNote = await run((tx) => tx.selectFrom('notifications').select('title').where('user_id', '=', sale2.id).where('title', 'like', 'Tới lượt ráp căn%').execute());
    expect(offerNote).toHaveLength(1);
    // Đang tới lượt người khác thì khách khác không giữ được
    await expect(run((tx) => holdUnit(tx, t, { productId: u1.id, contactId: kC }, sale, { access: saleAccess }))).rejects.toThrow(/tới lượt ráp căn/);
    // Hoàn tiền: không quá phần đang giữ; hoàn xong đóng việc nhắc
    await expect(run((tx) => refundTxnPayment(tx, t, g.id, { amountVnd: 40_000_000, note: 'Hoàn cọc' }, owner))).rejects.toThrow(/tối đa 30\.000\.000/);
    const gr = await run((tx) => refundTxnPayment(tx, t, g.id, { amountVnd: 30_000_000, note: 'Hoàn cọc theo duyệt' }, owner));
    expect(gr.paid_vnd).toBe(50_000_000 + g.deposit_vnd - 30_000_000);
    const task = await run((tx) => tx.selectFrom('tasks').select('status').where('kind', '=', 'txn_refund').where('ref_id', '=', g.id).executeTakeFirst());
    expect(task?.status).toBe('done');

    // Quá hạn xác nhận ráp căn → hết lượt; người tới lượt xác nhận thì giữ được
    await run((tx) => joinUnitQueue(tx, t, { productId: u1.id, contactId: kC }, sale, { access: saleAccess }));
    await run((tx) => expireQueueOffers(tx, t, new Date(Date.now() + 3 * 3_600_000)));
    const q2 = await run((tx) => listUnitQueue(tx, { productId: u1.id }));
    expect(q2.map((x) => [x.contact_id, x.status])).toEqual([[kC, 'offered']]);
    const h = await run((tx) => holdUnit(tx, t, { productId: u1.id, contactId: kC }, sale, { access: saleAccess }));
    expect(h.contact_id).toBe(kC);
    expect((await run((tx) => listUnitQueue(tx, { productId: u1.id }))).length).toBe(0);

    // Giao dịch từ giữ chỗ sẵn có; hết hạn giữ chỗ khi chưa cọc → giao dịch tự huỷ
    const g2 = await run((tx) => createTransaction(tx, t, { productId: u1.id, contactId: kC }, sale, { access: saleAccess }));
    expect(g2.hold_id).toBe(h.id);
    expect(g2.total_vnd).toBe(3_000_000_000);
    await run((tx) => expireStaleHolds(tx, t, new Date(Date.now() + 49 * 3_600_000)));
    expect((await run((tx) => getTransaction(tx, g2.id))).status).toBe('cancelled');

    // Đổi căn (pha giữ chỗ, sale làm được): giữ tiền, tính lại giá, căn cũ trả về; đã cọc thì cần quản lý
    const g3 = await run((tx) => createTransaction(tx, t, { productId: u2.id, contactId: kC }, sale, { access: saleAccess }));
    await run((tx) => recordTxnPayment(tx, t, g3.id, { purpose: 'booking', amountVnd: 50_000_000 }, sale, { access: saleAccess }));
    const g3b = await run((tx) => changeTxnUnit(tx, t, g3.id, { productId: u3.id, reason: 'Khách muốn căn rẻ hơn' }, sale, { access: saleAccess }));
    expect(g3b).toMatchObject({ product_id: u3.id, total_vnd: 2_800_000_000, paid_vnd: 50_000_000 });
    expect(g3b.events[0]).toMatchObject({ kind: 'change_unit', data: expect.objectContaining({ diff: -400_000_000 }) });
    expect((await run((tx) => unitStates(tx, [u2.id, u3.id]))).get(u2.id)!.state).toBe('available');
    expect((await run((tx) => unitStates(tx, [u3.id]))).get(u3.id)!.state).toBe('held');
    await run((tx) => advanceTransaction(tx, t, g3.id, { to: 'deposit', override: true, overrideReason: 'Nhập giao dịch cũ' }, manager, { approver: true }));
    await expect(run((tx) => changeTxnUnit(tx, t, g3.id, { productId: u2.id, reason: 'Đổi lại' }, sale, { access: saleAccess }))).rejects.toThrow(/cần quản lý/);
    const g3c = await run((tx) => changeTxnUnit(tx, t, g3.id, { productId: u2.id, reason: 'Đổi lại căn cũ' }, manager, { approver: true }));
    expect(g3c.stock_state).toBe('reserved');
    expect((await run((tx) => unitStates(tx, [u2.id, u3.id]))).get(u3.id)!.state).toBe('available');
    expect((await run((tx) => unitStates(tx, [u2.id]))).get(u2.id)!.state).toBe('deposited');

    // Chuyển nhượng: đổi người mua, giữ lịch sử; sale khác giờ thấy giao dịch qua khách của mình
    const g3t = await run((tx) => transferTransaction(tx, t, g3.id, { contactId: kB, note: 'Khách Châu chuyển nhượng cho khách Bảo', feeVnd: 5_000_000 }, manager));
    expect(g3t).toMatchObject({ contact_id: kB, paid_vnd: 50_000_000 });
    expect(g3t.events[0]).toMatchObject({ kind: 'transfer', from_value: 'Khách Châu', to_value: 'Khách Bảo' });
    expect((await run((tx) => listTransactions(tx, { status: 'all' }, sale2Access))).map((x) => x.id)).toContain(g3.id);

    // Trường tùy chỉnh bắt buộc theo mốc
    await run((tx) => tx.insertInto('custom_field_defs').values({ tenant_id: t, id: crypto.randomUUID(), entity: 'transaction', key: 'so_hdmb', label: 'Số HĐMB', type: 'text', required_at: JSON.stringify(['contract']) as never })
      .onConflict((oc) => oc.columns(['tenant_id', 'entity', 'key']).doUpdateSet({ required_at: JSON.stringify(['contract']) as never })).execute());
    await upload(g3.id, 'contract', 'hdmb', manager);
    await expect(run((tx) => advanceTransaction(tx, t, g3.id, { to: 'contract' }, manager, { approver: true }))).rejects.toThrow(/Số HĐMB/);
    await run((tx) => updateTransaction(tx, t, g3.id, { custom: { so_hdmb: 'HĐMB-01' } }, manager, { approver: true }));
    const g3k = await run((tx) => advanceTransaction(tx, t, g3.id, { to: 'contract' }, manager, { approver: true }));
    expect(g3k.milestone).toBe('contract');

    // Bàn giao: xuất kho, căn "đã bán"; không huỷ được nữa
    await upload(g3.id, 'handover', 'bien_ban_ban_giao', manager);
    const g3h = await run((tx) => advanceTransaction(tx, t, g3.id, { to: 'handover' }, manager, { approver: true }));
    expect(g3h).toMatchObject({ stock_state: 'shipped', phase: 'sold' });
    expect((await run((tx) => unitStates(tx, [u2.id]))).get(u2.id)!.state).toBe('sold');
    await expect(run((tx) => cancelTransaction(tx, t, g3.id, { outcome: 'forfeit', reason: 'thử huỷ' }, manager, { approver: true }))).rejects.toThrow(/đã bàn giao/);

    // Hợp đồng mẫu: điền biến từ DB, xuất Word và PDF, lưu vào tệp giao dịch
    const tpl = await run((tx) => createContractTemplate(tx, t, { name: 'HĐ đặt cọc mẫu' }, { fileName: 'mau.docx', data: sampleContractTemplate() }, owner, { store: dbFileStore, maxBytes: 5e6 }));
    const data = await run((tx) => contractData(tx, g3.id));
    expect(data).toMatchObject({ ma_giao_dich: g3.code, can: { ma: 'HM-B-0802', block: 'B', tang: '8', loai: '2PN' }, du_an: { ten: 'Hưng Mỹ', chu_dau_tu: 'CĐT Hưng Mỹ' }, gia: { tong: '3.200.000.000', tong_bang_chu: 'Ba tỷ hai trăm triệu đồng' } });
    const docx = await run((tx) => generateContract(tx, t, g3.id, tpl.id, 'docx', owner, { readStore: () => dbFileStore, writeStore: dbFileStore, maxBytes: 5e6 }));
    const text = docxBlocks(docx.data).map((b) => (b.kind === 'p' ? b.text : b.rows.flat().join(' '))).join('\n');
    expect(text).toMatch(/Họ tên: Khách Bảo/);
    expect(text).toMatch(/Căn HM-B-0802, block B, tầng 8/);
    expect(text).not.toMatch(/\{\{/);
    const pdf = await run((tx) => generateContract(tx, t, g3.id, tpl.id, 'pdf', owner, { readStore: () => dbFileStore, writeStore: dbFileStore, maxBytes: 5e6 }));
    expect(pdf.data.subarray(0, 5).toString()).toBe('%PDF-');
    await expect(run((tx) => createContractTemplate(tx, t, { name: 'Sai' }, { fileName: 'x.pdf', data: Buffer.from('x') }, owner, { store: dbFileStore, maxBytes: 5e6 }))).rejects.toThrow(/\.docx/);

    // Cấu hình riêng dự án: bỏ booking; giao dịch cũ giữ bản chụp mốc
    const cfg = await run((tx) => getProjectTxnConfig(tx, pj.id));
    expect(cfg.custom).toBe(false);
    const saved = await run((tx) => saveProjectTxnConfig(tx, t, pj.id, { milestones: cfg.config.milestones.filter((m) => m.key !== 'booking'), bookingRefundDays: 5 }, owner));
    expect(saved).toMatchObject({ custom: true, config: { bookingRefundDays: 5 } });
    expect(saved.config.milestones.map((m) => m.key)).not.toContain('booking');
    expect((await run((tx) => getTransaction(tx, g3.id))).milestones.map((m) => m.key)).toContain('booking');
    await expect(run((tx) => saveProjectTxnConfig(tx, t, pj.id, { milestones: [{ key: 'a', label: 'A', phase: 'held', docs: [] }, { key: 'b', label: 'B', phase: 'held', docs: [] }] }, owner))).rejects.toThrow(/Đặt cọc trở đi/);
    await run((tx) => saveProjectTxnConfig(tx, t, pj.id, { useDefault: true }, owner));

    // Hàng chờ: quản lý sắp lại; rời hàng chờ
    const g4 = await run((tx) => createTransaction(tx, t, { productId: u3.id, contactId: kA }, sale, { access: saleAccess }));
    const qa = await run((tx) => joinUnitQueue(tx, t, { productId: u3.id, contactId: kB }, sale2, { access: sale2Access }));
    const qb = await run((tx) => joinUnitQueue(tx, t, { productId: u3.id, contactId: kC }, sale, { access: saleAccess }));
    const re = await run((tx) => reorderUnitQueue(tx, t, u3.id, { ids: [qb.id, qa.id] }, manager));
    expect(re.map((x) => x.id)).toEqual([qb.id, qa.id]);
    await expect(run((tx) => cancelQueueEntry(tx, t, qa.id, {}, sale, { approver: false }))).rejects.toThrow(/người xếp hàng hoặc quản lý/);
    await run((tx) => cancelQueueEntry(tx, t, qa.id, {}, sale2, { approver: false }));
    // Huỷ giữ chỗ chưa thu tiền: trả căn ngay, không cần duyệt; người đầu hàng (khách Châu) được mời
    const g4c = await run((tx) => cancelTransaction(tx, t, g4.id, { outcome: 'release', reason: 'Khách không mua nữa' }, sale, { access: saleAccess }));
    expect(g4c.status).toBe('cancelled');
    expect((await run((tx) => listUnitQueue(tx, { productId: u3.id })))[0]).toMatchObject({ contact_id: kC, status: 'offered' });
  }, 60_000);
});
