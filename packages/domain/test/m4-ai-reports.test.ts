import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, migrate, withSystem, withTenant, type Db, type Tx } from '@crm/db';
import { Topics, type Actor } from '@crm/contracts';
import {
  addNote, cleanAiText, closeConversation, conversationContext, handoffToHuman, inboxReport, InboxSettings, nextOpening, recordInbound, requestReply,
  saveConversationSummary, saveConnectedAccount, saveDraftReply, saveInboxSettings, signupTenant, vnToday,
} from '../src';

const url = process.env.TEST_DATABASE_URL;

describe('M4 bước 3: tin ngoài giờ, làm sạch đầu ra AI (không cần DB)', () => {
  it('mặc định tắt tin ngoài giờ; chỉ gửi khi không có AI trả lời, mỗi 12 giờ một lần', () => {
    expect(InboxSettings.parse({}).outOfHours).toMatchObject({ enabled: false, onlyWhenNoAi: true, repeatHours: 12 });
  });
  it('lần mở cửa kế tiếp theo giờ Việt Nam', () => {
    const hours = { mon: ['08:00', '17:30'], tue: ['08:00', '17:30'] } as const;
    // 2026-12-07 là thứ 2: 22:00 tối thứ 2 (15:00Z) → 8:00 sáng mai (thứ 3)
    expect(nextOpening(new Date('2026-12-07T15:00:00Z'), hours as never)).toBe('8:00 sáng mai');
    // 6:00 sáng thứ 2 (23:00Z Chủ nhật) → 8:00 hôm nay
    expect(nextOpening(new Date('2026-12-06T23:00:00Z'), hours as never)).toBe('8:00 hôm nay');
    // 22:00 thứ 3 → thứ 2 tuần sau
    expect(nextOpening(new Date('2026-12-08T15:00:00Z'), hours as never)).toBe('8:00 thứ 2');
  });
  it('bỏ tiền tố, nháy kép của câu trả lời AI', () => {
    expect(cleanAiText('Nhân viên: "Dạ em chào chị"')).toBe('Dạ em chào chị');
  });
});

