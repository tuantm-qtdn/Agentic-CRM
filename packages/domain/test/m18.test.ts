import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, migrate, seedDemo, sql, withSystem, withTenant, type Db } from '@crm/db';
import type { Actor, EventEnvelope } from '@crm/contracts';
import {
  addBusinessMinutes, createContact, CreateContactInput, createWorkflow, decideApproval, executeTimer, fireSchedules, getRunDetail, publishWorkflow,
  recordConsent, recordInbound, recordStepFailure, retryRun, runManually, saveDraft, setWorkflowStatus, startRunsForEvent, testWorkflow, updateContact,
  UpdateContactInput, validateDefinition, WORKFLOW_TEMPLATES, WorkflowDefinition, signupTenant, type TimerRow,
} from '../src';

const url = process.env.TEST_DATABASE_URL;

const def = (nodes: any[], edges: [string, string, string?][], cooldownMinutes = 5): WorkflowDefinition => WorkflowDefinition.parse({
  nodes: nodes.map((n) => ({ position: { x: 0, y: 0 }, ...n })),
  edges: edges.map(([s, t, o]) => ({ id: `${s}-${t}`, source: s, target: t, output: o ?? 'next' })),
  settings: { cooldownMinutes },
});

describe('M18: kiểm tra định nghĩa, giờ làm việc', () => {
  it('báo lỗi tại bước: chưa nối, thiếu cấu hình, vòng lặp, ngả ra sai', () => {
    const d = def([
      { id: 'trigger', type: 'trigger', config: { kind: 'contact.created' } },
      { id: 'a', type: 'create_task', config: { title: 'x' } },
      { id: 'b', type: 'notify', config: { to: { kind: 'owner' }, title: 'Báo' } },
      { id: 'c', type: 'wait', config: {} },
    ], [['trigger', 'b'], ['b', 'b'], ['trigger', 'a', 'yes']]);
    const msgs = validateDefinition(d).map((i) => `${i.nodeId}:${i.message}`).join('\n');
    expect(msgs).toMatch(/a:.*(3|ký tự)/);
    expect(msgs).toMatch(/c:Bước chưa được nối/);
    expect(msgs).toMatch(/vòng lặp/);
    expect(msgs).toMatch(/không có ngả "yes"/);
  });

  it('10 mẫu hợp lệ, trừ thông số riêng của cửa hàng (nhóm để giao lead)', () => {
    expect(WORKFLOW_TEMPLATES).toHaveLength(10);
    for (const t of WORKFLOW_TEMPLATES) {
      const issues = validateDefinition(t.definition);
      if (t.key === 'lead_round_robin') expect(issues.map((i) => i.nodeId)).toEqual(['assign']);
      else expect(issues, t.key).toEqual([]);
    }
  });

  it('"chờ 1 giờ làm việc" lúc 17:00 thứ Sáu ra 8:30 thứ Hai (bỏ qua cuối tuần)', () => {
    const hours = { mon: ['08:00', '17:30'], tue: ['08:00', '17:30'], wed: ['08:00', '17:30'], thu: ['08:00', '17:30'], fri: ['08:00', '17:30'] } as any;
    const fri17 = new Date('2026-12-04T10:00:00Z'); // 17:00 giờ Việt Nam, thứ Sáu
    expect(addBusinessMinutes(fri17, 60, hours).toISOString()).toBe('2026-12-07T01:30:00.000Z');
    expect(addBusinessMinutes(fri17, 20, hours).toISOString()).toBe('2026-12-04T10:20:00.000Z');
  });
});

