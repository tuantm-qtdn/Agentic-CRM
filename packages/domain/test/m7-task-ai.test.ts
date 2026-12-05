import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createDb, migrate, seedDemo, withTenant, DEMO_TENANT_ID, type Db, type Tx } from '@crm/db';
import type { Actor } from '@crm/contracts';
import { changeTaskStatus, createAppointment, createContact, createTask, listTaskTypes, parseTaskDraft, setAppointmentStatus, suggestNextTask, taskFromDraft, taskReport, vnNowText } from '../src';

const url = process.env.TEST_DATABASE_URL;
const T = DEMO_TENANT_ID;

describe('M7: đọc JSON trích từ câu lệnh', () => {
  it('nhận JSON lẫn chữ, bỏ hạn sai định dạng, ưu tiên lạ về thường', () => {
    expect(parseTaskDraft('Kết quả: {"title":"Gọi lại chị Lan","customer":"chị Lan","dueAt":"2026-12-06T15:00+07:00","type":"call","priority":"high","assignee":null}'))
      .toMatchObject({ title: 'Gọi lại chị Lan', type: 'call', priority: 'high', dueAt: new Date('2026-12-06T08:00:00Z') });
    expect(parseTaskDraft('{"title":"Nhắn khách","dueAt":"chiều mai","priority":"siêu gấp"}')).toMatchObject({ dueAt: null, priority: 'normal' });
    expect(parseTaskDraft('không hiểu')).toBeNull();
    expect(vnNowText(new Date('2026-12-05T06:30:00Z'))).toBe('Thứ Bảy 05/12/2026 13:30');
  });
});

describe.skipIf(!url)('M7 bước 3: tạo việc bằng câu lệnh, gợi ý việc tiếp, báo cáo (cần TEST_DATABASE_URL)', () => {
  let db: Db;
  const run = randomUUID().slice(0, 6);
  const [u1, u2] = [randomUUID(), randomUUID()];
  const A: Actor = { type: 'user', id: u1 };
  const tx = <R>(fn: (t: Tx) => Promise<R>) => withTenant(db, T, fn);

  beforeAll(async () => {
    db = createDb({ connectionString: url, max: 3 });
    await migrate(db);
    await seedDemo(db);
    await tx(async (t) => {
      for (const [id, name] of [[u1, `Hùng ${run}`], [u2, `Quyên ${run}`]] as const) {
        await t.insertInto('users').values({ tenant_id: T, id, email: `${id}@ai.test`, full_name: name, role: 'sales', branch_id: null, external_id: null, status: 'active' }).execute();
      }
    });
  });
  afterAll(async () => { await db?.destroy(); });

  it('tạo việc từ bản trích: tìm khách theo tên, loại theo mã, giao đúng người, bỏ hạn đã qua', async () => {
    await tx(async (t) => {
      const c = await createContact(t, T, { fullName: `Lan Phương ${run}` }, A);
      const r = await taskFromDraft(t, T, { title: 'Gọi lại về báo giá', customer: `chị Lan Phương ${run}`, phone: null, dueAt: new Date(Date.now() + 86_400_000), type: 'call', priority: 'high', assignee: `Quyên ${run}` }, A);
      expect(r.contact?.id).toBe(c.id);
      expect(r.task).toMatchObject({ assignee_id: u2, type_code: 'call', priority: 'high', contact_id: c.id });
      const past = await taskFromDraft(t, T, { title: 'Việc cũ', customer: null, phone: null, dueAt: new Date(Date.now() - 3_600_000), type: 'khong_co', priority: 'normal', assignee: 'Không ai' }, A);
      expect(past).toMatchObject({ droppedDue: true, unmatchedAssignee: true, contact: null });
      expect(past.task).toMatchObject({ due_at: null, type_id: null, assignee_id: u1 });
    });
  });

  it('gợi ý việc tiếp: hẹn gọi lại thì gọi sáng mai; khách còn việc mở thì không gợi ý', async () => {
    await tx(async (t) => {
      const c = await createContact(t, T, { fullName: `Khách gợi ý ${run}` }, A);
      const call = (await listTaskTypes(t, T)).find((x) => x.code === 'call')!;
      const task = await createTask(t, T, { title: 'Gọi tư vấn', typeId: call.id, contactId: c.id }, A);
      const done = await changeTaskStatus(t, T, task.id, { status: 'done', outcome: 'Hẹn gọi lại' }, A);
      const s = await suggestNextTask(t, done, new Date('2026-12-05T06:00:00Z'));
      expect(s).toMatchObject({ input: { title: `Gọi lại Khách gợi ý ${run}`, typeId: call.id, contactId: c.id, assigneeId: u1 } });
      expect((s!.input.dueAt as Date).toISOString()).toBe('2026-12-06T02:00:00.000Z');
      await createTask(t, T, { title: 'Việc khác', contactId: c.id }, A);
      expect(await suggestNextTask(t, done)).toBeNull();
    });
  });

  it('báo cáo: xong đúng hạn, đang trễ theo người; tỉ lệ khách đến', async () => {
    await tx(async (t) => {
      const today = new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);
      const c = await createContact(t, T, { fullName: `Khách báo cáo ${run}` }, A);
      const a = await createTask(t, T, { title: 'Đúng hạn', assigneeId: u2, dueAt: new Date(Date.now() + 3_600_000) }, A);
      await changeTaskStatus(t, T, a.id, { status: 'done' }, A);
      await createTask(t, T, { title: 'Đang trễ', assigneeId: u2, dueAt: new Date(Date.now() - 3_600_000) }, A);
      const ap = await createAppointment(t, T, { contactId: c.id, staffId: u2, startsAt: new Date(Date.now() + 2 * 3_600_000) }, A);
      await setAppointmentStatus(t, T, ap.id, { status: 'no_show' }, A);
      const tomorrow = new Date(Date.now() + 31 * 3_600_000).toISOString().slice(0, 10);
      const r = await taskReport(t, { from: today, to: tomorrow });
      const p = r.people.find((x) => x.userId === u2)!;
      // Thêm việc "Gọi lại về báo giá" của ca đầu cũng giao u2
      expect(p).toMatchObject({ done: 1, onTime: 1, onTimeRate: 100, overdue: 1, open: 2 });
      expect(r.overdue.some((x) => x.title === 'Đang trễ')).toBe(true);
      expect(r.appointments.byStaff.find((x) => x.staffId === u2)).toMatchObject({ total: 1, noShow: 1 });
    });
  });
});
