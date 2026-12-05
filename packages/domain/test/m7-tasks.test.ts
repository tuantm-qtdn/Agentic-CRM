import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createDb, migrate, seedDemo, withTenant, DEMO_TENANT_ID, type Db, type Tx } from '@crm/db';
import { Topics, type Actor } from '@crm/contracts';
import {
  changeTaskStatus, claimTask, contactTasks, createContact, createTask, createTaskType, ensureTaskTypes, handoffToHuman, listTasks, listTaskTypes, myTasks,
  nextDue, recordInbound, saveConnectedAccount, taskScope, toggleChecklistItem, updateTask, vnDayBounds, ListQuery, TaskFilter,
} from '../src';

const url = process.env.TEST_DATABASE_URL;
const T = DEMO_TENANT_ID;

describe('M7: tính hạn lặp lại', () => {
  const d = new Date('2026-12-01T02:00:00Z');
  it('theo lịch thì nhảy qua mốc đã qua; after_done tính từ lúc đóng', () => {
    expect(nextDue('daily', 1, d, new Date('2026-12-01T03:00:00Z')).toISOString()).toBe('2026-12-02T02:00:00.000Z');
    expect(nextDue('daily', 2, d, new Date('2026-12-06T00:00:00Z')).toISOString()).toBe('2026-12-07T02:00:00.000Z');
    expect(nextDue('weekly', 1, d, d).toISOString()).toBe('2026-12-08T02:00:00.000Z');
    expect(nextDue('monthly', 1, d, d).toISOString()).toBe('2027-01-01T02:00:00.000Z');
    expect(nextDue('after_done', 3, d, new Date('2026-12-10T00:00:00Z')).toISOString()).toBe('2026-12-13T00:00:00.000Z');
  });
  it('ngày hôm nay theo giờ Việt Nam', () => {
    const { start, end } = vnDayBounds(new Date('2026-12-05T18:30:00Z'));
    expect(start.toISOString()).toBe('2026-12-05T17:00:00.000Z');
    expect(end.toISOString()).toBe('2026-12-06T17:00:00.000Z');
  });
});

