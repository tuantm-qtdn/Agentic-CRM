import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, migrate, newId, seedDemo, withSystem, withTenant, type Db } from '@crm/db';
import type { Actor } from '@crm/contracts';
import {
  assignLead, captureLead, computeLeadScore, convertLeadToDeal, createContact, CreateContactInput, getLead, getSalesSettings, listLeads, listReasons, ListQuery,
  markLeadContacted, quickOrderFromLead, saveAssignmentRule, AssignmentRuleInput, SalesSettings, setLeadStatus, signupTenant, submitWebForm, sweepLeadSla,
  temperatureOf, updateSalesSettings, WebFormSubmission,
} from '../src';

const url = process.env.TEST_DATABASE_URL;

describe('M3: cấu hình bán hàng', () => {
  it('mặc định: bật cơ hội và tạo đơn ngay, hạn liên hệ 15 phút, giao lại sau 30 phút, Nóng từ 70', () => {
    const s = SalesSettings.parse({});
    expect(s.features).toEqual({ deals: true, quickOrder: true, webForms: true });
    expect(s.firstContact).toMatchObject({ minutes: 15, reassign: true, reassignAfterMinutes: 30, businessHoursOnly: true });
    expect(temperatureOf(75, s.scoring)).toBe('hot');
    expect(temperatureOf(40, s.scoring)).toBe('warm');
    expect(temperatureOf(null, s.scoring)).toBe('cold');
    expect(() => SalesSettings.parse({ scoring: { hot: 30, warm: 50 } })).toThrow(/Ấm/);
  });
});

