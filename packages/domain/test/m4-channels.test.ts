import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, migrate, seedDemo, withTenant, DEMO_TENANT_ID, type Db } from '@crm/db';
import type { Actor } from '@crm/contracts';
import {
  conversationWindow, createWebchat, fileLinkToken, listChannelAccounts, markSeen, recordInbound, requestReply, resendMessage, saveConnectedAccount,
  sendWindow, updateChannelAccount, verifyFileLinkToken,
} from '../src';

const url = process.env.TEST_DATABASE_URL;
const T = DEMO_TENANT_ID;
const owner: Actor = { type: 'user', id: '00000000-0000-0000-0000-0000000000a1' };
const H = 3600_000;

describe('M4: cửa sổ gửi theo kênh (I03)', () => {
  const now = new Date('2026-12-05T00:00:00Z');
  const ago = (h: number) => new Date(now.getTime() - h * H);
  it('Zalo 7 ngày; Messenger 24 giờ, nhân viên tới 7 ngày bằng HUMAN_AGENT; webchat không giới hạn', () => {
    expect(sendWindow({ channel: 'zalo', lastInboundAt: ago(167), byHuman: false, now }).open).toBe(true);
    expect(sendWindow({ channel: 'zalo', lastInboundAt: ago(169), byHuman: true, now }).open).toBe(false);
    expect(sendWindow({ channel: 'messenger', lastInboundAt: ago(23), byHuman: false, now })).toMatchObject({ open: true, humanAgent: false });
    expect(sendWindow({ channel: 'messenger', lastInboundAt: ago(30), byHuman: false, now }).open).toBe(false);
    expect(sendWindow({ channel: 'messenger', lastInboundAt: ago(30), byHuman: true, now })).toMatchObject({ open: true, humanAgent: true });
    expect(sendWindow({ channel: 'messenger', lastInboundAt: ago(200), byHuman: true, now }).open).toBe(false);
    expect(sendWindow({ channel: 'webchat', lastInboundAt: null, byHuman: false, now }).open).toBe(true);
    expect(sendWindow({ channel: 'zalo', lastInboundAt: null, byHuman: true, now }).open).toBe(false);
  });
  it('cửa hàng chỉnh số giờ; webchat không bị đặt hạn', () => {
    expect(sendWindow({ channel: 'zalo', lastInboundAt: ago(30), settings: { sendWindowHours: 24, aiEnabled: true, askPhone: true }, byHuman: false, now }).open).toBe(false);
    expect(sendWindow({ channel: 'webchat', lastInboundAt: ago(9999), settings: { sendWindowHours: 1, aiEnabled: true, askPhone: true }, byHuman: false, now }).open).toBe(true);
  });
  it('link tệp công khai: đúng chữ ký thì mở, sai hoặc hết hạn thì từ chối', () => {
    const tok = fileLinkToken('k', T, '11111111-1111-1111-1111-111111111111', new Date(Date.now() + H));
    expect(verifyFileLinkToken('k', tok)).toEqual({ tenantId: T, attachmentId: '11111111-1111-1111-1111-111111111111' });
    expect(() => verifyFileLinkToken('k2', tok)).toThrow();
    expect(() => verifyFileLinkToken('k', fileLinkToken('k', T, 'x', new Date(Date.now() - 1000)))).toThrow();
  });
});

