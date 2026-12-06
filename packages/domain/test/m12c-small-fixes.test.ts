import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, migrate, newId, seedDemo, withSystem, withTenant, DEMO_TENANT_ID, type Db, type Tx } from '@crm/db';
import type { Actor } from '@crm/contracts';
import {
  attachInboundMedia, dbFileStore, heartbeat, isOnDuty, listAttachments, logWebhook, purgeWebhookLogs, recordInbound, saveConnectedAccount, saveInboxSettings,
  json, scrubError, setPresence, connectionStatuses, saveConnectionCheck,
} from '../src';

const url = process.env.TEST_DATABASE_URL;
const T = DEMO_TENANT_ID;

describe('M12c (không cần DB)', () => {
  it('đang trực: tự bật và có tín hiệu trong 10 phút', () => {
    const now = new Date('2026-12-05T10:00:00Z');
    expect(isOnDuty({ presence: 'on_duty', last_seen_at: new Date('2026-12-05T09:51:00Z') }, now)).toBe(true);
    expect(isOnDuty({ presence: 'on_duty', last_seen_at: new Date('2026-12-05T09:49:00Z') }, now)).toBe(false);
    expect(isOnDuty({ presence: 'away', last_seen_at: now }, now)).toBe(false);
    expect(isOnDuty({ presence: 'on_duty', last_seen_at: null }, now)).toBe(false);
  });
  it('lỗi webhook không lưu SĐT, email', () => {
    expect(scrubError('Khách 0912 345 678 gửi từ a.b@shop.vn lỗi')).toBe('Khách *** gửi từ *** lỗi');
  });
});

