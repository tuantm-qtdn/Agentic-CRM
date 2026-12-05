import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createDb, migrate, seedDemo, withTenant, DEMO_TENANT_ID, type Db, type Tx } from '@crm/db';
import type { Actor } from '@crm/contracts';
import {
  createAppointment, createContact, createTask, createTaskType, icalFeed, listAppointments, recordConsent, renderNotice, rotateIcalToken, saveNotificationPrefs,
  saveWorkSettings, sendMorningSummaries, setAppointmentStatus, sweepWorkReminders, updateAppointment,
} from '../src';

const url = process.env.TEST_DATABASE_URL;
const T = DEMO_TENANT_ID;

describe('M7: nội dung tin nhắc khách', () => {
  it('điền tham số vào mẫu nhắc lịch', () => {
    expect(renderNotice('appointment_reminder', { service: 'Gội đầu', time: '09:00 06/12', shop: 'Spa A' })).toBe('Nhắc lịch Gội đầu lúc 09:00 06/12 tại Spa A. Cần đổi lịch xin nhắn lại cho shop.');
  });
});

describe.skipIf(!url)('M7 bước 2: lịch hẹn, nhắc việc (cần TEST_DATABASE_URL)', () => {
  let db: Db;
  const run = randomUUID().slice(0, 6);
  const [s1, s2, lead, branchId, teamId] = [randomUUID(), randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  const A: Actor = { type: 'user', id: s1 };
  const tx = <R>(fn: (t: Tx) => Promise<R>) => withTenant(db, T, fn);
  const H = 3_600_000;
  const base = new Date(Date.UTC(2031, 0, 6, 2, 0)); // 9:00 sáng giờ VN, xa hiện tại để không đụng dữ liệu khác

  beforeAll(async () => {
    db = createDb({ connectionString: url, max: 3 });
    await migrate(db);
    await seedDemo(db);
    await tx(async (t) => {
      await t.insertInto('branches').values({ tenant_id: T, id: branchId, name: `CN lịch ${run}` }).execute();
      await t.insertInto('teams').values({ tenant_id: T, id: teamId, branch_id: branchId, name: `Nhóm lịch ${run}`, leader_id: lead }).execute();
      for (const [id, name] of [[s1, 'KTV A'], [s2, 'KTV B'], [lead, 'Trưởng ca']] as const) {
        await t.insertInto('users').values({ tenant_id: T, id, email: `${id}@appt.test`, full_name: `${name} ${run}`, role: 'sales', branch_id: branchId, team_id: teamId, external_id: null, status: 'active' }).execute();
      }
    });
  });
  afterAll(async () => { await db?.destroy(); });

  it('đặt lịch, chặn trùng giờ của nhân viên, dời giờ, khách đến, xong; ghi dòng thời gian', async () => {
    await tx(async (t) => {
      const c = await createContact(t, T, { fullName: `Chị Mai ${run}`, phone: `09${String(Date.now()).slice(-8)}` }, A);
      const tt = await createTaskType(t, T, { code: `massage_${run}`, name: 'Massage', isAppointment: true, defaultMinutes: 90, outcomes: ['Hài lòng', 'Chưa hài lòng'] });
      const a = await createAppointment(t, T, { contactId: c.id, typeId: tt.id, staffId: s1, startsAt: base }, A);
      expect(a).toMatchObject({ status: 'booked', staff_id: s1, branch_id: branchId, title: `Massage: Chị Mai ${run}` });
      expect(new Date(a.ends_at).getTime() - base.getTime()).toBe(90 * 60_000);
      await expect(createAppointment(t, T, { contactId: c.id, staffId: s1, startsAt: new Date(base.getTime() + H) }, A)).rejects.toThrow(/đã có lịch/);
      const other = await createAppointment(t, T, { contactId: c.id, staffId: s2, startsAt: new Date(base.getTime() + H) }, A);
      // Dời sang giờ trống của s1
      const moved = await updateAppointment(t, T, other.id, { staffId: s1, startsAt: new Date(base.getTime() + 2 * H) }, A);
      expect(moved.staff_id).toBe(s1);
      await expect(updateAppointment(t, T, other.id, { startsAt: new Date(base.getTime() + 30 * 60_000) }, A)).rejects.toThrow(/đã có lịch/);

      const inRange = await listAppointments(t, { from: new Date(base.getTime() - H).toISOString(), to: new Date(base.getTime() + 5 * H).toISOString(), staffId: s1 });
      expect(inRange.map((x) => x.id)).toEqual([a.id, other.id]);

      expect((await setAppointmentStatus(t, T, a.id, { status: 'checked_in' }, A)).checked_in_at).toBeTruthy();
      await expect(setAppointmentStatus(t, T, a.id, { status: 'no_show' }, A)).rejects.toThrow(/Không chuyển được/);
      expect(await setAppointmentStatus(t, T, a.id, { status: 'done', outcome: 'Hài lòng' }, A)).toMatchObject({ status: 'done', outcome: 'Hài lòng' });
      await expect(setAppointmentStatus(t, T, other.id, { status: 'cancelled' }, A)).rejects.toThrow(/lý do/);
      expect((await setAppointmentStatus(t, T, other.id, { status: 'cancelled', reason: 'Khách bận' }, A)).cancel_reason).toBe('Khách bận');
      const kinds = (await t.selectFrom('timeline_events').select('kind').where('contact_id', '=', c.id).execute()).map((x) => x.kind);
      expect(kinds).toEqual(expect.arrayContaining(['appointment.booked', 'appointment.rescheduled', 'appointment.checked_in', 'appointment.done', 'appointment.cancelled']));
    });
  });

  it('nhắc nhân viên trước giờ hẹn, nhắc khách theo mốc (mỗi mốc một lần), khách từ chối thì bỏ qua', async () => {
    await tx(async (t) => {
      await saveWorkSettings(t, T, { customerReminders: { enabled: true, channel: 'zns', beforeMinutes: [1440, 120] } });
      const c = await createContact(t, T, { fullName: `Anh Tú ${run}`, phone: `08${String(Date.now()).slice(-8)}` }, A);
      const start = new Date(base.getTime() + 10 * 86_400_000);
      const a = await createAppointment(t, T, { contactId: c.id, staffId: s2, startsAt: start }, A);
      // 23 giờ trước: tới mốc 1 ngày
      const r1 = await sweepWorkReminders(t, T, new Date(start.getTime() - 23 * H));
      expect(r1.customerQueued).toBeGreaterThanOrEqual(1);
      let notes = await t.selectFrom('customer_notifications').select(['status', 'channel', 'params']).where('ref_id', '=', a.id).execute();
      expect(notes).toHaveLength(1);
      expect(notes[0]).toMatchObject({ status: 'queued', channel: 'zns' });
      // Quét lại cùng mốc không gửi thêm
      await sweepWorkReminders(t, T, new Date(start.getTime() - 22 * H));
      expect(await t.selectFrom('customer_notifications').select('id').where('ref_id', '=', a.id).execute()).toHaveLength(1);
      // 25 phút trước: nhắc nhân viên (mặc định 30 phút) và mốc 2 giờ
      await sweepWorkReminders(t, T, new Date(start.getTime() - 25 * 60_000));
      const notes2 = await t.selectFrom('customer_notifications').select(['status']).where('ref_id', '=', a.id).execute();
      expect(notes2).toHaveLength(2);
      expect(await t.selectFrom('notifications').select('id').where('user_id', '=', s2).where('title', 'like', 'Sắp đến lịch:%').where('link', '=', `/calendar?open=${a.id}`).executeTakeFirst()).toBeTruthy();

      // Khách đã từ chối Zalo: tin bị bỏ qua, có lý do
      const c2 = await createContact(t, T, { fullName: `Chị Hà ${run}`, phone: `07${String(Date.now()).slice(-8)}` }, A);
      await recordConsent(t, T, { contactId: c2.id, channel: 'zalo', purpose: 'transactional', granted: false, source: 'staff', evidence: {}, recordedBy: s1, actor: A });
      const b = await createAppointment(t, T, { contactId: c2.id, staffId: s2, startsAt: new Date(start.getTime() + 3 * H) }, A);
      await sweepWorkReminders(t, T, new Date(start.getTime() + 2 * H));
      const n2 = await t.selectFrom('customer_notifications').select(['status', 'error']).where('ref_id', '=', b.id).executeTakeFirstOrThrow();
      expect(n2).toMatchObject({ status: 'skipped', error: 'Khách đã từ chối nhận tin kênh này' });
    });
  });

  it('nhắc việc trước hạn theo cài đặt cá nhân, báo trưởng nhóm khi trễ quá mốc của loại việc', async () => {
    await tx(async (t) => {
      await saveNotificationPrefs(t, s1, { taskReminderMinutes: 60 });
      const tt = await createTaskType(t, T, { code: `urgent_${run}`, name: 'Gấp', escalateAfterMinutes: 30 });
      const due = new Date(base.getTime() + 20 * 86_400_000);
      const task = await createTask(t, T, { title: `Gọi khách VIP ${run}`, typeId: tt.id, assigneeId: s1, dueAt: due }, { type: 'user', id: lead });
      await sweepWorkReminders(t, T, new Date(due.getTime() - 2 * H));
      expect((await t.selectFrom('tasks').select('reminded_at').where('id', '=', task.id).executeTakeFirstOrThrow()).reminded_at).toBeNull();
      await sweepWorkReminders(t, T, new Date(due.getTime() - 50 * 60_000));
      expect(await t.selectFrom('notifications').select('id').where('user_id', '=', s1).where('title', '=', `Sắp đến hạn: Gọi khách VIP ${run}`).executeTakeFirst()).toBeTruthy();
      await sweepWorkReminders(t, T, new Date(due.getTime() + 20 * 60_000));
      expect((await t.selectFrom('tasks').select('escalated_at').where('id', '=', task.id).executeTakeFirstOrThrow()).escalated_at).toBeNull();
      await sweepWorkReminders(t, T, new Date(due.getTime() + 31 * 60_000));
      expect(await t.selectFrom('notifications').select('id').where('user_id', '=', lead).where('title', '=', `Việc trễ hạn: Gọi khách VIP ${run}`).executeTakeFirst()).toBeTruthy();
    });
  });

  it('tóm tắt buổi sáng một lần mỗi ngày; iCal theo mã riêng, đổi mã thì link cũ hết hiệu lực', async () => {
    await tx(async (t) => {
      const day = new Date(base.getTime() + 40 * 86_400_000); // 9:00 VN
      const c = await createContact(t, T, { fullName: `Khách sáng ${run}` }, A);
      await createAppointment(t, T, { contactId: c.id, staffId: s2, startsAt: new Date(day.getTime() + H) }, A);
      await t.updateTable('users').set({ morning_digest_on: null }).where('id', '=', s2).execute();
      expect(await sendMorningSummaries(t, T, day)).toBeGreaterThanOrEqual(1);
      const titles = (await t.selectFrom('notifications').select('title').where('user_id', '=', s2).where('title', 'like', 'Chào buổi sáng%').execute()).map((x) => x.title);
      expect(titles.some((x) => x.includes('1 lịch hẹn hôm nay'))).toBe(true);
      const again = await sendMorningSummaries(t, T, new Date(day.getTime() + H));
      expect((await t.selectFrom('notifications').select('id').where('user_id', '=', s2).where('title', 'like', 'Chào buổi sáng%').execute()).length).toBe(titles.length);
      expect(again).toBeGreaterThanOrEqual(0);

      const { token } = await rotateIcalToken(t, T, s2);
      const ics = await icalFeed(t, T, token, day);
      expect(ics).toContain('BEGIN:VCALENDAR');
      expect(ics).toContain(`SUMMARY:Lịch hẹn: Khách sáng ${run}`);
      await rotateIcalToken(t, T, s2);
      await expect(icalFeed(t, T, token, day)).rejects.toThrow(/Không tìm thấy/);
    });
  });
});