describe.skipIf(!url)('M4: kênh chat và luồng tin (cần TEST_DATABASE_URL)', () => {
  let db: Db;
  const tx = <R>(fn: Parameters<typeof withTenant<R>>[2]) => withTenant(db, T, fn);
  const run = Date.now().toString(36);
  let oaA: string, oaB: string;
  beforeAll(async () => {
    db = createDb({ connectionString: url, max: 3 });
    await migrate(db);
    await seedDemo(db);
    oaA = `oaA-${run}`; oaB = `oaB-${run}`;
    await tx(async (t) => {
      await saveConnectedAccount(t, T, { channel: 'zalo', adapter: 'mock-zalo', externalId: oaA, name: 'OA chi nhánh 1', seal: (id) => `sealed:${id}` }, owner);
      await saveConnectedAccount(t, T, { channel: 'zalo', adapter: 'mock-zalo', externalId: oaB, name: 'OA chi nhánh 2', seal: (id) => `sealed:${id}` }, owner);
    });
  });
  afterAll(async () => { await db?.destroy(); });

  it('kết nối lại cùng OA thì cập nhật, không tạo bản ghi mới; token mã hóa theo mã tài khoản', async () => {
    await tx((t) => saveConnectedAccount(t, T, { channel: 'zalo', adapter: 'mock-zalo', externalId: oaA, name: 'OA chi nhánh 1 (mới)', seal: (id) => `sealed2:${id}` }, owner));
    const rows = await tx((t) => t.selectFrom('channel_accounts').select(['id', 'name', 'secret_enc', 'status']).where('external_id', '=', oaA).execute());
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ name: 'OA chi nhánh 1 (mới)', secret_enc: `sealed2:${rows[0]!.id}`, status: 'connected' });
    const list = await tx((t) => listChannelAccounts(t));
    expect(JSON.stringify(list)).not.toContain('sealed');
  });

  it('I01: cùng khách nhắn hai OA thành hai hội thoại riêng; I06: tin trùng bỏ qua', async () => {
    const user = `zu-${run}`;
    const a = await tx((t) => recordInbound(t, T, { channel: 'zalo', externalUserId: user, externalMessageId: `m1-${run}`, text: 'chào OA 1', accountExternalId: oaA }));
    const b = await tx((t) => recordInbound(t, T, { channel: 'zalo', externalUserId: user, externalMessageId: `m2-${run}`, text: 'chào OA 2', accountExternalId: oaB }));
    const a2 = await tx((t) => recordInbound(t, T, { channel: 'zalo', externalUserId: user, externalMessageId: `m3-${run}`, text: 'tiếp OA 1', accountExternalId: oaA }));
    expect(a.contactId).toBe(b.contactId);
    expect(a.conversationId).not.toBe(b.conversationId);
    expect(a2.conversationId).toBe(a.conversationId);
    const dup = await tx((t) => recordInbound(t, T, { channel: 'zalo', externalUserId: user, externalMessageId: `m1-${run}`, text: 'chào OA 1', accountExternalId: oaA }));
    expect(dup.duplicate).toBe(true);
    const n = await tx((t) => t.selectFrom('messages').select((eb) => eb.fn.countAll<number>().as('n')).where('conversation_id', '=', a.conversationId).where('direction', '=', 'in').executeTakeFirstOrThrow());
    expect(Number(n.n)).toBe(2);
  });

  it('tin ảnh lưu loại và tệp; trả lời, đã xem, hết cửa sổ thì chặn', async () => {
    const user = `zimg-${run}`;
    const r = await tx((t) => recordInbound(t, T, { channel: 'zalo', externalUserId: user, externalMessageId: `img-${run}`, text: '', accountExternalId: oaA, attachments: [{ type: 'image', url: 'https://zalo.cdn/a.jpg' }] }));
    const m = await tx((t) => t.selectFrom('messages').select(['kind', 'attachments']).where('id', '=', r.messageId).executeTakeFirstOrThrow());
    expect(m.kind).toBe('image');
    expect((m.attachments as unknown as { url: string }[])[0]!.url).toBe('https://zalo.cdn/a.jpg');

    const { messageId } = await tx((t) => requestReply(t, T, r.conversationId, 'Dạ shop nhận được ảnh', owner));
    await tx((t) => t.updateTable('messages').set({ status: 'sent', external_id: `ext-${run}`, sent_at: new Date() }).where('id', '=', messageId).execute());
    const seen = await tx((t) => markSeen(t, { channel: 'zalo', externalUserId: user, externalMessageIds: [`ext-${run}`], at: new Date().toISOString() }));
    expect(seen).toBe(1);

    // Khách im lặng 8 ngày: hết 7 ngày của Zalo thì không gửi được
    await tx((t) => t.updateTable('conversations').set({ last_inbound_at: new Date(Date.now() - 8 * 24 * H) }).where('id', '=', r.conversationId).execute());
    const conv = await tx((t) => t.selectFrom('conversations').selectAll().where('id', '=', r.conversationId).executeTakeFirstOrThrow());
    expect((await tx((t) => conversationWindow(t, conv, true))).open).toBe(false);
    await expect(tx((t) => requestReply(t, T, r.conversationId, 'còn đó không ạ', owner))).rejects.toThrow(/quá thời hạn/);
  });

  it('gửi lại chỉ cho tin lỗi, đưa về hàng chờ', async () => {
    const r = await tx((t) => recordInbound(t, T, { channel: 'zalo', externalUserId: `zr-${run}`, externalMessageId: `r-${run}`, text: 'hỏi', accountExternalId: oaB }));
    const { messageId } = await tx((t) => requestReply(t, T, r.conversationId, 'trả lời', owner));
    await expect(tx((t) => resendMessage(t, T, messageId, owner))).rejects.toThrow(/tin bị lỗi/);
    await tx((t) => t.updateTable('messages').set({ status: 'failed', error: 'Token hết hạn' }).where('id', '=', messageId).execute());
    await tx((t) => resendMessage(t, T, messageId, owner));
    const m = await tx((t) => t.selectFrom('messages').select(['status', 'error']).where('id', '=', messageId).executeTakeFirstOrThrow());
    expect(m).toEqual({ status: 'queued', error: null });
  });

  it('webchat: khóa nhúng riêng, cấu hình lưu được, khách mới thuộc chi nhánh của kênh', async () => {
    const branch = await tx((t) => t.selectFrom('branches').select('id').executeTakeFirst());
    const w = await tx((t) => createWebchat(t, T, { name: `Web ${run}`, branchId: branch?.id ?? null, settings: { widgetColor: '#ff0000' } }, owner));
    expect(w.external_id).toMatch(/^wc_/);
    const upd = await tx((t) => updateChannelAccount(t, T, w.id, { settings: { greeting: 'Chào bạn', widgetColor: null } }, owner));
    expect(upd.settings.greeting).toBe('Chào bạn');
    expect(upd.settings.widgetColor).toBeUndefined();
    const r = await tx((t) => recordInbound(t, T, { channel: 'webchat', externalUserId: `visitor${run}abcdefgh`, externalMessageId: `wc-${run}`, text: 'tư vấn giúp mình', accountExternalId: w.external_id }));
    const c = await tx((t) => t.selectFrom('contacts').select('branch_id').where('id', '=', r.contactId).executeTakeFirstOrThrow());
    expect(c.branch_id).toBe(branch?.id ?? null);
    const conv = await tx((t) => t.selectFrom('conversations').selectAll().where('id', '=', r.conversationId).executeTakeFirstOrThrow());
    expect(conv.channel_account_id).toBe(w.id);
    expect((await tx((t) => conversationWindow(t, conv, false))).open).toBe(true);
  });
});