describe.skipIf(!url)('M7 bước 1: lõi công việc (cần TEST_DATABASE_URL)', () => {
  let db: Db;
  const run = randomUUID().slice(0, 6);
  const [u1, u2, lead, branchId, teamId] = [randomUUID(), randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  const A1: Actor = { type: 'user', id: u1 };
  const AGENT: Actor = { type: 'agent', id: 'sales_chat' };
  const tx = <R>(fn: (t: Tx) => Promise<R>) => withTenant(db, T, fn);
  const q = ListQuery.parse({});

  beforeAll(async () => {
    db = createDb({ connectionString: url, max: 3 });
    await migrate(db);
    await seedDemo(db);
    await tx(async (t) => {
      await t.insertInto('branches').values({ tenant_id: T, id: branchId, name: `CN việc ${run}` }).execute();
      await t.insertInto('teams').values({ tenant_id: T, id: teamId, branch_id: branchId, name: `Nhóm việc ${run}`, leader_id: lead }).execute();
      for (const [id, name] of [[u1, 'Việc A'], [u2, 'Việc B'], [lead, 'Trưởng nhóm việc']] as const) {
        await t.insertInto('users').values({ tenant_id: T, id, email: `${id}@task.test`, full_name: `${name} ${run}`, role: 'sales', branch_id: branchId, team_id: teamId, external_id: null, status: 'active' }).execute();
      }
    });
  });
  afterAll(async () => { await db?.destroy(); });

  it('T01: loại việc mặc định nạp một lần, không trùng khi gọi lại', async () => {
    await tx(async (t) => {
      const types = await listTaskTypes(t, T);
      const codes = types.map((x) => x.code);
      expect(codes).toEqual(expect.arrayContaining(['call', 'meeting', 'other']));
      expect(await ensureTaskTypes(t, T)).toBe(0);
      const call = types.find((x) => x.code === 'call')!;
      expect((call.outcomes as unknown as string[]).length).toBeGreaterThan(1);
    });
  });

  it('T01, T04: tạo việc gắn khách, xong phải chọn kết quả, ghi vào dòng thời gian, phát sự kiện', async () => {
    await tx(async (t) => {
      const c = await createContact(t, T, { fullName: `Khách việc ${run}` }, A1);
      const call = (await listTaskTypes(t, T)).find((x) => x.code === 'call')!;
      const task = await createTask(t, T, { title: 'Gọi tư vấn', typeId: call.id, contactId: c.id, dueAt: new Date(Date.now() + 3_600_000) }, A1);
      expect(task).toMatchObject({ assignee_id: u1, status: 'open', source: 'user', type_name: 'Gọi điện', branch_id: branchId, contact_name: `Khách việc ${run}` });
      await expect(changeTaskStatus(t, T, task.id, { status: 'done' }, A1)).rejects.toThrow(/Chọn kết quả/);
      await expect(changeTaskStatus(t, T, task.id, { status: 'done', outcome: 'Không có' }, A1)).rejects.toThrow(/không có trong danh sách/);
      const done = await changeTaskStatus(t, T, task.id, { status: 'done', outcome: 'Hẹn gọi lại', note: 'Chiều mai' }, A1);
      expect(done).toMatchObject({ status: 'done', outcome: 'Hẹn gọi lại', completed_by: u1 });
      const tl = await t.selectFrom('timeline_events').select('summary').where('contact_id', '=', c.id).where('kind', '=', 'task.done').executeTakeFirstOrThrow();
      expect(tl.summary).toContain('Hẹn gọi lại');
      const ev = await t.selectFrom('outbox').select('topic').where('topic', '=', Topics.TaskCompleted).execute();
      expect(ev.length).toBeGreaterThan(0);
      // Mở lại thì xóa kết quả
      const re = await changeTaskStatus(t, T, task.id, { status: 'open' }, A1);
      expect(re).toMatchObject({ status: 'open', outcome: null, completed_at: null });
      expect((await contactTasks(t, c.id)).map((x) => x.id)).toContain(task.id);
    });
  });

  it('Hủy phải ghi lý do; T07: AI không đóng được việc của người', async () => {
    await tx(async (t) => {
      const task = await createTask(t, T, { title: 'Gửi catalog' }, A1);
      await expect(changeTaskStatus(t, T, task.id, { status: 'cancelled' }, A1)).rejects.toThrow(/lý do/);
      await expect(changeTaskStatus(t, T, task.id, { status: 'done' }, AGENT)).rejects.toThrow(/AI chỉ được đóng/);
      const byAgent = await createTask(t, T, { title: 'AI nhắc gọi lại', assigneeId: u1 }, AGENT);
      expect(byAgent.source).toBe('agent');
      expect((await changeTaskStatus(t, T, byAgent.id, { status: 'done' }, AGENT)).status).toBe('done');
      expect((await changeTaskStatus(t, T, task.id, { status: 'cancelled', reason: 'Khách đổi ý' }, A1)).cancel_reason).toBe('Khách đổi ý');
    });
  });

  it('T05: cùng khóa chống trùng chỉ một việc đang mở, tạo lại thì dời hạn', async () => {
    await tx(async (t) => {
      const key = `test:${run}`;
      const a = await createTask(t, T, { title: 'Nhắc lần 1', dueAt: new Date('2026-12-10T02:00:00Z') }, A1, { dedupKey: key });
      const b = await createTask(t, T, { title: 'Nhắc lần 2', dueAt: new Date('2026-12-11T02:00:00Z') }, A1, { dedupKey: key });
      expect(b).toMatchObject({ id: a.id, deduped: true, title: 'Nhắc lần 2' });
      expect(new Date(b.due_at!).toISOString()).toBe('2026-12-11T02:00:00.000Z');
      await changeTaskStatus(t, T, a.id, { status: 'done' }, A1);
      const c = await createTask(t, T, { title: 'Nhắc lần 3' }, A1, { dedupKey: key });
      expect(c.id).not.toBe(a.id);
    });
  });

  it('T03: hạn theo phút làm việc bỏ qua ngoài giờ', async () => {
    await tx(async (t) => {
      const task = await createTask(t, T, { title: 'Theo phút làm việc', dueInMinutes: 60 }, A1);
      expect(task.due_at).not.toBeNull();
      expect(new Date(task.due_at!).getTime()).toBeGreaterThan(Date.now() + 59 * 60_000);
    });
  });

  it('Hàng chờ nhóm: người trong nhóm thấy và nhận, người thứ hai nhận không được', async () => {
    await tx(async (t) => {
      const task = await createTask(t, T, { title: `Việc chung ${run}`, teamId }, { type: 'user', id: lead });
      expect(task.assignee_id).toBeNull();
      const notes = await t.selectFrom('notifications').select('user_id').where('title', 'like', `%Việc chung ${run}%`).execute();
      expect(notes.map((n) => n.user_id).sort()).toEqual([u1, u2].sort());
      expect((await myTasks(t, u2)).queue.map((x) => x.id)).toContain(task.id);
      const own = await t.selectFrom('tasks').select('id').where('id', '=', task.id).where(taskScope({ scope: 'own', userId: u2, teamId })).execute();
      expect(own).toHaveLength(1);
      expect((await claimTask(t, T, task.id, u2, { type: 'user', id: u2 })).assignee_id).toBe(u2);
      await expect(claimTask(t, T, task.id, u1, A1)).rejects.toThrow(/đã có người nhận/);
    });
  });

  it('Giao lại báo người nhận và phát sự kiện; danh sách kiểm theo mẫu của loại việc', async () => {
    await tx(async (t) => {
      const tt = await createTaskType(t, T, { code: `ship_${run}`, name: `Giao ${run}`, checklist: ['Gọi trước', 'Khách ký'], outcomes: [] });
      const task = await createTask(t, T, { title: 'Giao bàn', typeId: tt.id }, A1);
      const items = task.checklist as unknown as { id: string; text: string; done: boolean }[];
      expect(items.map((i) => i.text)).toEqual(['Gọi trước', 'Khách ký']);
      const after = await toggleChecklistItem(t, task.id, items[0]!.id, true);
      expect((after.checklist as unknown as { done: boolean }[])[0]!.done).toBe(true);
      const moved = await updateTask(t, T, task.id, { assigneeId: u2 }, A1);
      expect(moved.assignee_id).toBe(u2);
      expect(await t.selectFrom('notifications').select('id').where('user_id', '=', u2).where('title', '=', 'Bạn được giao việc: Giao bàn').executeTakeFirst()).toBeTruthy();
      const page = await listTasks(t, q, TaskFilter.parse({ assignee: u2, typeId: tt.id }), undefined);
      expect(page.items.map((x) => x.id)).toEqual([task.id]);
    });
  });

  it('Lặp lại: xong lần này thì sinh lần kế, mỗi chuỗi chỉ một việc mở', async () => {
    await tx(async (t) => {
      const first = await createTask(t, T, { title: `Kiểm kho ${run}`, dueAt: new Date(Date.now() - 3_600_000), recurrence: { rule: 'weekly', every: 1 } }, A1);
      expect(first.recurrence_id).toBeTruthy();
      await changeTaskStatus(t, T, first.id, { status: 'done' }, A1);
      const series = await t.selectFrom('tasks').select(['id', 'status', 'due_at']).where('recurrence_id', '=', first.recurrence_id!).orderBy('created_at').execute();
      expect(series).toHaveLength(2);
      expect(series[1]!.status).toBe('open');
      expect(new Date(series[1]!.due_at!).getTime()).toBeGreaterThan(Date.now());
      // Mở lại lần đầu rồi đóng lần nữa: chuỗi đã có việc mở nên không sinh thêm
      await changeTaskStatus(t, T, first.id, { status: 'open' }, A1);
      await changeTaskStatus(t, T, first.id, { status: 'done' }, A1);
      expect(await t.selectFrom('tasks').select('id').where('recurrence_id', '=', first.recurrence_id!).execute()).toHaveLength(2);
    });
  });

  it('Chuyển nhân viên hai lần chỉ một việc hỗ trợ đang mở, gắn hội thoại', async () => {
    await tx(async (t) => {
      await saveConnectedAccount(t, T, { channel: 'zalo', adapter: 'mock-zalo', externalId: `oa-task-${run}`, name: `OA ${run}`, seal: () => 'x' }, A1);
      const r = await recordInbound(t, T, { channel: 'zalo', externalUserId: `tk-${run}`, externalMessageId: `tk-${run}-1`, text: 'cần người', accountExternalId: `oa-task-${run}` });
      await handoffToHuman(t, T, r.conversationId, 'Khách hỏi bảo hành', AGENT);
      await handoffToHuman(t, T, r.conversationId, 'Khách hỏi lại', AGENT);
      const rows = await t.selectFrom('tasks').select(['ref_type', 'priority', 'source']).where('ref_id', '=', r.conversationId).execute();
      expect(rows).toEqual([{ ref_type: 'conversation', priority: 'high', source: 'agent' }]);
    });
  });
});