describe.skipIf(!url)('M12c: chia hội thoại theo người đang trực, tệp kênh, nhật ký webhook (cần TEST_DATABASE_URL)', () => {
  let db: Db;
  const tx = <R>(fn: (t: Tx) => Promise<R>) => withTenant(db, T, fn);
  const run = Date.now().toString(36);
  const branchId = newId(), teamId = newId(), u1 = newId(), u2 = newId(), owner = newId();
  const OWNER: Actor = { type: 'user', id: owner };
  const oa = `oa-duty-${run}`;
  let n = 0;
  const inbound = (user: string) => tx((t) => recordInbound(t, T, { channel: 'zalo', externalUserId: user, externalMessageId: `duty-${run}-${n++}`, text: 'chào shop', accountExternalId: oa }));
  const assignee = async (id: string) => (await tx((t) => t.selectFrom('conversations').select('assignee_id').where('id', '=', id).executeTakeFirstOrThrow())).assignee_id;

  beforeAll(async () => {
    db = createDb({ connectionString: url, max: 3 });
    await migrate(db);
    await seedDemo(db);
    await tx(async (t) => {
      await t.insertInto('branches').values({ tenant_id: T, id: branchId, name: `CN trực ${run}` }).execute();
      await t.insertInto('teams').values({ tenant_id: T, id: teamId, branch_id: branchId, name: `Nhóm trực ${run}`, leader_id: owner }).execute();
      for (const [id, name, team] of [[u1, 'Trực A', teamId], [u2, 'Trực B', teamId], [owner, 'Trưởng nhóm trực', null]] as const) {
        await t.insertInto('users').values({ tenant_id: T, id, email: `${id}@duty.test`, full_name: `${name} ${run}`, role: 'sales', branch_id: branchId, team_id: team, external_id: null, status: 'active' }).execute();
      }
      await saveConnectedAccount(t, T, { channel: 'zalo', adapter: 'mock-zalo', externalId: oa, name: `OA trực ${run}`, branchId, seal: (id) => `sealed:${id}` }, OWNER);
      await saveInboxSettings(t, T, branchId, { assignment: { mode: 'round_robin', teamId }, sla: { businessHoursOnly: false } }, OWNER);
    });
  });
  afterAll(async () => { await db?.destroy(); });

  it('hai nhân viên cùng nhóm, một người Tạm vắng: 4 hội thoại mới đều về người còn lại; cả nhóm vắng thì để trống', async () => {
    await tx((t) => heartbeat(t, u1));
    await tx((t) => setPresence(t, T, u2, { presence: 'away' }, { type: 'user', id: u2 }));
    const got = [];
    for (let i = 0; i < 4; i++) got.push(await assignee((await inbound(`duty-${run}-${i}`)).conversationId));
    expect(got).toEqual([u1, u1, u1, u1]);

    // u1 quá 10 phút không có tín hiệu: coi là vắng, cả nhóm vắng thì chờ nhận
    await tx((t) => t.updateTable('users').set({ last_seen_at: new Date(Date.now() - 11 * 60_000) }).where('id', '=', u1).execute());
    expect(await assignee((await inbound(`duty-${run}-none`)).conversationId)).toBeNull();

    // Bật lại Đang trực
    await tx((t) => setPresence(t, T, u2, { presence: 'on_duty' }, { type: 'user', id: u2 }));
    expect(await assignee((await inbound(`duty-${run}-back`)).conversationId)).toBe(u2);
  });

  it('D5: người phụ trách khách đang vắng vẫn được giao; tắt tuỳ chọn thì giao người đang trực', async () => {
    await tx((t) => setPresence(t, T, u2, { presence: 'on_duty' }, { type: 'user', id: u2 }));
    await tx((t) => t.updateTable('users').set({ presence: 'away' }).where('id', '=', u1).execute());
    const first = await inbound(`owner-${run}`);
    const contactId = (await tx((t) => t.selectFrom('conversations').select('contact_id').where('id', '=', first.conversationId).executeTakeFirstOrThrow())).contact_id;
    await tx(async (t) => {
      await t.updateTable('contacts').set({ owner_id: u1 }).where('id', '=', contactId).execute();
      await t.updateTable('conversations').set({ status: 'closed', closed_at: new Date(Date.now() - 30 * 86_400_000) }).where('contact_id', '=', contactId).execute();
    });
    expect(await assignee((await inbound(`owner-${run}`)).conversationId)).toBe(u1);

    await tx((t) => saveInboxSettings(t, T, branchId, { assignment: { mode: 'round_robin', teamId, ownerEvenIfAway: false }, sla: { businessHoursOnly: false } }, OWNER));
    await tx((t) => t.updateTable('conversations').set({ status: 'closed', closed_at: new Date(Date.now() - 30 * 86_400_000) }).where('contact_id', '=', contactId).execute());
    expect(await assignee((await inbound(`owner-${run}`)).conversationId)).toBe(u2);
  });

  it('tệp khách gửi qua Telegram: lưu vào kho tệp của khách và gắn vào tin; tải lỗi thì tin vẫn hiện kèm lỗi', async () => {
    const r = await tx((t) => recordInbound(t, T, {
      channel: 'telegram', externalUserId: `tg-${run}`, externalMessageId: `tg-media-${run}`, text: '',
      attachments: [{ type: 'image', mediaId: 'AgAC-anh' }, { type: 'file', name: 'bao-gia.pdf', mediaId: 'BQAC-pdf' }],
    }));
    const opts = { store: dbFileStore, maxBytes: 5 * 1024 * 1024 };
    const img = await tx((t) => attachInboundMedia(t, T, r.messageId, 0, { data: Buffer.from('iVBORw0KGgo=', 'base64'), mime: 'image/png' }, opts));
    expect(img).toMatchObject({ type: 'image', mime: 'image/png', mediaId: 'AgAC-anh' });
    expect(img!.attachmentId).toBeTruthy();
    const bad = await tx((t) => attachInboundMedia(t, T, r.messageId, 1, { error: 'Không tải được tệp: hết hạn' }, opts));
    expect(bad).toMatchObject({ error: 'Không tải được tệp: hết hạn' });
    // Thử lại thành công thì bỏ lỗi
    const ok = await tx((t) => attachInboundMedia(t, T, r.messageId, 1, { data: Buffer.from('%PDF-1.4'), mime: 'application/pdf' }, opts));
    expect(ok).toMatchObject({ name: 'bao-gia.pdf', mime: 'application/pdf' });
    expect(ok).not.toHaveProperty('error');
    const files = await tx((t) => listAttachments(t, 'contact', r.contactId));
    expect(files.map((f) => f.file_name).sort()).toEqual(['anh-telegram-' + r.messageId.slice(-6) + '.png', 'bao-gia.pdf'].sort());
    // Gọi lại (sự kiện lặp) không lưu thêm tệp
    await tx((t) => attachInboundMedia(t, T, r.messageId, 0, { data: Buffer.from('x'), mime: 'image/png' }, opts));
    expect(await tx((t) => listAttachments(t, 'contact', r.contactId))).toHaveLength(2);
  });

  it('nhật ký webhook: lỗi 3 lần liên tiếp thì báo chủ một lần; thành công thì đếm lại; xoá sau 30 ngày; trạng thái kết nối', async () => {
    const adapter = `mock-test-${run}`;
    const owners = await tx((t) => t.selectFrom('users').select('id').where('role', '=', 'owner').where('status', 'not in', ['locked', 'left', 'expired']).execute());
    const notes = async () => Number((await tx((t) => t.selectFrom('notifications').select((eb) => eb.fn.countAll<number>().as('n')).where('title', 'like', `%${adapter}%`).executeTakeFirstOrThrow())).n);
    const log = (result: 'processed' | 'bad_signature' | 'error') => tx((t) => logWebhook(t, T, { kind: 'messaging', adapter, event: 'message', result, error: result === 'processed' ? null : 'Sai chữ ký webhook' }));
    expect(await log('bad_signature')).toEqual({ alerted: false });
    expect(await log('error')).toEqual({ alerted: false });
    expect(await log('bad_signature')).toEqual({ alerted: true });
    expect(await notes()).toBe(owners.length);
    expect(await log('error')).toEqual({ alerted: false });
    await log('processed');
    await log('error'); await log('error');
    expect(await log('error')).toEqual({ alerted: true });

    await tx(async (t) => {
      await t.insertInto('integration_configs').values({ tenant_id: T, id: newId(), kind: 'messaging', adapter, enabled: true, settings: json({}), secret_ref: null }).execute();
      await saveConnectionCheck(t, 'messaging', adapter, { ok: false, detail: 'Mã bot Telegram sai' });
    });
    const st = (await tx((t) => connectionStatuses(t))).find((s) => s.adapter === adapter)!;
    expect(st).toMatchObject({ status: 'recent_error', label: 'Lỗi gần đây', failed24h: 7, webhooks24h: 8 });

    await withSystem(db, (t) => t.updateTable('webhook_logs').set({ received_at: new Date(Date.now() - 31 * 86_400_000) }).where('adapter', '=', adapter).execute());
    expect(await withSystem(db, (t) => purgeWebhookLogs(t))).toBeGreaterThanOrEqual(8);
    expect(await tx((t) => t.selectFrom('webhook_logs').select('id').where('adapter', '=', adapter).execute())).toHaveLength(0);
  });
});
