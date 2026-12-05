import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createDb, migrate, seedDemo, withTenant, DEMO_TENANT_ID, type Db, type Tx } from '@crm/db';
import type { Actor } from '@crm/contracts';
import {
  callerCard, callStats, contactCalls, createContact, listCalls, liveCalls, markDialed, noteCall, prepareDial, recordCallEvent, recordConsent, setExtension,
} from '../src';

const url = process.env.TEST_DATABASE_URL;
const T = DEMO_TENANT_ID;
const phone = () => `09${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
const now = () => new Date().toISOString();

describe.skipIf(!url)('M15 tổng đài: lịch sử cuộc gọi, popup, gọi nhỡ tạo việc gọi lại (cần TEST_DATABASE_URL)', () => {
  let db: Db;
  const run = randomUUID().slice(0, 6);
  const [u1, u2] = [randomUUID(), randomUUID()];
  const ext1 = `1${run.replace(/\D/g, '').slice(0, 3) || '01'}${Math.floor(Math.random() * 1000)}`;
  const A: Actor = { type: 'user', id: u1 };
  const tx = <R>(fn: (t: Tx) => Promise<R>) => withTenant(db, T, fn);

  beforeAll(async () => {
    db = createDb({ connectionString: url, max: 3 });
    await migrate(db);
    await seedDemo(db);
    await tx(async (t) => {
      for (const [id, name] of [[u1, `Tổng đài A ${run}`], [u2, `Tổng đài B ${run}`]] as const) {
        await t.insertInto('users').values({ tenant_id: T, id, email: `${id}@call.test`, full_name: name, role: 'sales', branch_id: null, external_id: null, status: 'active' }).execute();
      }
      await setExtension(t, u1, ext1);
    });
  });
  afterAll(async () => { await db?.destroy(); });

  it('máy nhánh: không trùng giữa hai người, sai định dạng thì báo lỗi', async () => {
    await expect(tx((t) => setExtension(t, u2, ext1))).rejects.toThrow(/đang gán cho/);
    await expect(tx((t) => setExtension(t, u2, 'máy 1'))).rejects.toThrow(/Máy nhánh/);
    await tx(async (t) => expect(await setExtension(t, u2, '')).toEqual({ extension: null }));
  });

  it('khách quen gọi đến: ghép khách và nhân viên, cập nhật trạng thái theo sự kiện, ghi dòng thời gian khi kết thúc', async () => {
    const p = phone();
    await tx(async (t) => {
      const c = await createContact(t, T, { fullName: `Khách gọi ${run}`, phone: p }, A);
      const cid = `pbx-${randomUUID()}`;
      const r1 = await recordCallEvent(t, T, 'mock', { type: 'started', callId: cid, from: p, to: ext1, extension: ext1, at: now() });
      expect(r1).toMatchObject({ direction: 'inbound', status: 'ringing', contact_id: c.id, user_id: u1, contact_name: `Khách gọi ${run}` });
      expect((await liveCalls(t, u1)).map((x) => x.id)).toContain(r1.id);
      await recordCallEvent(t, T, 'mock', { type: 'answered', callId: cid, from: p, to: ext1, at: now() });
      const r3 = await recordCallEvent(t, T, 'mock', { type: 'ended', callId: cid, from: p, to: ext1, durationSec: 95, recordingUrl: 'https://rec.test/1.mp3', at: now() });
      expect(r3).toMatchObject({ id: r1.id, status: 'ended', duration_sec: 95, recording_url: 'https://rec.test/1.mp3', callback_task_id: null });
      expect(r3.answered_at).not.toBeNull();
      // Sự kiện lặp sau khi kết thúc không làm lùi trạng thái
      expect(await recordCallEvent(t, T, 'mock', { type: 'started', callId: cid, from: p, to: ext1, at: now() })).toMatchObject({ status: 'ended' });
      const tl = await t.selectFrom('timeline_events').select(['kind', 'summary']).where('contact_id', '=', c.id).where('kind', 'like', 'call.%').execute();
      expect(tl).toEqual([{ kind: 'call.ended', summary: `Khách gọi đến ${p} (1 phút 35 giây)` }]);
      // Ghi chú lên lịch sử và dòng thời gian
      const n = await noteCall(t, T, r1.id, { outcome: 'Hẹn gọi lại', note: 'Hỏi giá bảo hành' }, A);
      expect(n).toMatchObject({ outcome: 'Hẹn gọi lại', note: 'Hỏi giá bảo hành' });
      expect((await contactCalls(t, c.id)).map((x) => x.id)).toEqual([r1.id]);
    });
  });

  it('số lạ gọi nhỡ: tạo hồ sơ khách, việc gọi lại cho người có máy nhánh; nhỡ lần nữa không tạo việc trùng; gọi lại được thì đóng việc', async () => {
    const p = phone();
    await tx(async (t) => {
      const m1 = await recordCallEvent(t, T, 'mock', { type: 'started', callId: `x-${randomUUID()}`, from: p, to: ext1, extension: ext1, at: now() });
      expect(m1.contact_id).toBeTruthy();
      const missed = await recordCallEvent(t, T, 'mock', { type: 'missed', callId: m1.external_id!, from: p, to: ext1, at: now() });
      expect(missed.status).toBe('missed');
      const task = await t.selectFrom('tasks').selectAll().where('id', '=', missed.callback_task_id!).executeTakeFirstOrThrow();
      expect(task).toMatchObject({ assignee_id: u1, contact_id: m1.contact_id, priority: 'high', status: 'open', dedup_key: `callback:${p}`, kind: 'callback' });
      expect(task.title).toContain(p);
      // "ended" mà chưa ai nghe máy cũng tính là nhỡ
      const m2 = await recordCallEvent(t, T, 'mock', { type: 'ended', callId: `y-${randomUUID()}`, from: p, to: ext1, durationSec: 0, at: now() });
      expect(m2.status).toBe('missed');
      expect(m2.callback_task_id).toBe(task.id);
      // Nhân viên gọi ra, khách nghe máy: việc gọi lại tự đóng
      const d = await prepareDial(t, T, u1, { phone: p });
      expect(d).toMatchObject({ phone: p, extension: ext1, contactId: m1.contact_id });
      const dialed = await markDialed(t, T, d.id, { adapter: 'mock', externalId: `out-${d.id}` }, A);
      expect(dialed).toMatchObject({ direction: 'outbound', status: 'dialing', user_id: u1 });
      await recordCallEvent(t, T, 'mock', { type: 'answered', callId: `out-${d.id}`, from: ext1, to: p, at: now() });
      const closed = await t.selectFrom('tasks').select(['status', 'outcome']).where('id', '=', task.id).executeTakeFirstOrThrow();
      expect(closed).toMatchObject({ status: 'done', outcome: expect.stringMatching(/^Nghe máy/) });
    });
  });

  it('gọi ra: cần máy nhánh, khách đã từ chối cuộc gọi thì chặn, lỗi tổng đài lưu lý do', async () => {
    await tx(async (t) => {
      await expect(prepareDial(t, T, u2, { phone: phone() })).rejects.toThrow(/chưa có máy nhánh/);
      const c = await createContact(t, T, { fullName: `Không gọi ${run}`, phone: phone() }, A);
      await recordConsent(t, T, { contactId: c.id, channel: 'call', purpose: 'transactional', granted: false, source: 'staff', actor: A });
      await expect(prepareDial(t, T, u1, { contactId: c.id })).rejects.toThrow(/từ chối nhận cuộc gọi/);
      const d = await prepareDial(t, T, u1, { phone: phone() });
      const f = await markDialed(t, T, d.id, { adapter: 'mock', error: 'Tổng đài báo lỗi: hết hạn mức' }, A);
      expect(f).toMatchObject({ status: 'failed', error: 'Tổng đài báo lỗi: hết hạn mức' });
    });
  });

  it('popup: thông tin khách trong phạm vi; ngoài phạm vi chỉ hiện SĐT; lọc và thống kê', async () => {
    const p = phone();
    await tx(async (t) => {
      const c = await createContact(t, T, { fullName: `Popup ${run}`, phone: p }, { type: 'user', id: u2 });
      const card = await callerCard(t, p);
      expect(card.contact).toMatchObject({ id: c.id, full_name: `Popup ${run}`, owner_name: `Tổng đài B ${run}` });
      // Nhân viên chỉ xem khách của mình: không lộ thông tin khách người khác
      expect(await callerCard(t, p, { scope: 'own', userId: u1 })).toEqual({ phone: p, contact: null });
      const r = await recordCallEvent(t, T, 'mock', { type: 'missed', callId: `z-${randomUUID()}`, from: p, to: '999', at: now() });
      // Cuộc của người khác, khách người khác: u1 (phạm vi own) không thấy; u2 thấy
      const mine = await listCalls(t, { page: 1, pageSize: 50 }, { status: 'missed' }, { scope: 'own', userId: u1 }, u1);
      expect(mine.items.map((x) => x.id)).not.toContain(r.id);
      const theirs = await listCalls(t, { page: 1, pageSize: 50, q: p }, {}, { scope: 'own', userId: u2 }, u2);
      expect(theirs.items.map((x) => x.id)).toEqual([r.id]);
      // Không có máy nhánh khớp: việc gọi lại giao người phụ trách khách
      const task = await t.selectFrom('tasks').select(['assignee_id']).where('id', '=', r.callback_task_id!).executeTakeFirstOrThrow();
      expect(task.assignee_id).toBe(u2);
      const st = await callStats(t, new Date(Date.now() - 3_600_000), new Date(Date.now() + 60_000));
      expect(st.find((s) => s.userId === u1)).toMatchObject({ inbound: expect.any(Number), outbound: expect.any(Number) });
      expect(st.find((s) => s.userId === u1)!.missed).toBeGreaterThanOrEqual(2);
    });
  });
});
