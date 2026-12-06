import { createEvent, Topics, type Actor, type EventEnvelope } from '@crm/contracts';
import { newId, sql, type Tx } from '@crm/db';
import { enqueue } from '@crm/kafka';
import { createHash, timingSafeEqual } from 'node:crypto';
import { getRole } from './access';
import { canContact } from './consent';
import { addTimeline, contactStats, updateContact, UpdateContactInput } from './contacts';
import { requestReply } from './conversations';
import { canViewField, customText, listCustomFields, type CustomEntity } from './custom-fields';
import { DomainError, invalid } from './errors';
import { industryPack } from './industry-packs';
import { json } from './json';
import { normalizeVnPhone } from './phone';
import { moveDealStage } from './deals';
import { createLead } from './leads';
import { segmentWhere, SegmentFilter } from './segments';
import { createTask, taskTypeIdByCode } from './tasks';
import {
  ApprovalConfig, AssignOwnerConfig, ConditionConfig, CreateLeadConfig, CreateTaskConfig, MoveDealStageConfig, NODE_CATALOG, nextNodes, NotifyConfig,
  SendEmailConfig, SendMessageConfig, SendSmsConfig, SendSurveyConfig, SUBJECT_OF, TriggerConfig, UpdateContactConfig, WaitConfig, WorkflowDefinition, type TriggerKind, type WorkflowNode,
} from './workflow-def';

// ---------- Bộ chạy workflow (M18, Q2: tự xây trên Postgres) ----------
// Mỗi bước tới hạn là một dòng workflow_timers. Worker lấy dòng tới hạn, chạy bước trong transaction của cửa hàng,
// ghi kết quả vào workflow_step_runs rồi xếp bước kế tiếp. Lỗi thì xếp lần thử lại (L10).

/** L07: chuỗi workflow gọi nhau tối đa 3 tầng. */
export const MAX_DEPTH = 3;
/** L10: thử lại sau 1, 5, 30 phút. */
export const RETRY_MINUTES = [1, 5, 30];
/** L09 */
export const MAX_RUN_DAYS = 180;
/** Hạn giữ một bước khi worker chạy (quá hạn thì worker khác lấy lại). */
const LOCK_MINUTES = 5;

/** Actor của workflow khi gọi hàm nghiệp vụ: id chứa lần chạy để truy ngược và tính độ sâu chuỗi (L07). */
export const workflowActor = (runId: string): Actor => ({ type: 'system', id: `workflow:${runId}` });
const runIdOfActor = (a?: Actor) => (a?.type === 'system' && a.id.startsWith('workflow:') ? a.id.slice(9) : null);

/** Lỗi không thử lại (cấu hình sai, thiếu quyền, khách từ chối nhận tin). */
export class StepFailure extends Error {
  constructor(message: string, readonly retryable = false) { super(message); }
}

