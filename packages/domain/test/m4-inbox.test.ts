import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, migrate, newId, seedDemo, withTenant, DEMO_TENANT_ID, type Db, type Tx } from '@crm/db';
import { Topics, type Actor } from '@crm/contracts';
import {
  addNote, assignConversation, claimConversation, closeConversation, inboxCounts, InboxSettings, listInbox, markConversationRead, recordInbound, renderCanned,
  requestReply, returnToAi, saveCanned, saveConnectedAccount, saveDraftReply, saveInboxSettings, saveLabel, sendDraft, setConversationLabels, sweepInbox, takeOver,
} from '../src';

const url = process.env.TEST_DATABASE_URL;
const T = DEMO_TENANT_ID;
const MIN = 60_000;

describe('M4 bước 2: cấu hình hộp thư', () => {
  it('mặc định theo Q2–Q5: không tự giao, SLA 5 phút, tự đóng 24 giờ, mở lại trong 7 ngày, không tự trả lại AI', () => {
    const s = InboxSettings.parse({});
    expect(s.assignment).toMatchObject({ mode: 'none', preferContactOwner: true });
    expect(s.sla).toMatchObject({ enabled: true, firstResponseMinutes: 5, escalateMultiplier: 2 });
    expect(s).toMatchObject({ autoCloseHours: 24, reopenDays: 7, autoReturnToAiMinutes: null });
  });
});