describe.skipIf(!url)('M18: bộ chạy workflow (cần TEST_DATABASE_URL)', () => {
  let db: Db;
  const suffix = Date.now().toString(36);
  let tenantId: string;
  let owner: Actor;
  const run = <T>(fn: Parameters<typeof withTenant<T>>[2]) => withTenant(db, tenantId, fn);

  /** Chạy fn, rồi đưa các sự kiện outbox mới sinh vào bộ kích hoạt workflow (như consumer thật). */
  async function emit<T>(fn: Parameters<typeof withTenant<T>>[2]): Promise<T> {
    const since = await withSystem(db, async (tx) => (await sql<{ t: Date }>`select now() as t`.execute(tx)).rows[0]!.t);
    const out = await run(fn);
    const rows = await withSystem(db, (tx) => tx.selectFrom('outbox').select(['topic', 'payload']).where('tenant_id', '=', tenantId).where('created_at', '>=', since).orderBy('created_at').execute());
    for (const r of rows) await run((tx) => startRunsForEvent(tx, tenantId, r.topic, r.payload as EventEnvelope));
    return out;
  }
  /** Chạy hết các bước đã tới hạn (như worker). */
  async function drain() {
    for (let i = 0; i < 30; i++) {
      const timers = await withSystem(db, (tx) => tx.selectFrom('workflow_timers').select(['tenant_id', 'id', 'run_id', 'node_id', 'kind', 'attempt']).where('tenant_id', '=', tenantId).where('due_at', '<=', new Date()).execute());
      if (!timers.length) return;
      for (const tm of timers as TimerRow[]) {
        try { await run((tx) => executeTimer(tx, tm)); } catch (e) { await run((tx) => recordStepFailure(tx, tm, e)); }
      }
    }
  }
  async function activate(name: string, d: WorkflowDefinition) {
    const w = await run((tx) => createWorkflow(tx, tenantId, { name, definition: d }, owner));
    await run((tx) => publishWorkflow(tx, tenantId, w.id, owner));
    return w.id;
  }
  const runsOf = (workflowId: string) => run((tx) => tx.selectFrom('workflow_runs').selectAll().where('workflow_id', '=', workflowId).orderBy('started_at').execute());
  const newContact = (name: string, extra: Record<string, unknown> = {}) => run((tx) => createContact(tx, tenantId, CreateContactInput.parse({ fullName: name, ...extra }), owner));

  beforeAll(async () => {
    db = createDb({ connectionString: url, max: 3 });
    await migrate(db);
    await seedDemo(db);
    const r = await withSystem(db, (tx) => signupTenant(tx, { name: `Shop M18 ${suffix}`, ownerEmail: `chu.${suffix}@m18.vn`, ownerName: 'Chủ M18' }));
    tenantId = r.tenant.id;
    owner = { type: 'user', id: r.owner!.id };
  });
  afterAll(async () => { await db?.destroy(); });

  it('khách mới: gắn nhãn, điều kiện đúng thì tạo việc; lần chạy hoàn tất, dòng thời gian có workflow', async () => {
    const wf = await activate('Chào khách mới', def([
      { id: 'trigger', type: 'trigger', config: { kind: 'contact.created' } },
      { id: 'tag', type: 'update_contact', config: { addTags: ['Mới'] } },
      { id: 'if', type: 'condition', config: { groups: [{ rules: [{ field: 'contact.tags', op: 'contains', value: 'Mới' }] }] } },
      { id: 'task', type: 'create_task', config: { title: 'Gọi chào {{contact.full_name}}', dueInMinutes: 60 } },
    ], [['trigger', 'tag'], ['tag', 'if'], ['if', 'task', 'yes']]));
    const c = await emit((tx) => createContact(tx, tenantId, CreateContactInput.parse({ fullName: `Khách WF ${suffix}` }), owner));
    await drain();
    const [r] = await runsOf(wf);
    expect(r?.status).toBe('completed');
    const task = await run((tx) => tx.selectFrom('tasks').select(['title', 'assignee_id']).where('contact_id', '=', c.id).executeTakeFirst());
    expect(task?.title).toBe(`Gọi chào Khách WF ${suffix}`);
    // Khách chưa có người phụ trách: việc giao cho chủ cửa hàng
    expect(task?.assignee_id).toBe(owner.id);
    const contact = await run((tx) => tx.selectFrom('contacts').select('tags').where('id', '=', c.id).executeTakeFirstOrThrow());
    expect(contact.tags).toContain('Mới');
    const tl = await run((tx) => tx.selectFrom('timeline_events').select('kind').where('contact_id', '=', c.id).execute());
    expect(tl.map((t) => t.kind)).toEqual(expect.arrayContaining(['workflow.started', 'workflow.completed']));
    const detail = await run((tx) => getRunDetail(tx, r!.id));
    expect(detail.steps.map((s) => `${s.node_id}:${s.status}`)).toEqual(['trigger:completed', 'tag:completed', 'if:completed', 'task:completed']);
    await run((tx) => setWorkflowStatus(tx, tenantId, wf, 'archived', owner));
  });

  it('chống vòng lặp: workflow gắn nhãn khi được gắn nhãn chỉ chạy một lần trong 5 phút', async () => {
    const wf = await activate('Vòng lặp', def([
      { id: 'trigger', type: 'trigger', config: { kind: 'contact.tag_added', tag: 'Lặp' } },
      { id: 'tag', type: 'update_contact', config: { addTags: ['Lặp 2'] } },
    ], [['trigger', 'tag']]));
    const wf2 = await activate('Vòng lặp 2', def([
      { id: 'trigger', type: 'trigger', config: { kind: 'contact.tag_added', tag: 'Lặp 2' } },
      { id: 'tag', type: 'update_contact', config: { addTags: ['Lặp'], removeTags: ['Lặp'] } },
    ], [['trigger', 'tag']]));
    const c = await newContact(`Lặp ${suffix}`);
    await emit((tx) => updateContact(tx, tenantId, c.id, UpdateContactInput.parse({ tags: ['Lặp'] }), owner));
    // Gắn nhãn lần hai (sự kiện mới) trong 5 phút: bị chặn
    await emit((tx) => updateContact(tx, tenantId, c.id, UpdateContactInput.parse({ tags: [] }), owner));
    await emit((tx) => updateContact(tx, tenantId, c.id, UpdateContactInput.parse({ tags: ['Lặp'] }), owner));
    await drain();
    expect(await runsOf(wf)).toHaveLength(1);
    expect((await runsOf(wf))[0]!.status).toBe('completed');
    await run((tx) => setWorkflowStatus(tx, tenantId, wf, 'archived', owner));
    await run((tx) => setWorkflowStatus(tx, tenantId, wf2, 'archived', owner));
  });

  it('duyệt 2 cấp: chủ duyệt cấp 1, từ chối cấp 2 thì đi ngả từ chối; người không được chỉ định không duyệt được', async () => {
    const wf = await activate('Duyệt 2 cấp', def([
      { id: 'trigger', type: 'trigger', config: { kind: 'manual' } },
      { id: 'a1', type: 'approval', config: { title: 'Duyệt cấp 1 cho {{contact.full_name}}', approver: { kind: 'role', role: 'owner' } } },
      { id: 'a2', type: 'approval', config: { title: 'Duyệt cấp 2', approver: { kind: 'user', userId: owner.id } } },
      { id: 'ok', type: 'notify', config: { to: { kind: 'owner' }, title: 'Đã duyệt đủ' } },
      { id: 'no', type: 'create_task', config: { title: 'Bị từ chối' } },
    ], [['trigger', 'a1'], ['a1', 'a2', 'approved'], ['a1', 'no', 'rejected'], ['a2', 'ok', 'approved'], ['a2', 'no', 'rejected']]));
    const c = await newContact(`Duyệt ${suffix}`);
    const started = await run((tx) => runManually(tx, tenantId, wf, { contactId: c.id }, owner, 'owner'));
    expect(started.status).toBe('started');
    await drain();
    const pending = () => run((tx) => tx.selectFrom('approval_requests').selectAll().where('source', '=', 'workflow').where('status', '=', 'pending').where('run_id', '=', (started as any).runId).execute());
    const [p1] = await pending();
    expect(p1?.title).toBe(`Duyệt cấp 1 cho Duyệt ${suffix}`);
    await expect(run((tx) => decideApproval(tx, tenantId, p1!.id, true, { type: 'user', id: owner.id }, { role: 'sales' }))).rejects.toThrow(/không phải người được chỉ định/);
    await run((tx) => decideApproval(tx, tenantId, p1!.id, true, owner, { role: 'owner' }));
    await drain();
    const [p2] = await pending();
    expect(p2?.node_id).toBe('a2');
    await run((tx) => decideApproval(tx, tenantId, p2!.id, false, owner, { role: 'manager' }));
    await drain();
    const [r] = await runsOf(wf);
    expect(r?.status).toBe('completed');
    const detail = await run((tx) => getRunDetail(tx, r!.id));
    expect(detail.steps.filter((s) => s.status === 'completed').map((s) => s.node_id)).toEqual(['trigger', 'a1', 'a2', 'no']);
  });

  it('gửi tin khi khách chưa đồng ý: lỗi không thử lại, báo chủ; ghi đồng ý rồi chạy lại từ bước lỗi thì gửi đúng một tin', async () => {
    const zalo = `z18${suffix}`;
    const inbound = await run((tx) => recordInbound(tx, tenantId, { channel: 'zalo', externalUserId: zalo, externalMessageId: `m${suffix}`, text: 'Chào shop', displayName: 'Khách Zalo WF' }));
    const wf = await activate('Gửi khuyến mãi', def([
      { id: 'trigger', type: 'trigger', config: { kind: 'manual' } },
      { id: 'send', type: 'send_message', config: { purpose: 'marketing', text: 'Ưu đãi cho {{contact.full_name}}' } },
    ], [['trigger', 'send']]));
    const s = await run((tx) => runManually(tx, tenantId, wf, { contactId: inbound.contactId }, owner, 'owner'));
    await drain();
    let [r] = await runsOf(wf);
    expect(r?.status).toBe('failed');
    expect(r?.error).toMatch(/chưa đồng ý nhận tin quảng cáo qua zalo/);
    const note = await run((tx) => tx.selectFrom('notifications').select('title').where('user_id', '=', owner.id).where('link', '=', `/automation/runs/${(s as any).runId}`).executeTakeFirst());
    expect(note?.title).toMatch(/chạy lỗi/);
    await run((tx) => recordConsent(tx, tenantId, { contactId: inbound.contactId, channel: 'zalo', purpose: 'marketing', granted: true, source: 'staff', evidence: { note: 'Khách đồng ý qua chat' } }));
    await run((tx) => retryRun(tx, tenantId, r!.id, owner));
    await drain();
    await run((tx) => retryRun(tx, tenantId, r!.id, owner)).catch(() => null); // đã xong: không chạy lại
    await drain();
    [r] = await runsOf(wf);
    expect(r?.status).toBe('completed');
    const out = await run((tx) => tx.selectFrom('messages').select('text').where('conversation_id', '=', inbound.conversationId).where('direction', '=', 'out').execute());
    expect(out.map((m) => m.text)).toEqual(['Ưu đãi cho Khách Zalo WF']);
  });

  it('bước chờ: tạm dừng workflow thì giữ lần chạy; bật lại thì chạy tiếp theo phiên bản cũ dù đã bật phiên bản mới', async () => {
    const d1 = def([
      { id: 'trigger', type: 'trigger', config: { kind: 'manual' } },
      { id: 'wait', type: 'wait', config: { amount: 2, unit: 'hours' } },
      { id: 'task', type: 'create_task', config: { title: 'Phiên bản 1' } },
    ], [['trigger', 'wait'], ['wait', 'task']]);
    const wf = await activate('Chờ 2 giờ', d1);
    const c = await newContact(`Chờ ${suffix}`);
    await run((tx) => runManually(tx, tenantId, wf, { contactId: c.id }, owner, 'owner'));
    await drain();
    expect((await runsOf(wf))[0]!.status).toBe('waiting');
    // Sửa và bật phiên bản 2: lần chạy dở vẫn theo phiên bản 1
    const d2 = structuredClone(d1); (d2.nodes[2]!.config as any).title = 'Phiên bản 2';
    await run((tx) => saveDraft(tx, tenantId, wf, { definition: d2 }, owner));
    await run((tx) => publishWorkflow(tx, tenantId, wf, owner));
    await run((tx) => setWorkflowStatus(tx, tenantId, wf, 'paused', owner));
    await withSystem(db, (tx) => tx.updateTable('workflow_timers').set({ due_at: new Date(Date.now() - 1000) }).where('tenant_id', '=', tenantId).execute());
    await drain();
    expect((await runsOf(wf))[0]!.status).toBe('waiting');
    await run((tx) => setWorkflowStatus(tx, tenantId, wf, 'active', owner));
    await withSystem(db, (tx) => tx.updateTable('workflow_timers').set({ due_at: new Date(Date.now() - 1000) }).where('tenant_id', '=', tenantId).execute());
    await drain();
    expect((await runsOf(wf))[0]!.status).toBe('completed');
    const task = await run((tx) => tx.selectFrom('tasks').select('title').where('contact_id', '=', c.id).executeTakeFirst());
    expect(task?.title).toBe('Phiên bản 1');
  });

  it('giới hạn theo gói: để trống không giới hạn, đặt số thì chạm là dừng lần chạy mới và báo chủ', async () => {
    const wf = await activate('Giới hạn', def([
      { id: 'trigger', type: 'trigger', config: { kind: 'manual' } },
      { id: 'n', type: 'notify', config: { to: { kind: 'owner' }, title: 'Chạy' } },
    ], [['trigger', 'n']], 1));
    const used = await withSystem(db, async (tx) => Number((await tx.selectFrom('workflow_runs').select((eb) => eb.fn.countAll<string>().as('n')).where('tenant_id', '=', tenantId).executeTakeFirst())?.n));
    await withSystem(db, (tx) => tx.updateTable('tenants').set({ workflow_max_runs_month: used + 1 }).where('id', '=', tenantId).execute());
    const a = await newContact(`Gói A ${suffix}`); const b = await newContact(`Gói B ${suffix}`);
    expect((await run((tx) => runManually(tx, tenantId, wf, { contactId: a.id }, owner, 'owner'))).status).toBe('started');
    const second = await run((tx) => runManually(tx, tenantId, wf, { contactId: b.id }, owner, 'owner'));
    expect(second).toMatchObject({ status: 'limit' });
    const note = await run((tx) => tx.selectFrom('notifications').select('title').where('title', 'like', 'Đã dùng hết%').executeTakeFirst());
    expect(note).toBeTruthy();
    await withSystem(db, (tx) => tx.updateTable('tenants').set({ workflow_max_runs_month: null }).where('id', '=', tenantId).execute());
    expect((await run((tx) => runManually(tx, tenantId, wf, { contactId: b.id }, owner, 'owner'))).status).toBe('started');
  });

  it('lịch sinh nhật: chạy cho khách có sinh nhật hôm nay, mỗi khung giờ một lần; thử workflow không ghi gì', async () => {
    const today = new Date(Date.now() + 7 * 3_600_000);
    const bday = `1990-${String(today.getUTCMonth() + 1).padStart(2, '0')}-${String(today.getUTCDate()).padStart(2, '0')}`;
    const c = await newContact(`Sinh nhật ${suffix}`, { birthday: bday });
    await newContact(`Không sinh nhật ${suffix}`, { birthday: '1990-01-01' === bday ? '1990-06-15' : '1990-01-01' });
    const hhmm = `${String(today.getUTCHours()).padStart(2, '0')}:${String(today.getUTCMinutes()).padStart(2, '0')}`;
    const wf = await activate('Sinh nhật', def([
      { id: 'trigger', type: 'trigger', config: { kind: 'schedule', schedule: { frequency: 'birthday', time: hhmm } } },
      { id: 'tag', type: 'update_contact', config: { addTags: ['Đã chúc'] } },
    ], [['trigger', 'tag']]));
    const test = await run((tx) => testWorkflow(tx, wf, { contactId: c.id }));
    expect(test.steps.map((s) => s.status)).toEqual(['ok', 'ok']);
    expect(await runsOf(wf)).toHaveLength(0);
    expect(await run((tx) => fireSchedules(tx, tenantId))).toBe(1);
    expect(await run((tx) => fireSchedules(tx, tenantId))).toBe(0);
    await drain();
    const runs = await runsOf(wf);
    expect(runs.map((r) => [r.contact_id, r.status])).toEqual([[c.id, 'completed']]);
  });
});