describe.skipIf(!url)('M4 bước 3: số liệu phản hồi, tóm tắt, báo cáo hộp thư (cần TEST_DATABASE_URL)', () => {
  let db: Db;
  let T: string;
  let owner: Actor;
  const run = Date.now().toString(36);
  const oa = `oa-ai-${run}`;
  let n = 0;
  const tx = <R>(fn: (t: Tx) => Promise<R>) => withTenant(db, T, fn);
  const inbound = (user: string, text = 'chào shop') => tx((t) => recordInbound(t, T, { channel: 'zalo', externalUserId: user, externalMessageId: `ai-${run}-${n++}`, text, accountExternalId: oa }));
  const conv = (id: string) => tx((t) => t.selectFrom('conversations').selectAll().where('id', '=', id).executeTakeFirstOrThrow());
  const outMsgs = (id: string) => tx((t) => t.selectFrom('messages').select(['sender_type', 'sender_id', 'text']).where('conversation_id', '=', id).where('direction', '=', 'out').where('kind', '!=', 'system').execute());

  beforeAll(async () => {
    db = createDb({ connectionString: url, max: 3 });
    await migrate(db);
    const r = await withSystem(db, (t) => signupTenant(t, { name: `Hộp thư AI ${run}`, ownerEmail: `ai.${run}@inbox.vn`, ownerName: 'Chủ', industry: 'retail' }));
    T = r.tenant.id;
    owner = { type: 'user', id: r.owner!.id };
    await tx(async (t) => {
      await saveConnectedAccount(t, T, { channel: 'zalo', adapter: 'mock-zalo', externalId: oa, name: `OA ${run}`, seal: (id) => `sealed:${id}` }, owner);
    });
  });
  afterAll(async () => { await db?.destroy(); });

  it('ngoài giờ, AI tắt: gửi một tin báo giờ mở cửa, khách nhắn tiếp trong 12 giờ thì không gửi lại', async () => {
    // Chỉ mở 1 phút sáng Chủ nhật: gần như luôn ngoài giờ
    await tx((t) => t.updateTable('tenants').set({ business_hours: JSON.stringify({ sun: ['00:00', '00:01'] }) as never }).where('id', '=', T).execute());
    await tx((t) => saveInboxSettings(t, T, null, { outOfHours: { enabled: true } }, owner));
    const a = await inbound(`u-ooh-${run}`, 'shop ơi còn hàng không');
    const out = await outMsgs(a.conversationId);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ sender_type: 'system', sender_id: 'out-of-hours' });
    expect(out[0]!.text).toContain(`Hộp thư AI ${run}`);
    expect(out[0]!.text).toMatch(/0:00 (sáng mai|Chủ nhật|hôm nay)/);
    await inbound(`u-ooh-${run}`, 'shop ơi');
    expect(await outMsgs(a.conversationId)).toHaveLength(1);
    // Tin tự động không tính là nhân viên trả lời: khách vẫn đang chờ người
    expect((await conv(a.conversationId)).waiting_since).not.toBeNull();
    await tx((t) => saveInboxSettings(t, T, null, { outOfHours: { enabled: false } }, owner));
  });

  it('đo thời gian phản hồi: trả lời xóa mốc chờ, cộng số lần; trả lời sau hạn tính quá hạn; đóng khi còn quá hạn cũng tính', async () => {
    const a = await inbound(`u-resp-${run}`);
    const c0 = await conv(a.conversationId);
    expect(c0.waiting_since).not.toBeNull();
    // Giả lập khách đã chờ 10 phút, hạn đã qua
    await tx((t) => t.updateTable('conversations').set({ waiting_since: new Date(Date.now() - 600_000), response_due_at: new Date(Date.now() - 60_000) }).where('id', '=', a.conversationId).execute());
    await tx((t) => requestReply(t, T, a.conversationId, 'Dạ em chào anh', owner));
    const c1 = await conv(a.conversationId);
    expect(c1.waiting_since).toBeNull();
    expect(c1.response_count).toBe(1);
    expect(c1.first_response_seconds).toBeGreaterThanOrEqual(599);
    expect(c1.sla_breaches).toBe(1);
    // Khách nhắn tiếp, nhân viên trả lời đúng hạn: số lần cộng, lần phản hồi đầu giữ nguyên
    await inbound(`u-resp-${run}`, 'cảm ơn');
    await tx((t) => requestReply(t, T, a.conversationId, 'Dạ vâng', owner));
    const c2 = await conv(a.conversationId);
    expect(c2.response_count).toBe(2);
    expect(c2.first_response_seconds).toBe(c1.first_response_seconds);
    expect(c2.sla_breaches).toBe(1);

    const b = await inbound(`u-close-${run}`);
    await tx((t) => t.updateTable('conversations').set({ response_due_at: new Date(Date.now() - 60_000) }).where('id', '=', b.conversationId).execute());
    await tx((t) => closeConversation(t, T, b.conversationId, owner));
    expect((await conv(b.conversationId)).sla_breaches).toBe(1);
  });

  it('chuyển người: ghi mốc, xóa tóm tắt cũ, phát sự kiện để worker tóm tắt; ngữ cảnh AI không có ghi chú nội bộ, nháp, SĐT', async () => {
    const a = await inbound(`u-hand-${run}`, 'tôi muốn khiếu nại đơn hàng, gọi tôi 0912345678');
    await tx((t) => saveConversationSummary(t, T, a.conversationId, 'tóm tắt cũ', owner));
    await tx((t) => addNote(t, T, a.conversationId, { text: 'ghi chú nội bộ bí mật' }, owner));
    await tx((t) => saveDraftReply(t, T, a.conversationId, 'nháp chưa gửi', 'sales_chat'));
    await tx((t) => handoffToHuman(t, T, a.conversationId, 'Khách yêu cầu gặp nhân viên', { type: 'agent', id: 'sales_chat' }));
    const c = await conv(a.conversationId);
    expect(c.handed_off_at).not.toBeNull();
    expect(c.summary).toBeNull();
    const ev = await tx((t) => t.selectFrom('outbox').select('payload').where('topic', '=', Topics.ConversationUpdated).execute());
    expect(ev.some((e) => JSON.stringify(e.payload).includes(a.conversationId) && JSON.stringify(e.payload).includes('"handoff"'))).toBe(true);

    const ctx = await tx((t) => conversationContext(t, a.conversationId));
    expect(ctx.transcript).toContain('Khách: tôi muốn khiếu nại');
    expect(ctx.transcript).not.toContain('bí mật');
    expect(ctx.transcript).not.toContain('nháp chưa gửi');
    expect(ctx.transcript).not.toContain('AI chuyển nhân viên');
    // Phạm vi "own": nhân viên khác không lấy được ngữ cảnh hội thoại của khách người khác
    // (khách chưa ai phụ trách có hội thoại chưa giao thì ai cũng nhận được, nên gán người phụ trách trước)
    await tx((t) => t.updateTable('contacts').set({ owner_id: owner.id }).where('id', '=', a.contactId).execute());
    await expect(tx((t) => conversationContext(t, a.conversationId, { scope: 'own', userId: crypto.randomUUID() }))).rejects.toThrow(/hội thoại/);

    const s = await tx((t) => saveConversationSummary(t, T, a.conversationId, '- Khách khiếu nại đơn hàng', { type: 'agent', id: 'copilot' }));
    expect(s.summary).toBe('- Khách khiếu nại đơn hàng');
    expect((await conv(a.conversationId)).summary_at).not.toBeNull();
  });

  it('báo cáo hộp thư: tổng, chuyển người, có người trả lời, quá hạn, theo kênh, theo nhân viên, theo ngày', async () => {
    const today = vnToday();
    const r = await tx((t) => inboxReport(t, { from: today, to: today }));
    expect(r.totals.total).toBeGreaterThanOrEqual(4);
    expect(r.totals.handedOff).toBe(1);
    expect(r.totals.human).toBeGreaterThanOrEqual(1);
    expect(r.totals.responses).toBe(2);
    expect(r.totals.slaBreaches).toBeGreaterThanOrEqual(2);
    expect(r.totals.medianFirstResponseSeconds).toBeGreaterThanOrEqual(599);
    expect(r.byChannel[0]).toMatchObject({ channel: 'zalo' });
    expect(r.byStaff.find((x) => x.userId === owner.id)?.responses).toBe(2);
    expect(r.byDay).toEqual([expect.objectContaining({ day: today })]);
    // Phạm vi own của người khác: không thấy gì (khách hôm nay đều đã có người phụ trách)
    await tx((t) => t.updateTable('contacts').set({ owner_id: owner.id }).where('owner_id', 'is', null)
      .where('id', 'in', t.selectFrom('conversations').select('contact_id').where('created_at', '>=', new Date(Date.now() - 86_400_000))).execute());
    const none = await tx((t) => inboxReport(t, { from: today, to: today }, { scope: 'own', userId: crypto.randomUUID() }));
    expect(none.totals.total).toBe(0);
    await expect(tx((t) => inboxReport(t, { from: today, to: '2020-01-01' }))).rejects.toThrow(/sau ngày bắt đầu/);
  });
});