describe.skipIf(!url)('M4 bước 2: làm việc nhóm trong hộp thư (cần TEST_DATABASE_URL)', () => {
  let db: Db;
  const tx = <R>(fn: (t: Tx) => Promise<R>) => withTenant(db, T, fn);
  const run = Date.now().toString(36);
  const branchId = newId(), teamId = newId(), u1 = newId(), u2 = newId(), owner = newId();
  const A1: Actor = { type: 'user', id: u1 };
  const A2: Actor = { type: 'user', id: u2 };
  const OWNER: Actor = { type: 'user', id: owner };
  const oa = `oa-inbox-${run}`;
  let n = 0;
  const inbound = (user: string, text = 'chào shop') => tx((t) => recordInbound(t, T, { channel: 'zalo', externalUserId: user, externalMessageId: `ib-${run}-${n++}`, text, accountExternalId: oa }));
  const conv = (id: string) => tx((t) => t.selectFrom('conversations').selectAll().where('id', '=', id).executeTakeFirstOrThrow());
  const sends = (id: string) => tx((t) => t.selectFrom('outbox').select('payload').where('topic', '=', Topics.MessageSendRequested).execute())
    .then((r) => r.filter((x) => JSON.stringify(x.payload).includes(id)).length);

  beforeAll(async () => {
    db = createDb({ connectionString: url, max: 3 });
    await migrate(db);
    await seedDemo(db);
    await tx(async (t) => {
      await t.insertInto('branches').values({ tenant_id: T, id: branchId, name: `CN hộp thư ${run}` }).execute();
      await t.insertInto('teams').values({ tenant_id: T, id: teamId, branch_id: branchId, name: `Nhóm chat ${run}`, leader_id: owner }).execute();
      for (const [id, name, team] of [[u1, 'Chat A', teamId], [u2, 'Chat B', teamId], [owner, 'Trưởng nhóm chat', null]] as const) {
        await t.insertInto('users').values({ tenant_id: T, id, email: `${id}@inbox.test`, full_name: `${name} ${run}`, role: 'sales', branch_id: branchId, team_id: team, external_id: null, status: 'active', last_seen_at: new Date() }).execute();
      }
      await saveConnectedAccount(t, T, { channel: 'zalo', adapter: 'mock-zalo', externalId: oa, name: `OA ${run}`, branchId, seal: (id) => `sealed:${id}` }, OWNER);
    });
  });
  afterAll(async () => { await db?.destroy(); });

  it('Q2: không có quy tắc thì để trống; bật xoay vòng thì giao lần lượt trong nhóm; khách có người phụ trách thì giao thẳng', async () => {
    const a = await inbound(`u-none-${run}`);
    expect((await conv(a.conversationId)).assignee_id).toBeNull();

    await tx((t) => saveInboxSettings(t, T, branchId, { assignment: { mode: 'round_robin', teamId }, sla: { businessHoursOnly: false } }, OWNER));
    const b = await inbound(`u-rr1-${run}`);
    const c = await inbound(`u-rr2-${run}`);
    const got = [(await conv(b.conversationId)).assignee_id, (await conv(c.conversationId)).assignee_id];
    expect(new Set(got)).toEqual(new Set([u1, u2]));

    await tx((t) => t.updateTable('contacts').set({ owner_id: u2 }).where('id', '=', b.contactId).execute());
    await tx((t) => closeConversation(t, T, b.conversationId, A1));
    await tx((t) => t.updateTable('conversations').set({ closed_at: new Date(Date.now() - 10 * 86_400_000) }).where('id', '=', b.conversationId).execute());
    const b2 = await inbound(`u-rr1-${run}`, 'quay lại sau 10 ngày');
    expect(b2.conversationId).not.toBe(b.conversationId);
    expect((await conv(b2.conversationId)).assignee_id).toBe(u2);
  });

  it('Q3: khách nhắn lại trong 7 ngày thì mở lại hội thoại cũ', async () => {
    const a = await inbound(`u-reopen-${run}`);
    await tx((t) => closeConversation(t, T, a.conversationId, A1));
    const again = await inbound(`u-reopen-${run}`, 'em hỏi thêm');
    expect(again.conversationId).toBe(a.conversationId);
    expect((await conv(a.conversationId)).status).toBe('open');
  });

  it('nhận, chuyển có lý do (báo người nhận), I02 phạm vi: nhân viên chi nhánh thấy hội thoại chưa giao của chi nhánh', async () => {
    await tx((t) => saveInboxSettings(t, T, branchId, { assignment: { mode: 'none' }, sla: { businessHoursOnly: false } }, OWNER));
    const a = await inbound(`u-claim-${run}`);
    const access = { scope: 'own' as const, userId: u1, branchId };
    const before = await tx((t) => listInbox(t, { tab: 'unassigned' }, u1, access));
    expect(before.items.map((i) => i.id)).toContain(a.conversationId);
    await tx((t) => claimConversation(t, T, a.conversationId, A1));
    await expect(tx((t) => claimConversation(t, T, a.conversationId, A2))).rejects.toThrow(/đã giao/);
    await tx((t) => assignConversation(t, T, a.conversationId, { userId: u2, reason: 'khách hỏi kỹ thuật' }, A1));
    expect((await conv(a.conversationId)).assignee_id).toBe(u2);
    const notif = await tx((t) => t.selectFrom('notifications').select('title').where('user_id', '=', u2).orderBy('created_at', 'desc').executeTakeFirst());
    expect(notif?.title).toMatch(/được giao hội thoại/);
    const lines = await tx((t) => t.selectFrom('messages').select('text').where('conversation_id', '=', a.conversationId).where('kind', '=', 'system').execute());
    expect(lines.map((l) => l.text).join('\n')).toMatch(/chuyển từ .*khách hỏi kỹ thuật/);
    // Người ngoài chi nhánh, phạm vi own: không thấy hội thoại đã giao cho người khác
    const outsider = await tx((t) => listInbox(t, {}, newId(), { scope: 'own', userId: newId(), branchId: null }));
    expect(outsider.items.map((i) => i.id)).not.toContain(a.conversationId);
  });

  it('I07: ghi chú nội bộ không bao giờ phát lệnh gửi; @ báo đồng nghiệp', async () => {
    const a = await inbound(`u-note-${run}`);
    const { messageId } = await tx((t) => addNote(t, T, a.conversationId, { text: `@Chat B xem giúp`, mentions: [u2] }, A1));
    expect(await sends(messageId)).toBe(0);
    const m = await tx((t) => t.selectFrom('messages').select(['kind', 'status', 'mentions']).where('id', '=', messageId).executeTakeFirstOrThrow());
    expect(m).toMatchObject({ kind: 'note', status: 'internal', mentions: [u2] });
    const notif = await tx((t) => t.selectFrom('notifications').select('title').where('user_id', '=', u2).where('title', 'like', '%nhắc bạn%').executeTakeFirst());
    expect(notif).toBeTruthy();
  });

  it('chưa đọc theo từng người; nhãn lọc được', async () => {
    const a = await inbound(`u-unread-${run}`);
    await tx((t) => claimConversation(t, T, a.conversationId, A1));
    await inbound(`u-unread-${run}`, 'tin thứ hai');
    const l1 = await tx((t) => listInbox(t, { tab: 'mine' }, u1));
    expect(l1.items.find((i) => i.id === a.conversationId)?.unread).toBe(2);
    expect((await tx((t) => inboxCounts(t, u1))).mineUnread).toBeGreaterThan(0);
    await tx((t) => markConversationRead(t, T, a.conversationId, u1));
    const l2 = await tx((t) => listInbox(t, { tab: 'mine', unread: true }, u1));
    expect(l2.items.map((i) => i.id)).not.toContain(a.conversationId);

    const label = await tx((t) => saveLabel(t, T, null, { name: `Hỏi giá ${run}`, color: 'gold' }, OWNER));
    await expect(tx((t) => saveLabel(t, T, null, { name: `hỏi giá ${run}` }, OWNER))).rejects.toThrow(/Đã có nhãn/);
    await tx((t) => setConversationLabels(t, T, a.conversationId, [label.id], A1));
    const byLabel = await tx((t) => listInbox(t, { labelId: label.id }, u1));
    expect(byLabel.items.map((i) => i.id)).toEqual([a.conversationId]);
    expect(byLabel.items[0]!.labels[0]!.name).toBe(`Hỏi giá ${run}`);
  });

  it('trả lời mẫu: điền tên khách, tên nhân viên; mẫu chung cần quyền điều phối', async () => {
    const a = await inbound(`u-canned-${run}`);
    await tx((t) => t.updateTable('contacts').set({ full_name: `Chị Hoa ${run}` }).where('id', '=', a.contactId).execute());
    await expect(tx((t) => saveCanned(t, T, null, { title: 'Chào', shortcut: `chao${run}`, body: 'x', scope: 'shared' }, A1, false))).rejects.toThrow(/mẫu dùng chung/);
    const c = await tx((t) => saveCanned(t, T, null, { title: 'Chào', shortcut: `chao${run}`, body: 'Dạ chào {ten_khach}, em là {ten_nhan_vien}. {link_thanh_toan}', scope: 'personal' }, A1, false));
    const r = await tx((t) => renderCanned(t, a.conversationId, c.body, u1));
    expect(r.text).toBe(`Dạ chào Chị Hoa ${run}, em là Chat A ${run}. `);
    expect(r.missing).toEqual(['link_thanh_toan']);
  });

  it('Q5: nhân viên trả lời thì sang chế độ người; duyệt nháp AI không tính là tiếp quản; trả lại AI', async () => {
    const a = await inbound(`u-mode-${run}`);
    const { messageId } = await tx((t) => saveDraftReply(t, T, a.conversationId, 'Dạ còn hàng ạ', 'sales_chat'));
    await tx((t) => sendDraft(t, T, messageId, A1));
    expect((await conv(a.conversationId)).mode).toBe('ai');
    await tx((t) => requestReply(t, T, a.conversationId, 'Em kiểm tra lại cho chị nhé', A1));
    const c = await conv(a.conversationId);
    expect(c).toMatchObject({ mode: 'human', assignee_id: u1 });
    expect(c.first_response_at).not.toBeNull();
    await tx((t) => returnToAi(t, T, a.conversationId, A1));
    expect((await conv(a.conversationId)).mode).toBe('ai');
    await tx((t) => takeOver(t, T, a.conversationId, A2));
    expect((await conv(a.conversationId)).mode).toBe('human');
  });

  it('IB-11: cần người thì đếm hạn; quá hạn nhắc người phụ trách, quá gấp đôi nhắc trưởng nhóm; trả lời thì dừng đếm', async () => {
    const a = await inbound(`u-sla-${run}`);
    await tx((t) => claimConversation(t, T, a.conversationId, A1));
    await tx((t) => takeOver(t, T, a.conversationId, A1));
    await inbound(`u-sla-${run}`, 'shop ơi?');
    const c = await conv(a.conversationId);
    expect(c.response_due_at).not.toBeNull();
    // Hạn trả lời tiếp 15 phút: giả lập đã qua 16 phút, rồi 31 phút
    const t16 = new Date(new Date(c.last_inbound_at!).getTime() + 16 * MIN);
    await tx((t) => sweepInbox(t, T, t16));
    expect((await conv(a.conversationId)).sla_reminded_at).not.toBeNull();
    const t31 = new Date(new Date(c.last_inbound_at!).getTime() + 31 * MIN);
    await tx((t) => sweepInbox(t, T, t31));
    expect((await conv(a.conversationId)).sla_escalated_at).not.toBeNull();
    const toLeader = await tx((t) => t.selectFrom('notifications').select('title').where('user_id', '=', owner).where('title', 'like', '%chờ quá lâu%').executeTakeFirst());
    expect(toLeader).toBeTruthy();
    await tx((t) => requestReply(t, T, a.conversationId, 'Dạ em đây', A1));
    expect((await conv(a.conversationId)).response_due_at).toBeNull();
  });

  it('tự đóng hội thoại im lặng quá 24 giờ', async () => {
    const a = await inbound(`u-idle-${run}`);
    await tx((t) => t.updateTable('conversations').set({ last_message_at: new Date(Date.now() - 25 * 3_600_000) }).where('id', '=', a.conversationId).execute());
    await tx((t) => sweepInbox(t, T));
    expect((await conv(a.conversationId)).status).toBe('closed');
  });
});