describe.skipIf(!url)('M3: lead (cần TEST_DATABASE_URL)', () => {
  let db: Db;
  const suffix = Date.now().toString(36);
  let tenantId: string;
  let owner: Actor;
  let sales: string[] = [];
  let teamId: string;
  const run = <T>(fn: Parameters<typeof withTenant<T>>[2]) => withTenant(db, tenantId, fn);
  const newContact = (name: string, extra: Record<string, unknown> = {}) => run((tx) => createContact(tx, tenantId, CreateContactInput.parse({ fullName: name, ...extra }), { type: 'system', id: 'test' } as Actor));
  const lead = (id: string) => run((tx) => tx.selectFrom('leads').selectAll().where('id', '=', id).executeTakeFirstOrThrow());

  beforeAll(async () => {
    db = createDb({ connectionString: url, max: 3 });
    await migrate(db);
    await seedDemo(db);
    const r = await withSystem(db, (tx) => signupTenant(tx, { name: `Shop M3 ${suffix}`, ownerEmail: `chu.${suffix}@m3.vn`, ownerName: 'Chủ M3' }));
    tenantId = r.tenant.id;
    owner = { type: 'user', id: r.owner!.id };
    await run(async (tx) => {
      const branchId = newId();
      await tx.insertInto('branches').values({ tenant_id: tenantId, id: branchId, name: 'Hà Nội' }).execute();
      teamId = newId();
      await tx.insertInto('teams').values({ tenant_id: tenantId, id: teamId, branch_id: branchId, name: 'Sale online', leader_id: null }).execute();
      for (const n of ['An', 'Bình', 'Chi']) {
        const id = newId();
        await tx.insertInto('users').values({ tenant_id: tenantId, id, email: `${n.toLowerCase()}.${suffix}@m3.vn`, full_name: `Sale ${n}`, role: 'sales', branch_id: branchId, team_id: teamId, external_id: null, status: 'active' }).execute();
        sales.push(id);
      }
      await tx.updateTable('teams').set({ leader_id: sales[2]! }).where('id', '=', teamId).execute();
      sales = [...sales].sort();
      // Giờ làm việc cả tuần để hạn liên hệ đầu tính đúng 15 phút khi chạy test bất kỳ lúc nào
      const all = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
      await tx.updateTable('tenants').set({ business_hours: JSON.stringify(Object.fromEntries(all.map((d) => [d, ['00:00', '23:59']]))) as any }).where('id', '=', tenantId).execute();
    });
  });
  afterAll(async () => { await db?.destroy(); });

  it('lý do mặc định có sẵn cho cửa hàng mới (Q6)', async () => {
    const r = await run((tx) => listReasons(tx, 'deal_lost'));
    expect(r.map((x) => x.label)).toEqual(['Giá cao', 'Hết hàng hoặc không có mẫu', 'Chọn đối thủ', 'Không liên lạc được', 'Chưa có nhu cầu', 'Khác']);
    expect(r.at(-1)?.needs_note).toBe(true);
  });

  it('chấm điểm theo quy tắc, lý do là các yếu tố nặng nhất (Q3)', async () => {
    const c = await newContact(`Điểm ${suffix}`, { phone: `09${String(Date.now()).slice(-8)}` });
    const { lead: l } = await run((tx) => captureLead(tx, tenantId, { contactId: c.id, source: 'referral', need: 'Mua 2 bộ sofa phòng khách', estimatedValueVnd: 15_000_000 }, owner));
    // referral 25 + SĐT 15 + nhu cầu 15 + giá trị cao 20 = 75
    expect(l.score).toBe(75);
    expect(l.score_reason).toBe('Nguồn giới thiệu, Giá trị dự kiến cao, Có số điện thoại');
    const s = await run((tx) => getSalesSettings(tx));
    const again = await run((tx) => computeLeadScore(tx, l.id, s.scoring));
    expect(again.parts.map((p) => p.points)).toEqual([25, 15, 15, 20]);
  });

  it('xoay vòng trong nhóm theo quy tắc, có hạn liên hệ đầu 15 phút và thông báo người nhận (LP-05)', async () => {
    await run((tx) => saveAssignmentRule(tx, tenantId, null, AssignmentRuleInput.parse({ name: 'Zalo xoay vòng', sources: ['zalo'], mode: 'round_robin', teamId }), owner));
    const got: string[] = [];
    for (let i = 0; i < 4; i++) {
      const c = await newContact(`Xoay ${i} ${suffix}`);
      const t0 = Date.now();
      const { lead: l } = await run((tx) => captureLead(tx, tenantId, { contactId: c.id, source: 'zalo' }, owner));
      got.push(l.owner_id);
      expect(l.assignment_rule_id).toBeTruthy();
      // Giờ làm việc tính theo phút tròn nên hạn có thể sớm hơn tối đa 1 phút
      const mins = (new Date(l.first_contact_due_at).getTime() - t0) / 60_000;
      expect(mins).toBeGreaterThan(13.9);
      expect(mins).toBeLessThanOrEqual(15.01);
      // Khách chưa có người phụ trách thì nhận luôn người của lead
      const contact = await run((tx) => tx.selectFrom('contacts').select('owner_id').where('id', '=', c.id).executeTakeFirstOrThrow());
      expect(contact.owner_id).toBe(l.owner_id);
    }
    expect(got).toEqual([sales[0], sales[1], sales[2], sales[0]]);
    const n = await run((tx) => tx.selectFrom('notifications').select('title').where('user_id', '=', sales[0]!).execute());
    expect(n.some((x) => x.title.startsWith('Bạn được giao lead Xoay 0'))).toBe(true);
  });

  it('khách hỏi lại thì gộp vào lead đang mở, cộng điểm; lead không phù hợp gần đây thì mở lại (Q2)', async () => {
    const c = await newContact(`Hỏi lại ${suffix}`);
    const a = await run((tx) => captureLead(tx, tenantId, { contactId: c.id, source: 'zalo', need: 'Hỏi giá' }, owner));
    const b = await run((tx) => captureLead(tx, tenantId, { contactId: c.id, source: 'messenger', need: 'Có ship tỉnh không' }, owner));
    expect(b.merged).toBe('open');
    expect(b.lead.id).toBe(a.lead.id);
    expect(b.lead.inquiry_count).toBe(2);
    expect(b.lead.need).toBe('Hỏi giá\nCó ship tỉnh không');
    expect(b.lead.score).toBeGreaterThan(a.lead.score);
    const owned = b.lead.owner_id;
    const reason = (await run((tx) => listReasons(tx, 'lead_disqualified')))[1]!;
    await run((tx) => setLeadStatus(tx, tenantId, a.lead.id, { status: 'disqualified', reasonId: reason.id }, owner));
    const c2 = await run((tx) => captureLead(tx, tenantId, { contactId: c.id, source: 'zalo' }, owner));
    expect(c2.merged).toBe('reopened');
    expect(c2.lead.id).toBe(a.lead.id);
    expect(c2.lead.status).toBe('new');
    expect(c2.lead.owner_id).toBe(owned);
    const count = await run((tx) => tx.selectFrom('leads').select((eb) => eb.fn.countAll<string>().as('n')).where('contact_id', '=', c.id).executeTakeFirstOrThrow());
    expect(Number(count.n)).toBe(1);
  });

  it('không phù hợp bắt chọn lý do; "Khác" bắt ghi chú; lead đã chuyển không đổi được (L03)', async () => {
    const c = await newContact(`Lý do ${suffix}`);
    const { lead: l } = await run((tx) => captureLead(tx, tenantId, { contactId: c.id, source: 'manual' }, owner));
    await expect(run((tx) => setLeadStatus(tx, tenantId, l.id, { status: 'disqualified' }, owner))).rejects.toThrow(/Chọn lý do/);
    const other = (await run((tx) => listReasons(tx, 'lead_disqualified'))).find((r) => r.label === 'Khác')!;
    await expect(run((tx) => setLeadStatus(tx, tenantId, l.id, { status: 'disqualified', reasonId: other.id }, owner))).rejects.toThrow(/cần ghi chú/);
    const dealReason = (await run((tx) => listReasons(tx, 'deal_lost')))[0]!;
    await expect(run((tx) => setLeadStatus(tx, tenantId, l.id, { status: 'disqualified', reasonId: dealReason.id }, owner))).rejects.toThrow(/không hợp lệ/);
    const d = await run((tx) => setLeadStatus(tx, tenantId, l.id, { status: 'disqualified', reasonId: other.id, note: 'Khách là đối tác' }, owner));
    expect(d.disqualify_reason?.label).toBe('Khác');
    expect(d.closed_at).toBeTruthy();
  });

  it('chuyển thành cơ hội: cơ hội nhận người phụ trách và giá trị dự kiến của lead; tắt bước cơ hội thì báo lỗi (Q1)', async () => {
    const c = await newContact(`Chuyển ${suffix}`);
    const { lead: l } = await run((tx) => captureLead(tx, tenantId, { contactId: c.id, source: 'zalo', need: 'Bàn ăn gỗ sồi', estimatedValueVnd: 8_000_000 }, owner));
    const r = await run((tx) => convertLeadToDeal(tx, tenantId, l.id, {}, owner));
    expect(r.deal.owner_id).toBe(l.owner_id);
    expect(Number(r.deal.amount_vnd)).toBe(8_000_000);
    expect(r.deal.title).toBe(`Chuyển ${suffix}: Bàn ăn gỗ sồi`);
    expect(r.lead.status).toBe('converted');
    expect(r.lead.converted_deal_id).toBe(r.deal.id);
    await expect(run((tx) => setLeadStatus(tx, tenantId, l.id, { status: 'working' }, owner))).rejects.toThrow(/đã chuyển/);

    await run((tx) => updateSalesSettings(tx, tenantId, { features: { deals: false } }, owner));
    const c2 = await newContact(`Tắt cơ hội ${suffix}`);
    const { lead: l2 } = await run((tx) => captureLead(tx, tenantId, { contactId: c2.id, source: 'zalo' }, owner));
    await expect(run((tx) => convertLeadToDeal(tx, tenantId, l2.id, {}, owner))).rejects.toThrow(/tắt bước cơ hội/);
    await run((tx) => updateSalesSettings(tx, tenantId, { features: { deals: true } }, owner));
    const s = await run((tx) => getSalesSettings(tx));
    // Sửa một phần không làm mất phần còn lại
    expect(s.features).toEqual({ deals: true, quickOrder: true, webForms: true });
    expect(s.firstContact.minutes).toBe(15);
  });

  it('tạo đơn ngay từ lead: giá lấy từ danh mục, lead đóng là đã chuyển (Q1, L01)', async () => {
    const productId = newId();
    await run((tx) => tx.insertInto('products').values({ tenant_id: tenantId, id: productId, sku: `SP-${suffix}`, name: 'Ghế đôn', price_vnd: 450_000, stock: 10 }).execute());
    const c = await newContact(`Đơn ngay ${suffix}`);
    const { lead: l } = await run((tx) => captureLead(tx, tenantId, { contactId: c.id, source: 'zalo' }, owner));
    const r = await run((tx) => quickOrderFromLead(tx, tenantId, l.id, { items: [{ productId, quantity: 2 }] }, owner));
    expect(Number(r.order.total_vnd)).toBe(900_000);
    expect(r.lead.status).toBe('converted');
    expect(r.lead.converted_order_id).toBe(r.order.id);
  });

  it('quá hạn liên hệ đầu: nhắc sale và trưởng nhóm một lần, quá gấp đôi thì giao người khác (Q4)', async () => {
    const c = await newContact(`Quá hạn ${suffix}`);
    const { lead: l } = await run((tx) => captureLead(tx, tenantId, { contactId: c.id, source: 'zalo' }, owner));
    const first = l.owner_id as string;
    const t16 = new Date(Date.now() + 16 * 60_000);
    const r1 = await run((tx) => sweepLeadSla(tx, tenantId, t16));
    expect(r1.reminded).toBeGreaterThanOrEqual(1);
    const leaderNote = await run((tx) => tx.selectFrom('notifications').select('title').where('user_id', '=', sales[2]!).where('title', 'like', `Lead Quá hạn ${suffix}%`).execute());
    expect(leaderNote).toHaveLength(1);
    // Chạy lại cùng lúc: không nhắc lần hai
    await run((tx) => sweepLeadSla(tx, tenantId, t16));
    expect((await run((tx) => tx.selectFrom('notifications').select('id').where('user_id', '=', sales[2]!).where('title', 'like', `Lead Quá hạn ${suffix}%`).execute()))).toHaveLength(1);
    await run((tx) => sweepLeadSla(tx, tenantId, new Date(Date.now() + 31 * 60_000)));
    const after = await lead(l.id);
    expect(after.owner_id).not.toBe(first);
    expect(sales).toContain(after.owner_id);
    expect(after.sla_reassigned_at).toBeTruthy();
    // Đã giao lại một lần thì không giao tiếp nữa
    await run((tx) => sweepLeadSla(tx, tenantId, new Date(Date.now() + 120 * 60_000)));
    expect((await lead(l.id)).owner_id).toBe(after.owner_id);
    // Liên hệ rồi thì không còn trong danh sách quá hạn
    await run((tx) => markLeadContacted(tx, tenantId, l.id, 'Đã gọi', owner));
    const overdue = await run((tx) => listLeads(tx, ListQuery.parse({ q: `Quá hạn ${suffix}` }), { overdue: 'true' }));
    expect(overdue.items).toHaveLength(0);
    expect((await lead(l.id)).status).toBe('working');
  });

  it('phạm vi dữ liệu: sale chỉ thấy lead của mình (L02); giao lại bằng tay', async () => {
    const c = await newContact(`Phạm vi ${suffix}`);
    const { lead: l } = await run((tx) => captureLead(tx, tenantId, { contactId: c.id, source: 'manual', ownerId: sales[0] }, owner));
    expect(l.owner_id).toBe(sales[0]);
    const mine = (uid: string) => run((tx) => listLeads(tx, ListQuery.parse({ q: `Phạm vi ${suffix}` }), {}, { scope: 'own', userId: uid }));
    expect((await mine(sales[0]!)).items).toHaveLength(1);
    expect((await mine(sales[1]!)).items).toHaveLength(0);
    await expect(run((tx) => getLead(tx, l.id, { scope: 'own', userId: sales[1]! }))).rejects.toThrow(/Không tìm thấy lead/);
    await run((tx) => assignLead(tx, tenantId, l.id, { ownerId: sales[1]! }, owner));
    expect((await mine(sales[1]!)).items).toHaveLength(1);
  });

  it('form web: sai khóa bị từ chối; tìm khách theo SĐT; bot điền ô ẩn thì bỏ qua (LP-01)', async () => {
    const s = await run((tx) => updateSalesSettings(tx, tenantId, { forms: [{ name: 'Landing Tết', source: 'landing_tet', active: true }] }, owner));
    const f = s.forms[0]!;
    expect(f.token.length).toBeGreaterThanOrEqual(16);
    const phone = `09${String(Date.now() + 7).slice(-8)}`;
    const c = await newContact(`Form ${suffix}`, { phone });
    await expect(run((tx) => submitWebForm(tx, tenantId, f.id, 'x'.repeat(24), WebFormSubmission.parse({ fullName: 'A', phone })))).rejects.toThrow(/Form không tồn tại/);
    await run((tx) => submitWebForm(tx, tenantId, f.id, f.token, WebFormSubmission.parse({ fullName: 'Tên khác', phone, need: 'Tư vấn bộ quà Tết' })));
    const leads = await run((tx) => tx.selectFrom('leads').select(['source', 'need']).where('contact_id', '=', c.id).execute());
    expect(leads).toEqual([{ source: 'landing_tet', need: 'Tư vấn bộ quà Tết' }]);
    await run((tx) => submitWebForm(tx, tenantId, f.id, f.token, WebFormSubmission.parse({ fullName: 'Bot', email: `bot.${suffix}@x.vn`, website: 'http://spam' })));
    const bot = await run((tx) => tx.selectFrom('contacts').select('id').where('email', '=', `bot.${suffix}@x.vn`).execute());
    expect(bot).toHaveLength(0);
    // Sửa form giữ nguyên khóa cũ
    const s2 = await run((tx) => updateSalesSettings(tx, tenantId, { forms: [{ id: f.id, name: 'Landing Tết 2027', source: 'landing_tet', active: true }] }, owner));
    expect(s2.forms[0]!.token).toBe(f.token);
  });
});
