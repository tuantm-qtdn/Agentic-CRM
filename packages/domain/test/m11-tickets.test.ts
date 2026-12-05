import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, migrate, seedDemo, withSystem, withTenant, type Db, type Tx } from '@crm/db';
import type { Actor } from '@crm/contracts';
import {
  addTicketComment, changeTicketStatus, classifyTicket, createContact, CreateContactInput, createTicket, getTicket, listTickets, ListQuery, parseAiTriage,
  signupTenant, slaState, sweepTicketSla, TicketFilter, ticketReport, updateTicket, updateTicketSettings,
} from '../src';

const url = process.env.TEST_DATABASE_URL;

describe('M11: phân loại ticket theo từ khóa', () => {
  it('nhận loại, ưu tiên, nhóm lỗi từ câu tiếng Việt có dấu và không dấu', () => {
    expect(classifyTicket('Giao chậm cả tuần, shipper không gọi')).toMatchObject({ kind: 'complaint', priority: 'high', category: 'Giao hàng' });
    expect(classifyTicket('Cho em doi size M sang L duoc khong')).toMatchObject({ kind: 'exchange' });
    expect(classifyTicket('Tôi muốn hoàn tiền đơn hôm qua')).toMatchObject({ kind: 'refund', category: 'Thanh toán' });
    expect(classifyTicket('Kem bôi xong bị dị ứng sưng mặt')).toMatchObject({ priority: 'urgent' });
    expect(classifyTicket('Máy không lên nguồn, cần bảo hành')).toMatchObject({ kind: 'warranty' });
    expect(classifyTicket('Shop mở cửa đến mấy giờ?')).toMatchObject({ kind: 'question', priority: 'low' });
  });
  it('đọc JSON của AI, giá trị lạ thì về mặc định', () => {
    expect(parseAiTriage('Kết quả: {"kind":"return","priority":"high","category":"Giao hàng","suggestedReply":"Dạ em xin lỗi"}')).toMatchObject({ by: 'ai', kind: 'return', priority: 'high' });
    expect(parseAiTriage('{"kind":"xyz","priority":"??"}')).toMatchObject({ kind: 'other', priority: 'normal' });
    expect(parseAiTriage('không có json')).toBeNull();
  });
  it('trạng thái SLA', () => {
    const created = new Date('2026-12-05T02:00:00Z');
    const base = { status: 'open', created_at: created, first_response_due: new Date('2026-12-05T03:00:00Z'), resolve_due: new Date('2026-12-05T10:00:00Z'), first_responded_at: null, resolved_at: null, sla_breached: [] };
    expect(slaState(base, new Date('2026-12-05T02:10:00Z')).overall).toBe('ok');
    expect(slaState(base, new Date('2026-12-05T02:50:00Z')).overall).toBe('at_risk');
    expect(slaState(base, new Date('2026-12-05T03:10:00Z'))).toMatchObject({ firstResponse: 'breached', overall: 'breached' });
    expect(slaState({ ...base, status: 'resolved', first_responded_at: new Date('2026-12-05T02:30:00Z'), resolved_at: new Date('2026-12-05T05:00:00Z') }, new Date('2026-12-06T00:00:00Z')))
      .toMatchObject({ firstResponse: 'met', resolve: 'met', overall: 'met' });
  });
});