/** UUID cố định từ chuỗi (lịch chạy: mỗi khách mỗi khung giờ chỉ một lần chạy). */
export function stableId(...parts: string[]) {
  const h = createHash('sha1').update(parts.join('|')).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${((parseInt(h.slice(16, 18), 16) & 0x3f) | 0x80).toString(16)}${h.slice(18, 20)}-${h.slice(20, 32)}`;
}

// ---------- Kích hoạt ----------

type Subject = { type: 'contact' | 'lead' | 'deal' | 'order' | 'conversation' | 'none'; id: string | null; contactId: string | null };

/** Sự kiện outbox → trigger workflow tương ứng và bản ghi chính. */
export function triggerFromEvent(topic: string, data: Record<string, any>): { kinds: TriggerKind[]; subject: Subject } | null {
  switch (topic) {
    case Topics.ContactChanged:
      if (data.change === 'created') return { kinds: ['contact.created'], subject: { type: 'contact', id: data.contactId, contactId: data.contactId } };
      if (Array.isArray(data.addedTags) && data.addedTags.length) return { kinds: ['contact.tag_added'], subject: { type: 'contact', id: data.contactId, contactId: data.contactId } };
      return null;
    case Topics.LeadCreated: return { kinds: ['lead.created'], subject: { type: 'lead', id: data.leadId, contactId: data.contactId } };
    case Topics.DealStageChanged: return { kinds: ['deal.stage_changed'], subject: { type: 'deal', id: data.dealId, contactId: data.contactId ?? null } };
    case Topics.OrderCreated: return { kinds: ['order.created'], subject: { type: 'order', id: data.orderId, contactId: data.contactId ?? null } };
    // Chỉ chạy khi đơn đã thu đủ (thanh toán nhiều lần thì lần cuối mới kích hoạt)
    case Topics.PaymentSucceeded: return data.fullyPaid === false ? null : { kinds: ['order.paid'], subject: { type: 'order', id: data.orderId, contactId: data.contactId ?? null } };
    // M12a: chỉ hoá đơn gốc (không chạy lại khi điều chỉnh, thay thế)
    case Topics.InvoiceIssued: return data.kind !== 'original' ? null : { kinds: ['invoice.issued'], subject: { type: 'order', id: data.orderId, contactId: data.contactId ?? null } };
    case Topics.MessageReceived: return { kinds: ['message.received'], subject: { type: 'conversation', id: data.conversationId, contactId: data.contactId } };
    default: return null;
  }
}
export const TRIGGER_TOPICS = [Topics.ContactChanged, Topics.LeadCreated, Topics.DealStageChanged, Topics.OrderCreated, Topics.PaymentSucceeded, Topics.InvoiceIssued, Topics.MessageReceived];

/** Lọc thêm theo cấu hình trigger (nhãn, nguồn, giai đoạn, kênh). */
function triggerMatches(t: TriggerConfig, data: Record<string, any>) {
  if (t.kind === 'contact.tag_added' && t.tag && !(data.addedTags ?? []).includes(t.tag)) return false;
  if (t.kind === 'lead.created' && t.source && data.source !== t.source) return false;
  if (t.kind === 'deal.stage_changed' && t.stageId && data.to !== t.stageId) return false;
  if (t.kind === 'message.received' && t.channel && data.channel !== t.channel) return false;
  return true;
}
type TriggerConfig = import('zod').infer<typeof TriggerConfig>;

/** Nhận một sự kiện nghiệp vụ: tạo lần chạy cho mọi workflow đang bật khớp trigger. Trả về số lần chạy mới. */
export async function startRunsForEvent(tx: Tx, tenantId: string, topic: string, ev: EventEnvelope): Promise<{ started: number; blocked: number }> {
  const data = (ev.data ?? {}) as Record<string, any>;
  const m = triggerFromEvent(topic, data);
  if (!m) return { started: 0, blocked: 0 };
  // Độ sâu chuỗi: sự kiện do một lần chạy workflow gây ra thì sâu hơn một tầng (L07)
  const parent = runIdOfActor(ev.actor);
  const depth = parent ? ((await tx.selectFrom('workflow_runs').select('depth').where('id', '=', parent).executeTakeFirst())?.depth ?? 0) + 1 : 0;
  const wfs = await tx.selectFrom('workflows').select(['id', 'active_version']).where('status', '=', 'active').where('trigger_kind', 'in', m.kinds).execute();
  let started = 0; let blocked = 0;
  for (const wf of wfs) {
    const def = await loadVersion(tx, wf.id, wf.active_version!);
    const t = triggerConfigOf(def);
    if (!t || !triggerMatches(t, data)) continue;
    const contactId = m.subject.contactId ?? (await contactOfSubject(tx, m.subject));
    const r = await startWorkflowRun(tx, tenantId, wf.id, wf.active_version!, def, { ...m.subject, contactId }, { eventId: ev.eventId, depth, trigger: { topic, ...data } });
    if (r.status === 'started') started++; else if (r.status === 'blocked') blocked++;
  }
  return { started, blocked };
}

export async function loadVersion(tx: Tx, workflowId: string, version: number): Promise<WorkflowDefinition> {
  const v = await tx.selectFrom('workflow_versions').select('definition').where('workflow_id', '=', workflowId).where('version', '=', version).executeTakeFirstOrThrow();
  return WorkflowDefinition.parse(v.definition);
}
export function triggerConfigOf(def: WorkflowDefinition) {
  const n = def.nodes.find((x) => x.type === 'trigger');
  const r = n ? TriggerConfig.safeParse(n.config) : null;
  return r?.success ? r.data : null;
}

async function contactOfSubject(tx: Tx, s: Subject): Promise<string | null> {
  if (!s.id) return null;
  if (s.type === 'contact') return s.id;
  const table = ({ lead: 'leads', deal: 'deals', order: 'orders', conversation: 'conversations' } as const)[s.type as 'lead'];
  if (!table) return null;
  const r = await tx.selectFrom(table).select('contact_id').where('id', '=', s.id).executeTakeFirst();
  return r?.contact_id ?? null;
}

export type StartResult = { status: 'started'; runId: string } | { status: 'blocked' | 'limit' | 'duplicate' | 'depth'; reason: string };

/**
 * Tạo lần chạy: kiểm tra độ sâu chuỗi (L07), chống vòng lặp (L06), giới hạn gói (L08, Q5), rồi xếp bước đầu tiên.
 */
export async function startWorkflowRun(tx: Tx, tenantId: string, workflowId: string, version: number, def: WorkflowDefinition, subject: Subject,
  opts: { eventId?: string | null; depth?: number; trigger?: Record<string, unknown>; startedBy?: string | null }): Promise<StartResult> {
  const depth = opts.depth ?? 0;
  if (depth >= MAX_DEPTH) return { status: 'depth', reason: `Chuỗi workflow gọi nhau quá ${MAX_DEPTH} tầng` };
  if (subject.id) {
    const since = new Date(Date.now() - def.settings.cooldownMinutes * 60_000);
    const recent = await tx.selectFrom('workflow_runs').select('id').where('workflow_id', '=', workflowId).where('subject_id', '=', subject.id).where('started_at', '>', since).executeTakeFirst();
    if (recent) return { status: 'blocked', reason: `Bản ghi vừa chạy workflow này trong ${def.settings.cooldownMinutes} phút` };
  }
  const limit = await runLimitReached(tx, tenantId);
  if (limit) return { status: 'limit', reason: limit };
  const triggerNode = def.nodes.find((n) => n.type === 'trigger')!;
  const row = await tx.insertInto('workflow_runs').values({
    tenant_id: tenantId, id: newId(), workflow_id: workflowId, version, subject_type: subject.type, subject_id: subject.id, contact_id: subject.contactId,
    depth, trigger_event_id: opts.eventId ?? null, context: json({ trigger: opts.trigger ?? {}, startedBy: opts.startedBy ?? null }), error: null,
  }).onConflict((oc) => oc.columns(['tenant_id', 'workflow_id', 'trigger_event_id']).where('trigger_event_id', 'is not', null).doNothing()).returning(['id']).executeTakeFirst();
  if (!row) return { status: 'duplicate', reason: 'Sự kiện đã tạo lần chạy' };
  await tx.insertInto('workflow_step_runs').values({ tenant_id: tenantId, id: newId(), run_id: row.id, node_id: triggerNode.id, node_type: 'trigger', status: 'completed', output: json(opts.trigger ?? {}), error: null, finished_at: new Date() }).execute();
  await scheduleNext(tx, tenantId, row.id, def, triggerNode.id, 'next');
  const wf = await tx.selectFrom('workflows').select('name').where('id', '=', workflowId).executeTakeFirst();
  if (subject.contactId) await addTimeline(tx, tenantId, subject.contactId, 'workflow.started', `Workflow "${wf?.name}" bắt đầu chạy`, workflowActor(row.id), row.id);
  await enqueue(tx, Topics.WorkflowRunStarted, createEvent({ type: Topics.WorkflowRunStarted, tenantId, actor: workflowActor(row.id), data: { runId: row.id, workflowId, version, subjectType: subject.type, subjectId: subject.id } }));
  return { status: 'started', runId: row.id };
}

/** Giới hạn số lần chạy mỗi tháng theo gói (để trống = không giới hạn). Chạm giới hạn thì báo Chủ một lần trong tháng. */
async function runLimitReached(tx: Tx, tenantId: string): Promise<string | null> {
  const t = await tx.selectFrom('tenants').select(['workflow_max_runs_month']).where('id', '=', tenantId).executeTakeFirst();
  const max = t?.workflow_max_runs_month;
  if (max == null) return null;
  const monthStart = sql<Date>`date_trunc('month', now() at time zone 'Asia/Ho_Chi_Minh') at time zone 'Asia/Ho_Chi_Minh'`;
  const used = await tx.selectFrom('workflow_runs').select((eb) => eb.fn.countAll<string>().as('n')).where('started_at', '>=', monthStart).executeTakeFirst();
  if (Number(used?.n ?? 0) < max) return null;
  const title = 'Đã dùng hết số lần chạy workflow của tháng';
  const sent = await tx.selectFrom('notifications').select('id').where('title', '=', title).where('created_at', '>=', monthStart).executeTakeFirst();
  if (!sent) await notifyUsers(tx, tenantId, await usersWithRole(tx, 'owner'), { title, body: `Gói hiện tại cho ${max} lần chạy mỗi tháng. Lần chạy mới tạm dừng tới tháng sau hoặc khi nâng gói.`, link: '/automation' });
  return `Đã dùng hết ${max} lần chạy trong tháng theo gói`;
}

// ---------- Xếp và chạy bước ----------

async function scheduleNext(tx: Tx, tenantId: string, runId: string, def: WorkflowDefinition, fromNode: string, output: string) {
  const next = nextNodes(def, fromNode, output);
  if (!next.length) return finishIfIdle(tx, tenantId, runId);
  for (const id of next) await tx.insertInto('workflow_timers').values({ tenant_id: tenantId, id: newId(), run_id: runId, node_id: id, kind: 'step', due_at: new Date() }).execute();
  await tx.updateTable('workflow_runs').set({ status: 'running', updated_at: new Date() }).where('id', '=', runId).where('status', 'in', ['running', 'waiting', 'waiting_approval']).execute();
}

/** Không còn bước nào chờ: lần chạy hoàn tất. */
async function finishIfIdle(tx: Tx, tenantId: string, runId: string) {
  const pending = await tx.selectFrom('workflow_timers').select('id').where('run_id', '=', runId).where('kind', '!=', 'approval_timeout').limit(2).execute();
  // Bộ chạy xóa dòng timer đang chạy sau khi xong, nên còn đúng 1 dòng (chính nó) là đã hết việc
  if (pending.length > 1) return;
  const run = await tx.updateTable('workflow_runs').set({ status: 'completed', finished_at: new Date(), updated_at: new Date() })
    .where('id', '=', runId).where('status', 'in', ['running', 'waiting', 'waiting_approval']).returning(['workflow_id', 'contact_id']).executeTakeFirst();
  if (!run) return;
  if (run.contact_id) {
    const wf = await tx.selectFrom('workflows').select('name').where('id', '=', run.workflow_id).executeTakeFirst();
    await addTimeline(tx, tenantId, run.contact_id, 'workflow.completed', `Workflow "${wf?.name}" đã chạy xong`, workflowActor(runId), runId);
  }
  await enqueue(tx, Topics.WorkflowRunCompleted, createEvent({ type: Topics.WorkflowRunCompleted, tenantId, actor: workflowActor(runId), data: { runId, workflowId: run.workflow_id } }));
}

export type TimerRow = { tenant_id: string; id: string; run_id: string; node_id: string; kind: string; attempt: number };

/**
 * Chạy một bước tới hạn trong transaction của cửa hàng. Ném StepFailure/lỗi thì bộ gọi ghi lỗi ở transaction mới (recordStepFailure).
 * Trả về false nếu chưa chạy (workflow đang tạm dừng: dời 5 phút).
 */
export async function executeTimer(tx: Tx, tm: TimerRow): Promise<'done' | 'held' | 'skipped'> {
  const tenantId = tm.tenant_id;
  const still = await tx.selectFrom('workflow_timers').select('id').where('id', '=', tm.id).forUpdate().skipLocked().executeTakeFirst();
  if (!still) return 'skipped';
  const run = await tx.selectFrom('workflow_runs').selectAll().where('id', '=', tm.run_id).executeTakeFirst();
  const drop = () => tx.deleteFrom('workflow_timers').where('id', '=', tm.id).execute();
  if (!run || ['completed', 'cancelled', 'failed'].includes(run.status)) { await drop(); return 'skipped'; }
  const wf = await tx.selectFrom('workflows').select(['status', 'name']).where('id', '=', run.workflow_id).executeTakeFirstOrThrow();
  // WF-09: tạm dừng thì giữ lần chạy ở bước kế tiếp
  if (wf.status === 'paused') { await tx.updateTable('workflow_timers').set({ due_at: new Date(Date.now() + LOCK_MINUTES * 60_000), locked_until: null }).where('id', '=', tm.id).execute(); return 'held'; }
  if (wf.status === 'archived') { await cancelRun(tx, tenantId, run.id, 'Workflow đã lưu trữ'); return 'skipped'; }
  // L09: lần chạy quá 180 ngày tự đóng
  if (Date.now() - new Date(run.started_at).getTime() > MAX_RUN_DAYS * 86_400_000) { await cancelRun(tx, tenantId, run.id, `Quá ${MAX_RUN_DAYS} ngày`); return 'skipped'; }
  const def = await loadVersion(tx, run.workflow_id, run.version);
  const node = def.nodes.find((n) => n.id === tm.node_id);
  if (!node) { await drop(); throw new StepFailure('Bước không còn trong phiên bản workflow'); }

  // L05: bước đã hoàn tất thì không chạy lại (không gửi tin hai lần)
  const done = await tx.selectFrom('workflow_step_runs').select('id').where('run_id', '=', run.id).where('node_id', '=', node.id).where('status', '=', 'completed').executeTakeFirst();

  if (tm.kind === 'wait') {
    if (!done) await completeStep(tx, tenantId, run.id, node, { waited: true });
    await scheduleNext(tx, tenantId, run.id, def, node.id, 'next');
    await drop(); return 'done';
  }
  if (tm.kind === 'approval_timeout') {
    const a = await tx.updateTable('approval_requests').set({ status: 'expired', decided_at: new Date() })
      .where('run_id', '=', run.id).where('node_id', '=', node.id).where('status', '=', 'pending').returning('id').executeTakeFirst();
    await drop();
    if (a && !done) { await completeStep(tx, tenantId, run.id, node, { decision: 'timeout' }); await scheduleNext(tx, tenantId, run.id, def, node.id, 'timeout'); }
    return 'done';
  }
  if (done) { await drop(); return 'skipped'; }

  const ctx = await loadFacts(tx, run);
  const actor = workflowActor(run.id);
  switch (node.type) {
    case 'wait': {
      const c = WaitConfig.parse(node.config);
      const due = c.mode === 'business' ? addBusinessMinutes(new Date(), toMinutes(c), await businessHours(tx)) : new Date(Date.now() + toMinutes(c) * 60_000);
      await upsertStep(tx, tenantId, run.id, node, 'waiting', { until: due.toISOString() }, tm.attempt);
      await tx.insertInto('workflow_timers').values({ tenant_id: tenantId, id: newId(), run_id: run.id, node_id: node.id, kind: 'wait', due_at: due }).execute();
      await tx.updateTable('workflow_runs').set({ status: 'waiting', updated_at: new Date() }).where('id', '=', run.id).execute();
      await drop(); return 'done';
    }
    case 'approval': {
      const c = ApprovalConfig.parse(node.config);
      const assignees = await resolveRecipients(tx, c.approver.kind === 'owner' ? { kind: 'owner' } : c.approver, ctx);
      if (!assignees.length) throw new StepFailure('Không tìm thấy người duyệt');
      const due = new Date(Date.now() + c.timeoutHours * 3_600_000);
      const title = render(c.title, ctx);
      await tx.insertInto('approval_requests').values({
        tenant_id: tenantId, id: newId(), run_id: run.id, tool: 'workflow.approval', args: json({ workflowId: run.workflow_id, workflowName: wf.name, contactId: run.contact_id, subjectType: run.subject_type, subjectId: run.subject_id }),
        risk: 'medium', source: 'workflow', title, assignee_user_id: c.approver.kind === 'user' ? c.approver.userId : c.approver.kind === 'owner' ? assignees[0] : null,
        assignee_role: c.approver.kind === 'role' ? c.approver.role : null, due_at: due, node_id: node.id,
      }).execute();
      await upsertStep(tx, tenantId, run.id, node, 'waiting', { title, dueAt: due.toISOString() }, tm.attempt);
      await tx.insertInto('workflow_timers').values({ tenant_id: tenantId, id: newId(), run_id: run.id, node_id: node.id, kind: 'approval_timeout', due_at: due }).execute();
      await tx.updateTable('workflow_runs').set({ status: 'waiting_approval', updated_at: new Date() }).where('id', '=', run.id).execute();
      await notifyUsers(tx, tenantId, assignees, { title: `Cần duyệt: ${title}`, body: `Workflow "${wf.name}"`, link: '/ai/approvals' });
      await drop(); return 'done';
    }
    case 'condition': {
      const result = await evaluateCondition(tx, ConditionConfig.parse(node.config), ctx);
      await completeStep(tx, tenantId, run.id, node, { result }, tm.attempt);
      await scheduleNext(tx, tenantId, run.id, def, node.id, result ? 'yes' : 'no');
      await drop(); return 'done';
    }
    default: {
      await assertWorkflowPermission(tx, node);
      const output = await runAction(tx, tenantId, node, ctx, actor);
      await completeStep(tx, tenantId, run.id, node, output, tm.attempt);
      await scheduleNext(tx, tenantId, run.id, def, node.id, 'next');
      await drop(); return 'done';
    }
  }
}

/** Ghi lỗi một bước (transaction riêng, sau khi transaction chạy bước đã rollback): xếp thử lại hoặc đánh dấu lần chạy lỗi. */
export async function recordStepFailure(tx: Tx, tm: TimerRow, err: unknown) {
  const tenantId = tm.tenant_id;
  const message = err instanceof Error ? err.message : String(err);
  const retryable = err instanceof StepFailure ? err.retryable : !(err instanceof DomainError);
  const run = await tx.selectFrom('workflow_runs').selectAll().where('id', '=', tm.run_id).executeTakeFirst();
  await tx.deleteFrom('workflow_timers').where('id', '=', tm.id).execute();
  if (!run || ['completed', 'cancelled', 'failed'].includes(run.status)) return;
  const def = await loadVersion(tx, run.workflow_id, run.version).catch(() => null);
  const node = def?.nodes.find((n) => n.id === tm.node_id);
  await tx.insertInto('workflow_step_runs').values({ tenant_id: tenantId, id: newId(), run_id: run.id, node_id: tm.node_id, node_type: node?.type ?? 'unknown', status: 'failed', attempt: tm.attempt, output: null, error: message.slice(0, 1000), finished_at: new Date() }).execute();
  if (retryable && tm.attempt <= RETRY_MINUTES.length) {
    const due = new Date(Date.now() + RETRY_MINUTES[tm.attempt - 1]! * 60_000);
    await tx.insertInto('workflow_timers').values({ tenant_id: tenantId, id: newId(), run_id: run.id, node_id: tm.node_id, kind: 'retry', attempt: tm.attempt + 1, due_at: due }).execute();
    return;
  }
  await tx.updateTable('workflow_runs').set({ status: 'failed', error: message.slice(0, 1000), updated_at: new Date() }).where('id', '=', run.id).execute();
  const wf = await tx.selectFrom('workflows').select(['name', 'owner_id', 'created_by']).where('id', '=', run.workflow_id).executeTakeFirst();
  const to = [wf?.owner_id ?? wf?.created_by].filter((x): x is string => !!x);
  await notifyUsers(tx, tenantId, to.length ? to : await usersWithRole(tx, 'owner'), { title: `Workflow "${wf?.name}" chạy lỗi`, body: message.slice(0, 300), link: `/automation/runs/${run.id}` });
  await enqueue(tx, Topics.WorkflowRunFailed, createEvent({ type: Topics.WorkflowRunFailed, tenantId, actor: workflowActor(run.id), data: { runId: run.id, workflowId: run.workflow_id, nodeId: tm.node_id, error: message.slice(0, 300) } }));
}

async function upsertStep(tx: Tx, tenantId: string, runId: string, node: WorkflowNode, status: 'waiting' | 'completed', output: unknown, attempt = 1) {
  const open = await tx.selectFrom('workflow_step_runs').select('id').where('run_id', '=', runId).where('node_id', '=', node.id).where('status', '=', 'waiting').executeTakeFirst();
  if (open) await tx.updateTable('workflow_step_runs').set({ status, output: json(output), finished_at: status === 'completed' ? new Date() : null }).where('id', '=', open.id).execute();
  else await tx.insertInto('workflow_step_runs').values({ tenant_id: tenantId, id: newId(), run_id: runId, node_id: node.id, node_type: node.type, status, attempt, output: json(output), error: null, finished_at: status === 'completed' ? new Date() : null }).execute();
}
const completeStep = (tx: Tx, tenantId: string, runId: string, node: WorkflowNode, output: unknown, attempt = 1) => upsertStep(tx, tenantId, runId, node, 'completed', output, attempt);

/** Bước duyệt được quyết (gọi từ decideApproval): đi tiếp theo ngả Duyệt hoặc Từ chối. */
export async function resumeAfterApproval(tx: Tx, tenantId: string, approval: { run_id: string; node_id: string | null; id: string }, approved: boolean, decidedBy: string) {
  if (!approval.node_id) return;
  const run = await tx.selectFrom('workflow_runs').selectAll().where('id', '=', approval.run_id).executeTakeFirst();
  if (!run || run.status !== 'waiting_approval') return;
  const def = await loadVersion(tx, run.workflow_id, run.version);
  const node = def.nodes.find((n) => n.id === approval.node_id);
  if (!node) return;
  await tx.deleteFrom('workflow_timers').where('run_id', '=', run.id).where('node_id', '=', node.id).where('kind', '=', 'approval_timeout').execute();
  await completeStep(tx, tenantId, run.id, node, { decision: approved ? 'approved' : 'rejected', decidedBy });
  const next = nextNodes(def, node.id, approved ? 'approved' : 'rejected');
  if (!next.length) {
    // Hết bước: hoàn tất (không còn timer nào của lần chạy)
    await tx.insertInto('workflow_timers').values({ tenant_id: tenantId, id: newId(), run_id: run.id, node_id: node.id, kind: 'wait', due_at: new Date() }).execute();
    await tx.updateTable('workflow_runs').set({ status: 'running', updated_at: new Date() }).where('id', '=', run.id).execute();
    return;
  }
  await scheduleNext(tx, tenantId, run.id, def, node.id, approved ? 'approved' : 'rejected');
}

/** Hủy lần chạy: xóa bước đang chờ, hết hạn các yêu cầu duyệt. */
export async function cancelRun(tx: Tx, tenantId: string, runId: string, reason: string) {
  await tx.deleteFrom('workflow_timers').where('run_id', '=', runId).execute();
  await tx.updateTable('approval_requests').set({ status: 'expired', decided_at: new Date() }).where('run_id', '=', runId).where('source', '=', 'workflow').where('status', '=', 'pending').execute();
  return tx.updateTable('workflow_runs').set({ status: 'cancelled', error: reason, finished_at: new Date(), updated_at: new Date() })
    .where('id', '=', runId).where('status', 'not in', ['completed', 'cancelled']).returning(['id']).executeTakeFirst();
}

// ---------- Dữ liệu của lần chạy (đọc từ DB lúc chạy, L03) ----------

export type Facts = {
  run: { id: string; workflowId: string; contactId: string | null; subjectType: string; subjectId: string | null };
  contact: Record<string, any> | null; lead: Record<string, any> | null; deal: Record<string, any> | null;
  order: Record<string, any> | null; conversation: Record<string, any> | null; trigger: Record<string, any>;
  /** Trường tùy chỉnh không nhạy cảm của khách, lead, cơ hội, đơn: giá trị gốc (điều kiện) và dạng chữ (chèn vào tin) */
  custom?: Record<string, { values: Record<string, unknown>; text: Record<string, string> }>;
};

export async function loadFacts(tx: Tx, run: { id: string; workflow_id: string; contact_id: string | null; subject_type: string; subject_id: string | null; context: unknown }): Promise<Facts> {
  const f: Facts = {
    run: { id: run.id, workflowId: run.workflow_id, contactId: run.contact_id, subjectType: run.subject_type, subjectId: run.subject_id },
    contact: null, lead: null, deal: null, order: null, conversation: null, trigger: ((run.context as any)?.trigger ?? {}) as Record<string, any>,
  };
  if (run.contact_id) {
    const c = await tx.selectFrom('contacts').selectAll().where('id', '=', run.contact_id).where('deleted_at', 'is', null).executeTakeFirst();
    if (c) {
      const s = await contactStats(tx, c.id);
      const owner = c.owner_id ? await tx.selectFrom('users').select(['full_name']).where('id', '=', c.owner_id).executeTakeFirst() : null;
      f.contact = { ...c, order_count: s.orderCount, total_spent_vnd: s.totalSpentVnd, last_order_at: s.lastOrderAt, owner_name: owner?.full_name ?? null };
    }
  }
  const id = run.subject_id;
  if (id && run.subject_type === 'lead') f.lead = (await tx.selectFrom('leads').selectAll().where('id', '=', id).executeTakeFirst()) ?? null;
  if (id && run.subject_type === 'deal') f.deal = (await tx.selectFrom('deals').selectAll().where('id', '=', id).executeTakeFirst()) ?? null;
  if (id && run.subject_type === 'order') f.order = (await tx.selectFrom('orders').selectAll().where('id', '=', id).executeTakeFirst()) ?? null;
  f.custom = await customFacts(tx, { contact: f.contact, lead: f.lead, deal: f.deal, order: f.order });
  if (id && run.subject_type === 'conversation') {
    const conv = await tx.selectFrom('conversations').selectAll().where('id', '=', id).executeTakeFirst();
    if (conv) {
      const last = await tx.selectFrom('messages').select(['direction', 'created_at']).where('conversation_id', '=', id).where('status', '!=', 'draft').orderBy('created_at', 'desc').executeTakeFirst();
      f.conversation = { ...conv, unanswered: last?.direction === 'in' };
    }
  }
  return f;
}

/** Trường tùy chỉnh workflow được dùng: không nhạy cảm, không giới hạn vai trò (A4). */
async function customFacts(tx: Tx, rows: Partial<Record<'contact' | 'lead' | 'deal' | 'order', Record<string, any> | null>>) {
  const out: NonNullable<Facts['custom']> = {};
  for (const [obj, row] of Object.entries(rows)) {
    if (!row?.custom) continue;
    const values: Record<string, unknown> = {}, text: Record<string, string> = {};
    for (const d of (await listCustomFields(tx, obj as CustomEntity)).filter((x) => canViewField(x, undefined))) {
      const v = (row.custom as Record<string, unknown>)[d.key];
      if (v === undefined) continue;
      values[d.key] = v;
      text[d.key] = await customText(tx, d, v);
    }
    out[obj] = { values, text };
  }
  return out;
}

/** Biến và trường điều kiện từ trường tùy chỉnh của cửa hàng, để trình dựng workflow hiện kèm danh mục có sẵn. */
export async function customWorkflowFields(tx: Tx) {
  const LABEL: Record<string, string> = { contact: 'Khách', lead: 'Lead', deal: 'Cơ hội', order: 'Đơn' };
  const variables: { key: string; label: string }[] = [];
  const conditionFields: typeof CONDITION_FIELDS = [];
  for (const obj of ['contact', 'lead', 'deal', 'order'] as const) {
    for (const d of (await listCustomFields(tx, obj)).filter((x) => canViewField(x, undefined) && x.type !== 'file')) {
      variables.push({ key: `${obj}.${d.key}`, label: `${LABEL[obj]}: ${d.label}` });
      const type = ['number', 'money', 'percent', 'formula'].includes(d.type) ? 'number' : d.type === 'boolean' ? 'bool' : d.type === 'multiselect' ? 'tags' : d.type === 'user' ? 'user' : 'text';
      conditionFields.push({ key: `${obj}.${d.key}`, label: `${LABEL[obj]}: ${d.label}`, type, ...(d.options.length ? { options: d.options } : {}) } as (typeof CONDITION_FIELDS)[number]);
    }
  }
  return { variables, conditionFields };
}

/** Biến chèn trong nội dung: {{contact.full_name}}, {{order.code}}... */
export const TEMPLATE_VARS: { key: string; label: string }[] = [
  { key: 'contact.full_name', label: 'Tên khách' }, { key: 'contact.phone', label: 'SĐT khách' }, { key: 'contact.email', label: 'Email khách' },
  { key: 'contact.owner_name', label: 'Người phụ trách' }, { key: 'contact.total_spent_vnd', label: 'Tổng chi tiêu' },
  { key: 'order.code', label: 'Mã đơn' }, { key: 'order.total_vnd', label: 'Tổng tiền đơn' }, { key: 'deal.title', label: 'Tên cơ hội' }, { key: 'lead.source', label: 'Nguồn lead' },
  { key: 'trigger.text', label: 'Nội dung tin nhắn' },
];
const money = (v: unknown) => `${new Intl.NumberFormat('vi-VN').format(Number(v ?? 0))} ₫`;
export function render(tpl: string, f: Facts) {
  return tpl.replace(/\{\{\s*([a-z_]+)\.([a-z0-9_]+)\s*\}\}/g, (_, obj: string, key: string) => {
    const v = (f as any)[obj]?.[key];
    if (v == null) return f.custom?.[obj]?.text[key] ?? '';
    return key.endsWith('_vnd') ? money(v) : v instanceof Date ? v.toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' }) : String(v);
  });
}

// ---------- Điều kiện ----------

/** Trường dùng trong điều kiện, nhãn và kiểu (giao diện dựng ô chọn từ danh sách này). */
export const CONDITION_FIELDS: { key: string; label: string; type: 'text' | 'number' | 'tags' | 'bool' | 'segment' | 'user'; options?: string[] }[] = [
  { key: 'contact.tags', label: 'Nhãn của khách', type: 'tags' },
  { key: 'contact.source', label: 'Nguồn khách', type: 'text' },
  { key: 'contact.gender', label: 'Giới tính', type: 'text' },
  { key: 'contact.owner_id', label: 'Người phụ trách', type: 'user' },
  { key: 'contact.order_count', label: 'Số đơn của khách', type: 'number' },
  { key: 'contact.total_spent_vnd', label: 'Tổng chi tiêu (đ)', type: 'number' },
  { key: 'contact.segment', label: 'Thuộc phân khúc', type: 'segment' },
  { key: 'lead.status', label: 'Trạng thái lead', type: 'text' },
  { key: 'lead.source', label: 'Nguồn lead', type: 'text' },
  { key: 'deal.stage_id', label: 'Giai đoạn cơ hội', type: 'text' },
  { key: 'order.total_vnd', label: 'Tổng tiền đơn (đ)', type: 'number' },
  { key: 'order.status', label: 'Trạng thái đơn', type: 'text' },
  { key: 'conversation.unanswered', label: 'Tin nhắn chưa được trả lời', type: 'bool' },
  { key: 'conversation.channel', label: 'Kênh hội thoại', type: 'text' },
  { key: 'trigger.text', label: 'Nội dung tin nhắn', type: 'text' },
  { key: 'now.business_hours', label: 'Đang trong giờ mở cửa', type: 'bool' },
];

export async function evaluateCondition(tx: Tx, c: import('zod').infer<typeof ConditionConfig>, f: Facts): Promise<boolean> {
  const groupResults: boolean[] = [];
  for (const g of c.groups) {
    const rs: boolean[] = [];
    for (const r of g.rules) rs.push(await evalRule(tx, r, f));
    groupResults.push(g.match === 'all' ? rs.every(Boolean) : rs.some(Boolean));
  }
  return c.match === 'all' ? groupResults.every(Boolean) : groupResults.some(Boolean);
}

async function evalRule(tx: Tx, r: { field: string; op: string; value?: string | number | boolean | null }, f: Facts): Promise<boolean> {
  if (r.field === 'contact.segment') {
    if (!f.contact || typeof r.value !== 'string') return false;
    const seg = await tx.selectFrom('segments').select('filter').where('id', '=', r.value).executeTakeFirst();
    if (!seg) throw new StepFailure('Phân khúc trong điều kiện không còn tồn tại');
    const hit = await tx.selectFrom('contacts').select('contacts.id').where('contacts.id', '=', f.contact.id).where(segmentWhere(SegmentFilter.parse(seg.filter))).executeTakeFirst();
    return r.op === 'in_segment' || r.op === 'is_true' ? !!hit : !hit;
  }
  let v: unknown;
  if (r.field === 'now.business_hours') v = isOpen(new Date(), await businessHours(tx));
  else {
    const [obj, key] = r.field.split('.');
    v = (f as any)[obj!]?.[key!];
    // Trường tùy chỉnh: {{lead.ngan_sach}} (cột có sẵn được ưu tiên khi trùng tên)
    if (v === undefined && f.custom?.[obj!]) v = f.custom[obj!]!.values[key!];
  }
  const want = r.value;
  const norm = (x: unknown) => String(x ?? '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd');
  switch (r.op) {
    case 'is_empty': return v == null || v === '' || (Array.isArray(v) && !v.length);
    case 'not_empty': return !(v == null || v === '' || (Array.isArray(v) && !v.length));
    case 'is_true': return v === true;
    case 'is_false': return v !== true;
    case 'eq': return Array.isArray(v) ? v.includes(want) : norm(v) === norm(want);
    case 'neq': return Array.isArray(v) ? !v.includes(want) : norm(v) !== norm(want);
    case 'contains': return Array.isArray(v) ? v.some((x) => norm(x) === norm(want)) : norm(v).includes(norm(want));
    case 'not_contains': return Array.isArray(v) ? !v.some((x) => norm(x) === norm(want)) : !norm(v).includes(norm(want));
    case 'gt': return Number(v) > Number(want);
    case 'gte': return Number(v) >= Number(want);
    case 'lt': return Number(v) < Number(want);
    case 'lte': return Number(v) <= Number(want);
    default: return false;
  }
}

// ---------- Giờ mở cửa (WF-05) ----------

type Hours = Partial<Record<'sun' | 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat', [string, string]>>;
const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;
/** Giờ Việt Nam cố định UTC+7 (không đổi giờ mùa hè). */
const VN = 7 * 3_600_000;
export async function businessHours(tx: Tx): Promise<Hours> {
  const t = await tx.selectFrom('tenants').select(['business_hours', 'industry']).executeTakeFirst();
  const h = (t?.business_hours ?? {}) as Hours;
  if (Object.keys(h).length) return h;
  // Chưa cài giờ: lấy giờ mặc định của gói ngành (spa 9-21, phòng khám 8-20...), gói không khai báo thì 8:00-17:30 thứ 2 đến thứ 7
  const pack = industryPack(t?.industry).businessHours;
  if (pack && Object.keys(pack).length) return pack as Hours;
  return { mon: ['08:00', '17:30'], tue: ['08:00', '17:30'], wed: ['08:00', '17:30'], thu: ['08:00', '17:30'], fri: ['08:00', '17:30'], sat: ['08:00', '17:30'] };
}
const hm = (s: string) => { const [h, m] = s.split(':').map(Number); return h! * 60 + m!; };
export function isOpen(at: Date, hours: Hours) {
  const local = new Date(at.getTime() + VN);
  const day = hours[DAYS[local.getUTCDay()]!];
  if (!day) return false;
  const min = local.getUTCHours() * 60 + local.getUTCMinutes();
  return min >= hm(day[0]) && min < hm(day[1]);
}
/** Cộng N phút làm việc: bỏ qua giờ đóng cửa và ngày nghỉ. */
export function addBusinessMinutes(from: Date, minutes: number, hours: Hours): Date {
  if (!Object.values(hours).some(Boolean)) return new Date(from.getTime() + minutes * 60_000);
  let left = minutes;
  let local = new Date(from.getTime() + VN);
  for (let guard = 0; guard < 800 && left > 0; guard++) {
    const day = hours[DAYS[local.getUTCDay()]!];
    const nowMin = local.getUTCHours() * 60 + local.getUTCMinutes();
    const dayStart = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate());
    if (day && nowMin < hm(day[1])) {
      const start = Math.max(nowMin, hm(day[0]));
      const avail = hm(day[1]) - start;
      if (left <= avail) return new Date(dayStart + (start + left) * 60_000 - VN);
      left -= avail;
    }
    local = new Date(dayStart + 86_400_000);
  }
  return new Date(local.getTime() - VN);
}
const toMinutes = (c: { amount: number; unit: string }) => c.amount * (c.unit === 'days' ? 1440 : c.unit === 'hours' ? 60 : 1);

// ---------- Người nhận ----------

export async function usersWithRole(tx: Tx, role: string) {
  // Người đã mời chưa đăng nhập vẫn nhận (thấy khi vào lần đầu); bỏ người bị khóa, đã nghỉ
  return (await tx.selectFrom('users').select('id').where('role', '=', role).where('status', 'not in', ['locked', 'left', 'expired']).execute()).map((u) => u.id);
}
async function resolveRecipients(tx: Tx, to: { kind: 'owner' } | { kind: 'user'; userId: string } | { kind: 'role'; role: string }, f: Facts): Promise<string[]> {
  if (to.kind === 'user') return [to.userId];
  if (to.kind === 'role') return usersWithRole(tx, to.role);
  const owner = (f.deal?.owner_id ?? f.lead?.owner_id ?? f.conversation?.assignee_id ?? f.contact?.owner_id) as string | null | undefined;
  if (owner) return [owner];
  // Khách chưa có người phụ trách: báo quản lý và chủ
  const mgr = await usersWithRole(tx, 'manager');
  return mgr.length ? mgr : usersWithRole(tx, 'owner');
}
export async function notifyUsers(tx: Tx, tenantId: string, userIds: string[], n: { title: string; body?: string; link?: string }) {
  for (const u of [...new Set(userIds)]) {
    await tx.insertInto('notifications').values({ tenant_id: tenantId, id: newId(), user_id: u, title: n.title.slice(0, 200), body: n.body?.slice(0, 1000) ?? null, link: n.link ?? null }).execute();
  }
}

// ---------- Hành động ----------

/** L01: hành động không vượt quyền vai trò "Workflow" của cửa hàng. */
async function assertWorkflowPermission(tx: Tx, node: WorkflowNode) {
  const need = NODE_CATALOG[node.type].permission;
  if (!need) return;
  const role = await getRole(tx, 'workflow');
  if (!role?.permissions.includes(need)) throw new StepFailure(`Vai trò Workflow không có quyền "${need}". Chủ cửa hàng cấp thêm ở Quản trị > Vai trò & quyền`);
}

async function runAction(tx: Tx, tenantId: string, node: WorkflowNode, f: Facts, actor: Actor): Promise<Record<string, unknown>> {
  const needContact = () => { if (!f.contact) throw new StepFailure('Lần chạy không gắn với khách nào'); return f.contact; };
  switch (node.type) {
    case 'update_contact': {
      const c = UpdateContactConfig.parse(node.config);
      const contact = needContact();
      const tags = new Set<string>(contact.tags ?? []);
      c.addTags.forEach((t) => tags.add(t)); c.removeTags.forEach((t) => tags.delete(t));
      await updateContact(tx, tenantId, contact.id, UpdateContactInput.parse({ tags: [...tags], ...(c.source ? { source: c.source } : {}) }), actor);
      return { addTags: c.addTags, removeTags: c.removeTags };
    }
    case 'assign_owner': {
      const c = AssignOwnerConfig.parse(node.config);
      const userId = c.mode === 'user' ? c.userId : await pickFromTeam(tx, c.teamId, c.mode, f.run.workflowId);
      const user = await tx.selectFrom('users').select(['id', 'full_name', 'status']).where('id', '=', userId).executeTakeFirst();
      if (!user || ['locked', 'left', 'expired'].includes(user.status)) throw new StepFailure('Người được giao không còn hoạt động');
      if (f.lead) await tx.updateTable('leads').set({ owner_id: user.id }).where('id', '=', f.lead.id).execute();
      if (f.deal) await tx.updateTable('deals').set({ owner_id: user.id, updated_at: new Date() }).where('id', '=', f.deal.id).execute();
      if (f.conversation) await tx.updateTable('conversations').set({ assignee_id: user.id }).where('id', '=', f.conversation.id).execute();
      if (f.contact && (!f.lead && !f.deal || !f.contact.owner_id)) await updateContact(tx, tenantId, f.contact.id, UpdateContactInput.parse({ ownerId: user.id }), actor);
      await notifyUsers(tx, tenantId, [user.id], { title: `Bạn được giao ${f.lead ? 'lead' : f.deal ? 'cơ hội' : 'khách'} ${f.contact?.full_name ?? ''}`.trim(), link: f.contact ? `/contacts/${f.contact.id}` : undefined });
      return { userId: user.id, userName: user.full_name };
    }
    case 'create_task': {
      const c = CreateTaskConfig.parse(node.config);
      const [assignee] = await resolveRecipients(tx, c.assignee, f);
      const ref = f.deal ? { type: 'deal' as const, id: f.deal.id as string } : f.lead ? { type: 'lead' as const, id: f.lead.id as string }
        : f.order ? { type: 'order' as const, id: f.order.id as string } : f.conversation ? { type: 'conversation' as const, id: f.conversation.id as string } : null;
      // T05: cùng workflow, cùng bước, cùng đối tượng chỉ một việc đang mở
      const task = await createTask(tx, tenantId, {
        title: render(c.title, f).slice(0, 200), contactId: f.contact?.id ?? null, ref, assigneeId: assignee ?? null, priority: c.priority,
        typeId: c.typeCode ? await taskTypeIdByCode(tx, tenantId, c.typeCode) : null, dueAt: new Date(Date.now() + c.dueInMinutes * 60_000),
      }, actor, { source: 'workflow', dedupKey: `wf:${f.run.workflowId}:${node.id}:${f.run.subjectId ?? f.run.contactId ?? f.run.id}`, defaultAssignee: null });
      return { taskId: task.id, assignee, deduped: task.deduped };
    }
    case 'notify': {
      const c = NotifyConfig.parse(node.config);
      const to = await resolveRecipients(tx, c.to, f);
      await notifyUsers(tx, tenantId, to, { title: render(c.title, f), body: c.body ? render(c.body, f) : undefined, link: f.contact ? `/contacts/${f.contact.id}` : undefined });
      return { to };
    }
    case 'send_message': {
      const c = SendMessageConfig.parse(node.config);
      const contact = needContact();
      let q = tx.selectFrom('conversations').select(['id', 'channel']).where('contact_id', '=', contact.id).orderBy('last_message_at', sql`desc nulls last`);
      if (c.channel !== 'auto') q = q.where('channel', '=', c.channel);
      const conv = f.conversation && (c.channel === 'auto' || f.conversation.channel === c.channel) ? { id: f.conversation.id as string, channel: f.conversation.channel as string } : await q.executeTakeFirst();
      if (!conv) throw new StepFailure(`Khách chưa từng nhắn qua ${c.channel === 'auto' ? 'kênh nào' : c.channel}, không gửi được`);
      // L02: kiểm tra đồng ý y như người gửi (M13)
      if (!(await canContact(tx, contact.id, conv.channel, c.purpose))) throw new StepFailure(`Khách chưa đồng ý nhận tin ${c.purpose === 'marketing' ? 'quảng cáo' : c.purpose === 'care' ? 'chăm sóc' : ''} qua ${conv.channel}`.replace('  ', ' '));
      const text = render(c.text, f);
      const r = await requestReply(tx, tenantId, conv.id, text, actor);
      return { conversationId: conv.id, channel: conv.channel, messageId: r.messageId, text };
    }
    case 'send_sms': case 'send_email': {
      // Nạp lúc chạy để tránh vòng import giữa các module (orders → … → workflow-engine)
      const [{ queueSms }, { queueEmail }, { emailLinksFrom, envPublicLinks }] = await Promise.all([import('./sms'), import('./email'), import('./surveys')]);
      const c = (node.type === 'send_sms' ? SendSmsConfig : SendEmailConfig).parse(node.config);
      const contact = needContact();
      const params = Object.fromEntries(Object.entries(c.params).map(([k, v]) => [k, render(v, f)]));
      const body = { contactId: contact.id, templateId: c.templateId, params, ref: { type: 'workflow_run', id: f.run.id } };
      const m = node.type === 'send_sms'
        ? await queueSms(tx, tenantId, body, actor, { source: 'workflow' })
        : await queueEmail(tx, tenantId, body, actor, emailLinksFrom(envPublicLinks(), tenantId), { source: 'workflow' });
      // L02: không đồng ý, ngoài giờ, khách mẫu... thì bước báo lỗi rõ ràng
      if (m.status === 'skipped') throw new StepFailure(m.error ?? 'Không gửi được');
      return { messageId: m.id, channel: node.type === 'send_sms' ? 'sms' : 'email' };
    }
    case 'send_survey': {
      const { envPublicLinks, sendSurvey } = await import('./surveys');
      const c = SendSurveyConfig.parse(node.config);
      const contact = needContact();
      const r = await sendSurvey(tx, tenantId, c.surveyId, { contactId: contact.id, channel: c.channel, ref: { type: 'workflow_run', id: f.run.id } }, actor, envPublicLinks(), { source: 'workflow' });
      if (r.skipped) throw new StepFailure(r.skipped);
      return { responseId: r.responseId, channel: c.channel };
    }
    case 'create_lead': {
      const c = CreateLeadConfig.parse(node.config);
      const contact = needContact();
      const lead = await createLead(tx, tenantId, { contactId: contact.id, source: c.source, ownerId: contact.owner_id ?? undefined } as any, actor);
      return { leadId: (lead as any).id };
    }
    case 'move_deal_stage': {
      const c = MoveDealStageConfig.parse(node.config);
      if (!f.deal) throw new StepFailure('Lần chạy không gắn với cơ hội');
      await moveDealStage(tx, tenantId, f.deal.id, c.stageId, actor);
      return { stageId: c.stageId };
    }
    default: throw invalid(`Bước ${node.type} chưa hỗ trợ`);
  }
}

/** Xoay vòng (theo lần giao gần nhất của workflow này) hoặc người ít việc mở nhất trong nhóm. */
async function pickFromTeam(tx: Tx, teamId: string, mode: 'round_robin' | 'least_loaded', workflowId: string): Promise<string> {
  const members = await tx.selectFrom('users').select('id').where('team_id', '=', teamId).where('status', 'not in', ['locked', 'left', 'expired']).where('role', 'not in', ['agent', 'workflow']).orderBy('id').execute();
  if (!members.length) throw new StepFailure('Nhóm không có nhân viên đang hoạt động');
  if (mode === 'least_loaded') {
    const loads = await tx.selectFrom('tasks').select(['assignee_id', (eb) => eb.fn.countAll<string>().as('n')]).where('status', 'in', ['open', 'in_progress'])
      .where('assignee_id', 'in', members.map((m) => m.id)).groupBy('assignee_id').execute();
    const n = new Map(loads.map((l) => [l.assignee_id, Number(l.n)]));
    return members.map((m) => m.id).sort((a, b) => (n.get(a) ?? 0) - (n.get(b) ?? 0))[0]!;
  }
  const last = await sql<{ uid: string | null }>`
    select s.output->>'userId' as uid from workflow_step_runs s join workflow_runs r on r.id = s.run_id and r.tenant_id = s.tenant_id
    where r.workflow_id = ${workflowId} and s.node_type = 'assign_owner' and s.status = 'completed' order by s.finished_at desc limit 1`.execute(tx);
  const i = members.findIndex((m) => m.id === last.rows[0]?.uid);
  return members[(i + 1) % members.length]!.id;
}

export { SUBJECT_OF };

// ---------- Lịch chạy (hằng ngày, hằng tuần, sinh nhật) ----------

/** Khung giờ được phép chạy bù khi bộ lập lịch trễ. */
const SCHEDULE_WINDOW_MIN = 30;
/** Tối đa khách mỗi lần chạy theo lịch. */
export const SCHEDULE_MAX_CONTACTS = 5000;

/** Chạy các workflow theo lịch của một cửa hàng đã tới giờ. Mỗi khung giờ chỉ chạy một lần. Trả về số lần chạy mới. */
export async function fireSchedules(tx: Tx, tenantId: string, now = new Date()): Promise<number> {
  const wfs = await tx.selectFrom('workflows').select(['id', 'active_version', 'schedule_slot']).where('status', '=', 'active').where('trigger_kind', '=', 'schedule').execute();
  const local = new Date(now.getTime() + VN);
  const day = local.toISOString().slice(0, 10);
  const nowMin = local.getUTCHours() * 60 + local.getUTCMinutes();
  let started = 0;
  for (const wf of wfs) {
    const def = await loadVersion(tx, wf.id, wf.active_version!);
    const s = triggerConfigOf(def)?.schedule;
    if (!s) continue;
    const at = hm(s.time);
    if (nowMin < at || nowMin >= at + SCHEDULE_WINDOW_MIN) continue;
    if (s.frequency === 'weekly' && local.getUTCDay() !== s.weekday) continue;
    const slot = `${day} ${s.time}`;
    if (wf.schedule_slot === slot) continue;
    await tx.updateTable('workflows').set({ schedule_slot: slot }).where('id', '=', wf.id).execute();
    let q = tx.selectFrom('contacts').select('contacts.id').where('contacts.deleted_at', 'is', null).where('contacts.merged_into', 'is', null).where('contacts.anonymized_at', 'is', null);
    if (s.frequency === 'birthday') {
      q = q.where(sql<boolean>`extract(month from contacts.birthday) = ${local.getUTCMonth() + 1} and extract(day from contacts.birthday) = ${local.getUTCDate()}`);
    }
    if (s.segmentId) {
      const seg = await tx.selectFrom('segments').select('filter').where('id', '=', s.segmentId).executeTakeFirst();
      if (!seg) continue;
      q = q.where(segmentWhere(SegmentFilter.parse(seg.filter)));
    }
    const contacts = await q.orderBy('contacts.id').limit(SCHEDULE_MAX_CONTACTS).execute();
    for (const c of contacts) {
      const r = await startWorkflowRun(tx, tenantId, wf.id, wf.active_version!, def, { type: 'contact', id: c.id, contactId: c.id },
        { eventId: stableId(wf.id, slot, c.id), trigger: { schedule: s.frequency, slot } });
      if (r.status === 'started') started++;
      else if (r.status === 'limit') return started;
    }
  }
  return started;
}

// ---------- Webhook vào ----------

/** Hệ thống khác gọi webhook: kiểm tra khóa, gắn khách theo SĐT hoặc email trong nội dung (nếu có). */
export async function startFromWebhook(tx: Tx, tenantId: string, workflowId: string, token: string, body: Record<string, unknown>): Promise<StartResult> {
  const w = await tx.selectFrom('workflows').select(['id', 'status', 'active_version', 'trigger_kind']).where('id', '=', workflowId).executeTakeFirst();
  if (!w || w.trigger_kind !== 'webhook' || !w.active_version) throw new DomainError('not_found', 'Không tìm thấy webhook');
  const def = await loadVersion(tx, w.id, w.active_version);
  const expected = triggerConfigOf(def)?.hookToken ?? '';
  const a = Buffer.from(expected); const b = Buffer.from(token);
  if (!expected || a.length !== b.length || !timingSafeEqual(a, b)) throw new DomainError('forbidden', 'Khóa webhook không đúng');
  if (w.status !== 'active') throw new DomainError('conflict', 'Workflow đang tạm dừng');
  const phone = typeof body.phone === 'string' ? body.phone : null;
  const email = typeof body.email === 'string' ? body.email.toLowerCase() : null;
  let contactId: string | null = null;
  if (phone || email) {
    let q = tx.selectFrom('contacts').select('id').where('deleted_at', 'is', null);
    q = q.where((eb) => eb.or([...(phone ? [eb('phone', '=', normalizeVnPhone(phone) ?? phone)] : []), ...(email ? [eb('email', '=', email)] : [])]));
    contactId = (await q.executeTakeFirst())?.id ?? null;
  }
  return startWorkflowRun(tx, tenantId, w.id, w.active_version, def, contactId ? { type: 'contact', id: contactId, contactId } : { type: 'none', id: null, contactId: null },
    { trigger: { webhook: body } });
}