describe.skipIf(!url)('M11 ticket CSKH (cần TEST_DATABASE_URL)', () => {
  let db: Db;
  const suffix = Date.now().toString(36);
  let tenantId: string;
  let owner: Actor;
  const tx = <R>(fn: (t: Tx) => Promise<R>) => withTenant(db, tenantId, fn);

  beforeAll(async () => {
    db = createDb({ connectionString: url, max: 3 });
    await migrate(db);
    await seedDemo(db);
    const r = await withSystem(db, (t) => signupTenant(t, { name: `Shop CSKH ${suffix}`, ownerEmail: `chu.${suffix}@m11.vn`, ownerName: 'Chủ CSKH' }));
    tenantId = r.tenant.id;
    owner = { type: 'user', id: r.owner!.id };
    // Cửa hàng mở cả tuần 8h–17h để hạn SLA dễ đoán
    const day = ['08:00', '17:00'];
    await withSystem(db, (t) => t.updateTable('tenants').set({ business_hours: JSON.stringify({ mon: day, tue: day, wed: day, thu: day, fri: day, sat: day, sun: day }) as never, status: 'active' }).where('id', '=', tenantId).execute());
  });
  afterAll(async () => { await db?.destroy(); });

  it('tạo ticket tự phân loại, hạn SLA theo giờ làm việc; trả lời khách tính phản hồi đầu; đổi ưu tiên tính lại hạn', async () => {
    const c = await tx((t) => createContact(t, tenantId, CreateContactInput.parse({ fullName: `Khách KN ${suffix}` }), owner));
    const at = new Date('2026-12-05T02:00:00Z'); // 9h giờ VN
    const k = await tx((t) => createTicket(t, tenantId, { subject: 'Áo giao bị rách', description: 'Mở hộp thấy áo rách ở vai, thất vọng quá', contactId: c.id }, owner, { now: at }));
    expect(k.code).toMatch(/^TK\d{6}[A-Z0-9]{5}$/);
    expect(k).toMatchObject({ kind: 'complaint', priority: 'high', category: 'Chất lượng sản phẩm', status: 'new', assignee_id: owner.id });
    // high: phản hồi đầu 60 phút, xử lý 480 phút làm việc (9h + 8 tiếng = 17h, đúng giờ đóng cửa)
    expect(new Date(k.first_response_due!).toISOString()).toBe('2026-12-05T03:00:00.000Z');
    expect(new Date(k.resolve_due!).toISOString()).toBe('2026-12-05T10:00:00.000Z');
    expect(k.events.map((e) => e.kind)).toEqual(['status']);

    await tx((t) => addTicketComment(t, tenantId, k.id, { body: 'Đã hỏi kho', internal: true }, owner, { now: new Date('2026-12-05T02:10:00Z') }));
    expect((await tx((t) => getTicket(t, k.id))).first_responded_at).toBeNull();
    const replied = await tx((t) => addTicketComment(t, tenantId, k.id, { body: 'Dạ em xin lỗi, em đổi áo mới cho anh/chị ạ', internal: false }, owner, { now: new Date('2026-12-05T02:20:00Z') }));
    expect(replied.status).toBe('open');
    expect(new Date(replied.first_responded_at!).toISOString()).toBe('2026-12-05T02:20:00.000Z');

    const up = await tx((t) => updateTicket(t, tenantId, k.id, { priority: 'urgent', kind: 'exchange' }, owner));
    expect(up.kind).toBe('exchange');
    // urgent: xử lý 240 phút từ lúc tạo
    expect(new Date(up.resolve_due!).toISOString()).toBe('2026-12-05T06:00:00.000Z');
    // Phản hồi đầu đã xong thì không đổi hạn phản hồi
    expect(new Date(up.first_response_due!).toISOString()).toBe('2026-12-05T03:00:00.000Z');

    const tl = await tx((t) => t.selectFrom('timeline_events').select('kind').where('contact_id', '=', c.id).execute());
    expect(tl.map((x) => x.kind)).toEqual(expect.arrayContaining(['ticket.created', 'ticket.replied']));
  });

  it('quét SLA báo trễ một lần mỗi mốc; lọc ticket trễ hạn', async () => {
    const c = await tx((t) => createContact(t, tenantId, CreateContactInput.parse({ fullName: `Khách SLA ${suffix}` }), owner));
    const at = new Date('2026-12-05T02:00:00Z');
    const k = await tx((t) => createTicket(t, tenantId, { subject: 'Hỏi về đơn hàng', contactId: c.id, kind: 'question', priority: 'normal' }, owner, { now: at }));
    const later = new Date('2026-12-05T07:00:00Z'); // 14h VN: quá 240 phút phản hồi đầu
    const r1 = await tx((t) => sweepTicketSla(t, tenantId, later));
    expect(r1.breached).toBeGreaterThanOrEqual(1);
    expect((await tx((t) => sweepTicketSla(t, tenantId, later))).breached).toBe(0);
    const d = await tx((t) => getTicket(t, k.id));
    expect(d.sla_breached).toEqual(['first_response']);
    expect(d.events.some((e) => e.kind === 'sla')).toBe(true);
    const n = await tx((t) => t.selectFrom('notifications').select('title').where('user_id', '=', owner.id).where('title', 'like', `Ticket ${k.code} trễ hạn%`).execute());
    expect(n).toHaveLength(1);
    const page = await tx((t) => listTickets(t, ListQuery.parse({}), TicketFilter.parse({ sla: 'breached' }), undefined, owner.id, later));
    expect(page.items.map((i) => i.id)).toContain(k.id);
  });

  it('xử lý xong cần cách xử lý; hoàn tiền cần quyền, không quá số đã thu (lấy từ DB); đóng, mở lại; báo cáo', async () => {
    const c = await tx((t) => createContact(t, tenantId, CreateContactInput.parse({ fullName: `Khách HT ${suffix}` }), owner));
    const orderId = (await tx((t) => t.insertInto('orders').values({
      tenant_id: tenantId, id: crypto.randomUUID(), code: `DH${suffix}`.slice(0, 20), contact_id: c.id, status: 'completed', total_vnd: 500_000, paid_vnd: 300_000,
    } as never).returning('id').executeTakeFirstOrThrow())).id;
    const k = await tx((t) => createTicket(t, tenantId, { subject: 'Muốn hoàn tiền vì giao thiếu hàng', contactId: c.id, orderId }, owner));
    expect(k.kind).toBe('refund');
    expect(k.order?.code).toBe(`DH${suffix}`.slice(0, 20));

    await expect(tx((t) => changeTicketStatus(t, tenantId, k.id, { status: 'resolved' }, owner))).rejects.toThrow(/cách xử lý/);
    await expect(tx((t) => changeTicketStatus(t, tenantId, k.id, { status: 'closed' }, owner))).rejects.toThrow(/đã xử lý trước/);
    const body = { status: 'resolved', resolution: 'Hoàn phần thiếu', resolutionKind: 'refund', refund: { amountVnd: 100_000, method: 'transfer' } };
    await expect(tx((t) => changeTicketStatus(t, tenantId, k.id, body, owner, { canRefund: false }))).rejects.toThrow(/quyền hoàn tiền/);
    await expect(tx((t) => changeTicketStatus(t, tenantId, k.id, { ...body, refund: { amountVnd: 400_000, method: 'transfer' } }, owner, { canRefund: true }))).rejects.toThrow(/tối đa/);
    const done = await tx((t) => changeTicketStatus(t, tenantId, k.id, body, owner, { canRefund: true }));
    expect(done).toMatchObject({ status: 'resolved', resolution_kind: 'refund' });
    expect(Number(done.refund_vnd)).toBe(100_000);
    expect(done.first_responded_at).not.toBeNull();
    const o = await tx((t) => t.selectFrom('orders').select('paid_vnd').where('id', '=', orderId).executeTakeFirstOrThrow());
    expect(Number(o.paid_vnd)).toBe(200_000);

    const closed = await tx((t) => changeTicketStatus(t, tenantId, k.id, { status: 'closed' }, owner));
    expect(closed.closed_at).not.toBeNull();
    await expect(tx((t) => addTicketComment(t, tenantId, k.id, { body: 'x', internal: true }, owner))).rejects.toThrow(/đã đóng/);
    const reopened = await tx((t) => changeTicketStatus(t, tenantId, k.id, { status: 'open' }, owner));
    expect(reopened).toMatchObject({ status: 'open', resolved_at: null, closed_at: null });

    const rep = await tx((t) => ticketReport(t, { days: 30 }));
    expect(rep.created).toBeGreaterThanOrEqual(3);
    expect(rep.refundVnd).toBe(100_000);
    expect(rep.byKind.find((x) => x.kind === 'refund')?.n).toBeGreaterThanOrEqual(1);
  });

  it('cài đặt SLA; tắt tự phân loại thì để loại khác; khách khác đơn thì từ chối', async () => {
    await expect(tx((t) => updateTicketSettings(t, tenantId, { sla: { urgent: { firstResponse: 60, resolve: 30 }, high: { firstResponse: 60, resolve: 480 }, normal: { firstResponse: 240, resolve: 1440 }, low: { firstResponse: 480, resolve: 2880 } } }, owner))).rejects.toThrow();
    await tx((t) => updateTicketSettings(t, tenantId, { autoClassify: false }, owner));
    const c = await tx((t) => createContact(t, tenantId, CreateContactInput.parse({ fullName: `Khách CĐ ${suffix}` }), owner));
    const k = await tx((t) => createTicket(t, tenantId, { subject: 'Áo bị rách, muốn hoàn tiền', contactId: c.id }, owner));
    expect(k).toMatchObject({ kind: 'other', priority: 'normal', triage: null });
    const other = await tx((t) => createContact(t, tenantId, CreateContactInput.parse({ fullName: `Khách khác ${suffix}` }), owner));
    const orderId = (await tx((t) => t.insertInto('orders').values({ tenant_id: tenantId, id: crypto.randomUUID(), code: `DX${suffix}`.slice(0, 20), contact_id: other.id, status: 'completed', total_vnd: 1, paid_vnd: 0 } as never).returning('id').executeTakeFirstOrThrow())).id;
    await expect(tx((t) => createTicket(t, tenantId, { subject: 'Sai đơn', contactId: c.id, orderId }, owner))).rejects.toThrow(/không thuộc khách/);
    await tx((t) => updateTicketSettings(t, tenantId, {}, owner));
  });
});
