import { createEvent, Topics, type Actor } from '@crm/contracts';
import { newId, sql, type Tx } from '@crm/db';
import { enqueue } from '@crm/kafka';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { audit } from './audit';
import { DomainError, invalid, notFound } from './errors';
import { json } from './json';
import { paginate, type ListQuery, type Page } from './list';
import { SYSTEM_ROLES } from '@crm/auth';
import { getRole } from './access';
import { canContact } from './consent';
import { cancelRun, CONDITION_FIELDS, customWorkflowFields, evaluateCondition, loadFacts, render, startWorkflowRun, TEMPLATE_VARS, triggerConfigOf, type StartResult } from './workflow-engine';
import {
  blankDefinition, ConditionConfig, NODE_CATALOG, nextNodes, OUTPUT_LABEL, SUBJECT_OF, TRIGGER_KINDS, TRIGGER_LABEL, validateDefinition, WorkflowDefinition, type DefIssue, type TriggerKind,
} from './workflow-def';
import { WORKFLOW_TEMPLATES } from './workflow-templates';

// ---------- Quản lý workflow (M18): nháp, bật, tạm dừng, phiên bản, xuất nhập ----------

const wfColumns = ['id', 'name', 'description', 'status', 'trigger_kind', 'active_version', 'template_key', 'is_system', 'owner_id', 'created_by', 'created_at', 'updated_at'] as const;

export const WorkflowFilter = z.object({ status: z.enum(['draft', 'active', 'paused', 'archived']).optional(), system: z.enum(['true', 'false']).optional() });

/** Danh sách workflow kèm số lần chạy 7 ngày và tỷ lệ lỗi. */
export async function listWorkflows(tx: Tx, query: ListQuery, f: z.infer<typeof WorkflowFilter>): Promise<Page<Record<string, unknown>>> {
  let qb = tx.selectFrom('workflows as w').select([...wfColumns.map((c) => `w.${c}` as const),
    sql<string>`(select count(*) from workflow_runs r where r.workflow_id = w.id and r.tenant_id = w.tenant_id and r.started_at > now() - interval '7 days')`.as('runs_7d'),
    sql<string>`(select count(*) from workflow_runs r where r.workflow_id = w.id and r.tenant_id = w.tenant_id and r.started_at > now() - interval '7 days' and r.status = 'failed')`.as('failed_7d'),
    sql<string>`(select count(*) from workflow_runs r where r.workflow_id = w.id and r.tenant_id = w.tenant_id and r.status in ('running','waiting','waiting_approval'))`.as('open_runs'),
  ]);
  if (f.status) qb = qb.where('w.status', '=', f.status); else qb = qb.where('w.status', '!=', 'archived');
  if (f.system) qb = qb.where('w.is_system', '=', f.system === 'true');
  if (query.q) qb = qb.where('w.name', 'ilike', `%${query.q.replace(/[%_\\]/g, '\\$&')}%`);
  const page = await paginate(qb, query, { name: 'w.name', updated_at: 'w.updated_at', created_at: 'w.created_at' }, { defaultSort: 'updated_at:desc', tiebreak: 'w.id' });
  return { ...page, items: page.items.map((r: any) => ({ ...r, runs_7d: Number(r.runs_7d), failed_7d: Number(r.failed_7d), open_runs: Number(r.open_runs) })) };
}

export async function getWorkflow(tx: Tx, id: string) {
  const w = await tx.selectFrom('workflows').select([...wfColumns, 'draft']).where('id', '=', id).executeTakeFirst();
  if (!w) throw notFound('workflow');
  const draft = WorkflowDefinition.parse(w.draft);
  const versions = await tx.selectFrom('workflow_versions as v').leftJoin('users as u', 'u.id', 'v.published_by')
    .select(['v.version', 'v.published_at', 'u.full_name as published_by_name']).where('v.workflow_id', '=', id).orderBy('v.version', 'desc').limit(50).execute();
  return { ...w, draft, issues: validateDefinition(draft), versions };
}

export const CreateWorkflowInput = z.object({
  name: z.string().trim().min(2, 'Đặt tên workflow').max(120),
  description: z.string().trim().max(500).optional(),
  /** Tạo từ mẫu (WF-01) hoặc trống với trigger chọn sẵn */
  templateKey: z.string().max(60).optional(),
  triggerKind: z.enum(TRIGGER_KINDS).optional(),
  definition: WorkflowDefinition.optional(),
});
export async function createWorkflow(tx: Tx, tenantId: string, input: z.infer<typeof CreateWorkflowInput>, actor: Actor) {
  const tpl = input.templateKey ? WORKFLOW_TEMPLATES.find((t) => t.key === input.templateKey) : null;
  if (input.templateKey && !tpl) throw invalid('Mẫu không tồn tại');
  const def = WorkflowDefinition.parse(input.definition ?? tpl?.definition ?? blankDefinition(input.triggerKind));
  const kind = triggerConfigOf(def)?.kind ?? (def.nodes.find((n) => n.type === 'trigger')?.config as any)?.kind ?? 'manual';
  const row = await tx.insertInto('workflows').values({
    tenant_id: tenantId, id: newId(), name: input.name, description: input.description ?? tpl?.description ?? null, trigger_kind: kind, draft: json(def),
    active_version: null, template_key: tpl?.key ?? null, owner_id: actor.type === 'user' ? actor.id : null, created_by: actor.type === 'user' ? actor.id : null,
  }).returning([...wfColumns]).executeTakeFirstOrThrow();
  await audit(tx, tenantId, actor, 'workflow.create', 'workflows', row.id, null, row);
  return row;
}

export const SaveDraftInput = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  description: z.string().trim().max(500).nullish(),
  ownerId: z.string().uuid().nullish(),
  definition: WorkflowDefinition.optional(),
});
/** Lưu nháp: không ảnh hưởng lần chạy nào (L11). Trả về lỗi cấu hình để tô tại bước. */
export async function saveDraft(tx: Tx, tenantId: string, id: string, input: z.infer<typeof SaveDraftInput>, actor: Actor) {
  const before = await tx.selectFrom('workflows').selectAll().where('id', '=', id).executeTakeFirst();
  if (!before || before.status === 'archived') throw notFound('workflow');
  const set: Record<string, unknown> = { updated_at: new Date() };
  if (input.name !== undefined) set.name = input.name;
  if (input.description !== undefined) set.description = input.description ?? null;
  if (input.ownerId !== undefined) set.owner_id = input.ownerId ?? null;
  if (input.definition) {
    if (before.is_system) assertSystemStepsKept(WorkflowDefinition.parse(before.draft), input.definition);
    set.draft = json(input.definition);
    const kind = triggerConfigOf(input.definition)?.kind;
    if (kind) set.trigger_kind = kind;
  }
  const after = await tx.updateTable('workflows').set(set).where('id', '=', id).returning([...wfColumns, 'draft']).executeTakeFirstOrThrow();
  await audit(tx, tenantId, actor, 'workflow.update', 'workflows', id, { name: before.name }, { name: after.name });
  const def = WorkflowDefinition.parse(after.draft);
  return { ...after, draft: def, issues: validateDefinition(def) };
}

/** L12: workflow hệ thống giữ các bước bắt buộc (đánh dấu required trong config). */
function assertSystemStepsKept(before: WorkflowDefinition, after: WorkflowDefinition) {
  for (const n of before.nodes.filter((x) => (x.config as any)?.required)) {
    if (!after.nodes.some((m) => m.id === n.id && m.type === n.type)) throw invalid(`Không xóa được bước bắt buộc "${n.name ?? NODE_CATALOG[n.type].label}" của workflow hệ thống`);
  }
}

/** Bật: kiểm tra, tạo phiên bản mới không sửa được (L11). Lần chạy dở vẫn theo phiên bản cũ (WF-04). */
export async function publishWorkflow(tx: Tx, tenantId: string, id: string, actor: Actor) {
  const w = await tx.selectFrom('workflows').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
  if (!w || w.status === 'archived') throw notFound('workflow');
  const def = WorkflowDefinition.parse(w.draft);
  const issues = validateDefinition(def);
  if (issues.length) throw new WorkflowInvalid(issues);
  if (w.status !== 'active') await assertActiveLimit(tx, tenantId);
  // Webhook: tạo khóa bí mật khi bật lần đầu
  const trig = def.nodes.find((n) => n.type === 'trigger')!;
  if ((trig.config as any).kind === 'webhook' && !(trig.config as any).hookToken) (trig.config as any).hookToken = randomBytes(18).toString('base64url');
  const version = (w.active_version ?? (await tx.selectFrom('workflow_versions').select((eb) => eb.fn.max('version').as('v')).where('workflow_id', '=', id).executeTakeFirst())?.v ?? 0) as number;
  const last = await tx.selectFrom('workflow_versions').select((eb) => eb.fn.max('version').as('v')).where('workflow_id', '=', id).executeTakeFirst();
  const next = Math.max(Number(last?.v ?? 0), version) + 1;
  await tx.insertInto('workflow_versions').values({ tenant_id: tenantId, id: newId(), workflow_id: id, version: next, definition: json(def), published_by: actor.type === 'user' ? actor.id : null }).execute();
  const after = await tx.updateTable('workflows').set({ status: 'active', active_version: next, draft: json(def), trigger_kind: (trig.config as any).kind, updated_at: new Date() })
    .where('id', '=', id).returning([...wfColumns]).executeTakeFirstOrThrow();
  await audit(tx, tenantId, actor, 'workflow.publish', 'workflows', id, { status: w.status, active_version: w.active_version }, { status: 'active', active_version: next });
  await enqueue(tx, Topics.WorkflowPublished, createEvent({ type: Topics.WorkflowPublished, tenantId, actor, data: { workflowId: id, version: next } }));
  return after;
}

export class WorkflowInvalid extends DomainError {
  constructor(readonly issues: DefIssue[]) { super('invalid', `Workflow còn ${issues.length} lỗi cấu hình: ${issues.slice(0, 3).map((i) => i.message).join('; ')}`); }
}

/** Giới hạn số workflow đang bật theo gói (để trống = không giới hạn). */
async function assertActiveLimit(tx: Tx, tenantId: string) {
  const t = await tx.selectFrom('tenants').select('workflow_max_active').where('id', '=', tenantId).executeTakeFirst();
  if (t?.workflow_max_active == null) return;
  const n = await tx.selectFrom('workflows').select((eb) => eb.fn.countAll<string>().as('n')).where('status', '=', 'active').where('is_system', '=', false).executeTakeFirst();
  if (Number(n?.n ?? 0) >= t.workflow_max_active) throw new DomainError('conflict', `Gói hiện tại cho bật tối đa ${t.workflow_max_active} workflow. Tạm dừng workflow khác hoặc nâng gói`);
}

/** Tạm dừng (WF-09): lần chạy dở dừng ở bước kế tiếp, bật lại thì chạy tiếp. Bật lại: kiểm tra giới hạn gói. */
export async function setWorkflowStatus(tx: Tx, tenantId: string, id: string, status: 'paused' | 'active' | 'archived', actor: Actor) {
  const w = await tx.selectFrom('workflows').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
  if (!w || w.status === 'archived') throw notFound('workflow');
  if (status === 'active') {
    if (!w.active_version) throw invalid('Workflow chưa bật lần nào: bấm "Bật" để kiểm tra và tạo phiên bản');
    if (w.status !== 'active') await assertActiveLimit(tx, tenantId);
  }
  if (status === 'archived' && w.is_system) throw invalid('Workflow hệ thống không lưu trữ được, chỉ tạm dừng');
  const after = await tx.updateTable('workflows').set({ status, updated_at: new Date() }).where('id', '=', id).returning([...wfColumns]).executeTakeFirstOrThrow();
  if (status === 'archived') {
    const open = await tx.selectFrom('workflow_runs').select('id').where('workflow_id', '=', id).where('status', 'in', ['running', 'waiting', 'waiting_approval', 'failed']).execute();
    for (const r of open) await cancelRun(tx, tenantId, r.id, 'Workflow đã lưu trữ');
  }
  await audit(tx, tenantId, actor, `workflow.${status === 'active' ? 'resume' : status === 'paused' ? 'pause' : 'archive'}`, 'workflows', id, { status: w.status }, { status });
  return after;
}

/** Quay về phiên bản trước: chép định nghĩa của phiên bản đó vào bản nháp (bật lại để dùng). */
export async function restoreVersion(tx: Tx, tenantId: string, id: string, version: number, actor: Actor) {
  const v = await tx.selectFrom('workflow_versions').select('definition').where('workflow_id', '=', id).where('version', '=', version).executeTakeFirst();
  if (!v) throw notFound('phiên bản');
  return saveDraft(tx, tenantId, id, { definition: WorkflowDefinition.parse(v.definition) }, actor);
}

// ---------- Xuất, nhập (WF-10) ----------

/** Tham chiếu tới người, nhóm, phân khúc, giai đoạn phải chọn lại khi nhập vào cửa hàng khác. */
const REF_KEYS = ['userId', 'teamId', 'segmentId', 'stageId'];
export async function exportWorkflow(tx: Tx, id: string) {
  const w = await getWorkflow(tx, id);
  const def = structuredClone(w.draft);
  const trig = def.nodes.find((n) => n.type === 'trigger');
  if (trig) delete (trig.config as any).hookToken;
  return { format: 'agentic-crm.workflow', version: 1, name: w.name, description: w.description, definition: def };
}
export const ImportWorkflowInput = z.object({ format: z.literal('agentic-crm.workflow'), version: z.literal(1), name: z.string().min(2).max(120), description: z.string().max(500).nullish(), definition: WorkflowDefinition });
export async function importWorkflow(tx: Tx, tenantId: string, input: z.infer<typeof ImportWorkflowInput>, actor: Actor) {
  const def = structuredClone(input.definition);
  const cleared: string[] = [];
  const strip = (o: any, path: string) => {
    if (!o || typeof o !== 'object') return;
    for (const k of Object.keys(o)) {
      if (REF_KEYS.includes(k)) { delete o[k]; cleared.push(path); } else strip(o[k], path);
    }
  };
  for (const n of def.nodes) strip(n.config, n.name ?? NODE_CATALOG[n.type].label);
  const w = await createWorkflow(tx, tenantId, { name: input.name, description: input.description ?? undefined, definition: def }, actor);
  return { ...w, needsReview: [...new Set(cleared)] };
}

// ---------- Lần chạy ----------

export const RunFilter = z.object({
  workflowId: z.string().uuid().optional(),
  status: z.enum(['running', 'waiting', 'waiting_approval', 'failed', 'completed', 'cancelled']).optional(),
  contactId: z.string().uuid().optional(),
  from: z.string().date().optional(),
  to: z.string().date().optional(),
});
export async function listWorkflowRuns(tx: Tx, query: ListQuery, f: z.infer<typeof RunFilter>): Promise<Page<Record<string, unknown>>> {
  let qb = tx.selectFrom('workflow_runs as r').innerJoin('workflows as w', 'w.id', 'r.workflow_id').leftJoin('contacts as c', 'c.id', 'r.contact_id')
    .select(['r.id', 'r.workflow_id', 'w.name as workflow_name', 'r.version', 'r.subject_type', 'r.subject_id', 'r.contact_id', 'c.full_name as contact_name', 'r.status', 'r.error', 'r.started_at', 'r.finished_at', 'r.updated_at']);
  if (f.workflowId) qb = qb.where('r.workflow_id', '=', f.workflowId);
  if (f.status) qb = qb.where('r.status', '=', f.status);
  if (f.contactId) qb = qb.where('r.contact_id', '=', f.contactId);
  if (f.from) qb = qb.where('r.started_at', '>=', new Date(f.from));
  if (f.to) qb = qb.where('r.started_at', '<', new Date(new Date(f.to).getTime() + 86_400_000));
  if (query.q) qb = qb.where('c.full_name', 'ilike', `%${query.q.replace(/[%_\\]/g, '\\$&')}%`);
  return paginate(qb, query, { started_at: 'r.started_at' }, { defaultSort: 'started_at:desc', tiebreak: 'r.id' });
}

/** Chi tiết lần chạy: từng bước (để tô trên sơ đồ) và định nghĩa phiên bản đã chạy. */
export async function getRunDetail(tx: Tx, id: string) {
  const r = await tx.selectFrom('workflow_runs as r').innerJoin('workflows as w', 'w.id', 'r.workflow_id').leftJoin('contacts as c', 'c.id', 'r.contact_id')
    .selectAll('r').select(['w.name as workflow_name', 'c.full_name as contact_name']).where('r.id', '=', id).executeTakeFirst();
  if (!r) throw notFound('lần chạy');
  const steps = await tx.selectFrom('workflow_step_runs').select(['id', 'node_id', 'node_type', 'status', 'attempt', 'output', 'error', 'started_at', 'finished_at'])
    .where('run_id', '=', id).orderBy('started_at').orderBy('id').execute();
  const timers = await tx.selectFrom('workflow_timers').select(['node_id', 'kind', 'due_at', 'attempt']).where('run_id', '=', id).orderBy('due_at').execute();
  const v = await tx.selectFrom('workflow_versions').select('definition').where('workflow_id', '=', r.workflow_id).where('version', '=', r.version).executeTakeFirst();
  return { ...r, steps, timers, definition: v ? WorkflowDefinition.parse(v.definition) : null };
}

/** WF-08: chạy lại từ bước lỗi; bước đã xong không chạy lại (L05). */
export async function retryRun(tx: Tx, tenantId: string, id: string, actor: Actor) {
  const r = await tx.selectFrom('workflow_runs').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
  if (!r) throw notFound('lần chạy');
  if (r.status !== 'failed') throw invalid('Chỉ chạy lại được lần chạy đang lỗi');
  const failed = await tx.selectFrom('workflow_step_runs').select('node_id').where('run_id', '=', id).where('status', '=', 'failed').orderBy('started_at', 'desc').executeTakeFirst();
  if (!failed) throw invalid('Không tìm thấy bước lỗi');
  await tx.insertInto('workflow_timers').values({ tenant_id: tenantId, id: newId(), run_id: id, node_id: failed.node_id, kind: 'step', due_at: new Date() }).execute();
  await tx.updateTable('workflow_runs').set({ status: 'running', error: null, updated_at: new Date() }).where('id', '=', id).execute();
  await audit(tx, tenantId, actor, 'workflow.run_retry', 'workflow_runs', id, { status: 'failed' }, { status: 'running', nodeId: failed.node_id });
  return { ok: true as const };
}
export async function cancelRunByUser(tx: Tx, tenantId: string, id: string, actor: Actor) {
  const r = await cancelRun(tx, tenantId, id, `Dừng tay bởi ${actor.type === 'user' ? 'nhân viên' : actor.type}`);
  if (!r) throw invalid('Lần chạy đã kết thúc');
  await audit(tx, tenantId, actor, 'workflow.run_cancel', 'workflow_runs', id, null, { status: 'cancelled' });
  return { ok: true as const };
}

// ---------- Chạy tay ----------

export const ManualRunInput = z.object({ contactId: z.string().uuid() });
/** Bấm chạy tay workflow (trigger "Bấm chạy tay") trên một khách. */
export async function runManually(tx: Tx, tenantId: string, id: string, input: z.infer<typeof ManualRunInput>, actor: Actor, role: string): Promise<StartResult> {
  const w = await tx.selectFrom('workflows').selectAll().where('id', '=', id).executeTakeFirst();
  if (!w || w.status !== 'active' || !w.active_version) throw invalid('Workflow chưa bật');
  if (w.trigger_kind !== 'manual') throw invalid('Workflow này không chạy tay được');
  const def = await tx.selectFrom('workflow_versions').select('definition').where('workflow_id', '=', id).where('version', '=', w.active_version).executeTakeFirstOrThrow();
  const d = WorkflowDefinition.parse(def.definition);
  if (!['owner', 'manager'].includes(role) && !d.settings.manualRoles.includes(role)) throw new DomainError('forbidden', 'Vai trò của bạn không được chạy tay workflow này');
  const c = await tx.selectFrom('contacts').select('id').where('id', '=', input.contactId).where('deleted_at', 'is', null).executeTakeFirst();
  if (!c) throw notFound('khách hàng');
  return startWorkflowRun(tx, tenantId, id, w.active_version, d, { type: 'contact', id: c.id, contactId: c.id }, { startedBy: actor.id, trigger: { manual: true, by: actor.id } });
}

/** Workflow chạy tay được trên khách, theo vai trò người dùng (hiện ở hồ sơ khách). */
export async function manualWorkflows(tx: Tx, role: string) {
  const rows = await tx.selectFrom('workflows as w').innerJoin('workflow_versions as v', (j) => j.onRef('v.workflow_id', '=', 'w.id').onRef('v.version', '=', 'w.active_version'))
    .select(['w.id', 'w.name', 'v.definition']).where('w.status', '=', 'active').where('w.trigger_kind', '=', 'manual').orderBy('w.name').execute();
  return rows.filter((r) => ['owner', 'manager'].includes(role) || WorkflowDefinition.parse(r.definition).settings.manualRoles.includes(role)).map((r) => ({ id: r.id, name: r.name }));
}

// ---------- Thử workflow (WF-03): chạy khô, không ghi, không gửi ----------

export const TestRunInput = z.object({ contactId: z.string().uuid().optional(), definition: WorkflowDefinition.optional() });
export type TestStep = { nodeId: string; type: string; label: string; status: 'ok' | 'blocked' | 'info'; detail: string; output?: string };
export async function testWorkflow(tx: Tx, id: string, input: z.infer<typeof TestRunInput>) {
  const w = await tx.selectFrom('workflows').selectAll().where('id', '=', id).executeTakeFirst();
  if (!w) throw notFound('workflow');
  const def = input.definition ?? WorkflowDefinition.parse(w.draft);
  const issues = validateDefinition(def);
  const kind = (def.nodes.find((n) => n.type === 'trigger')?.config as any)?.kind as TriggerKind | undefined;
  // Bản ghi thử: khách được chọn, hoặc bản ghi gần nhất phù hợp trigger
  const contactId = input.contactId ?? (await tx.selectFrom('contacts').select('id').where('deleted_at', 'is', null).orderBy('created_at', 'desc').executeTakeFirst())?.id ?? null;
  const subject = await sampleSubject(tx, kind, contactId);
  const facts = await loadFacts(tx, { id: 'test', workflow_id: id, contact_id: subject.contactId, subject_type: subject.type, subject_id: subject.id, context: { trigger: { test: true } } });
  const steps: TestStep[] = [];
  const perms: string[] = (await getRole(tx, 'workflow'))?.permissions ?? [];
  let cur: string | undefined = def.nodes.find((n) => n.type === 'trigger')?.id;
  const seen = new Set<string>();
  while (cur && !seen.has(cur) && steps.length < 60) {
    seen.add(cur);
    const node = def.nodes.find((n) => n.id === cur)!;
    const label = node.name ?? NODE_CATALOG[node.type].label;
    let output = 'next';
    const cfg: any = node.config;
    const step: TestStep = { nodeId: node.id, type: node.type, label, status: 'ok', detail: '' };
    const need = NODE_CATALOG[node.type].permission;
    if (need && !perms.includes(need)) { step.status = 'blocked'; step.detail = `Vai trò Workflow thiếu quyền ${need}`; }
    else switch (node.type) {
      case 'trigger': step.detail = `${TRIGGER_LABEL[cfg.kind as TriggerKind] ?? cfg.kind}${facts.contact ? `: khách ${facts.contact.full_name}` : ''}`; break;
      case 'condition': {
        try {
          const ok = await evaluateCondition(tx, ConditionConfig.parse(cfg), facts);
          output = ok ? 'yes' : 'no'; step.detail = ok ? 'Điều kiện đúng' : 'Điều kiện sai'; step.status = 'info';
        } catch (e) { step.status = 'blocked'; step.detail = (e as Error).message; }
        break;
      }
      case 'wait': step.detail = `Chờ ${cfg.amount} ${({ minutes: 'phút', hours: 'giờ', days: 'ngày' } as any)[cfg.unit] ?? ''}${cfg.mode === 'business' ? ' làm việc' : ''}`; break;
      case 'approval': step.detail = `Xin duyệt: ${render(cfg.title ?? '', facts)}. Thử theo ngả Duyệt`; output = 'approved'; step.status = 'info'; break;
      case 'send_message': {
        if (!facts.contact) { step.status = 'blocked'; step.detail = 'Không có khách để gửi'; break; }
        const conv = await tx.selectFrom('conversations').select(['channel']).where('contact_id', '=', facts.contact.id).$if(cfg.channel && cfg.channel !== 'auto', (q) => q.where('channel', '=', cfg.channel)).orderBy('last_message_at', sql`desc nulls last`).executeTakeFirst();
        if (!conv) { step.status = 'blocked'; step.detail = 'Khách chưa từng nhắn qua kênh này'; break; }
        if (!(await canContact(tx, facts.contact.id, conv.channel, cfg.purpose))) { step.status = 'blocked'; step.detail = `Khách chưa đồng ý nhận tin qua ${conv.channel}`; break; }
        step.detail = `Gửi qua ${conv.channel}`; step.output = render(cfg.text ?? '', facts); break;
      }
      case 'send_sms': case 'send_email': case 'send_survey': {
        if (!facts.contact) { step.status = 'blocked'; step.detail = 'Không có khách để gửi'; break; }
        const ch = node.type === 'send_sms' ? 'sms' : node.type === 'send_email' ? 'email' : (cfg.channel ?? 'sms');
        const tpl = node.type === 'send_survey' ? null : await tx.selectFrom(ch === 'sms' ? 'sms_templates' : 'email_templates').select(['name', 'purpose']).where('id', '=', cfg.templateId ?? '00000000-0000-0000-0000-000000000000').executeTakeFirst();
        if (node.type !== 'send_survey' && !tpl) { step.status = 'blocked'; step.detail = 'Chọn mẫu tin'; break; }
        const purpose = (tpl?.purpose ?? 'care') as 'transactional' | 'care' | 'marketing';
        const addr = ch === 'sms' ? facts.contact.phone : facts.contact.email;
        if (!addr) { step.status = 'blocked'; step.detail = `Khách chưa có ${ch === 'sms' ? 'SĐT' : 'email'}`; break; }
        if (!(await canContact(tx, facts.contact.id, ch, purpose))) { step.status = 'blocked'; step.detail = `Khách chưa đồng ý nhận ${ch === 'sms' ? 'SMS' : 'email'} ${purpose === 'marketing' ? 'quảng cáo' : purpose === 'care' ? 'chăm sóc' : ''}`.trim(); break; }
        step.detail = node.type === 'send_survey' ? `Gửi lời mời khảo sát qua ${ch === 'sms' ? 'SMS' : 'email'}` : `Gửi ${ch === 'sms' ? 'SMS' : 'email'} mẫu "${tpl!.name}"`;
        break;
      }
      case 'update_contact': step.detail = [cfg.addTags?.length && `Gắn nhãn ${cfg.addTags.join(', ')}`, cfg.removeTags?.length && `Gỡ nhãn ${cfg.removeTags.join(', ')}`].filter(Boolean).join('; ') || 'Cập nhật khách'; break;
      case 'create_task': step.detail = `Tạo việc "${render(cfg.title ?? '', facts)}"`; break;
      case 'notify': step.detail = `Thông báo "${render(cfg.title ?? '', facts)}"`; break;
      default: step.detail = label;
    }
    steps.push(step);
    if (step.status === 'blocked') break;
    cur = nextNodes(def, node.id, output)[0];
    if (cur && output !== 'next') steps[steps.length - 1]!.detail += ` → ngả ${OUTPUT_LABEL[output]}`;
  }
  return { issues, subject: { type: subject.type, id: subject.id, contactName: facts.contact?.full_name ?? null }, steps };
}

async function sampleSubject(tx: Tx, kind: TriggerKind | undefined, contactId: string | null) {
  const type = kind ? SUBJECT_OF[kind] : 'contact';
  const pick = async (t: 'leads' | 'deals' | 'orders' | 'conversations') => {
    let q = tx.selectFrom(t).select(['id', 'contact_id']).orderBy('created_at', 'desc');
    if (contactId) q = q.where('contact_id', '=', contactId);
    return q.executeTakeFirst();
  };
  if (type === 'lead' || type === 'deal' || type === 'order' || type === 'conversation') {
    const r = await pick(({ lead: 'leads', deal: 'deals', order: 'orders', conversation: 'conversations' } as const)[type]);
    return { type, id: r?.id ?? null, contactId: r?.contact_id ?? contactId };
  }
  return { type, id: contactId, contactId };
}

// ---------- Thống kê và thông báo ----------

export async function workflowStats(tx: Tx) {
  const r = await tx.selectFrom('workflow_runs').select([
    sql<string>`count(*) filter (where started_at > now() - interval '7 days')`.as('runs_7d'),
    sql<string>`count(*) filter (where status = 'failed')`.as('failed'),
    sql<string>`count(*) filter (where status = 'waiting_approval')`.as('waiting_approval'),
    sql<string>`count(*) filter (where status in ('running','waiting'))`.as('running'),
  ]).executeTakeFirst();
  const active = await tx.selectFrom('workflows').select((eb) => eb.fn.countAll<string>().as('n')).where('status', '=', 'active').executeTakeFirst();
  const limits = await tx.selectFrom('tenants').select(['workflow_max_active', 'workflow_max_runs_month']).executeTakeFirst();
  const month = await tx.selectFrom('workflow_runs').select((eb) => eb.fn.countAll<string>().as('n'))
    .where('started_at', '>=', sql<Date>`date_trunc('month', now() at time zone 'Asia/Ho_Chi_Minh') at time zone 'Asia/Ho_Chi_Minh'`).executeTakeFirst();
  return {
    active: Number(active?.n ?? 0), runs7d: Number(r?.runs_7d ?? 0), failed: Number(r?.failed ?? 0), waitingApproval: Number(r?.waiting_approval ?? 0), running: Number(r?.running ?? 0),
    runsThisMonth: Number(month?.n ?? 0), maxActive: limits?.workflow_max_active ?? null, maxRunsMonth: limits?.workflow_max_runs_month ?? null,
  };
}

export async function listNotifications(tx: Tx, userId: string, limit = 30) {
  const items = await tx.selectFrom('notifications').select(['id', 'title', 'body', 'link', 'read_at', 'created_at']).where('user_id', '=', userId).orderBy('created_at', 'desc').limit(limit).execute();
  const unread = await tx.selectFrom('notifications').select((eb) => eb.fn.countAll<string>().as('n')).where('user_id', '=', userId).where('read_at', 'is', null).executeTakeFirst();
  return { items, unread: Number(unread?.n ?? 0) };
}
export async function markNotificationsRead(tx: Tx, userId: string, ids?: string[]) {
  let q = tx.updateTable('notifications').set({ read_at: new Date() }).where('user_id', '=', userId).where('read_at', 'is', null);
  if (ids?.length) q = q.where('id', 'in', ids);
  await q.execute();
  return { ok: true as const };
}

/** Danh mục cho trình dựng: trigger, loại bước, trường điều kiện, biến chèn, mẫu. */
export async function workflowCatalog(tx?: Tx) {
  // Trường tùy chỉnh của cửa hàng: thêm vào biến chèn và trường điều kiện (A4)
  const custom = tx ? await customWorkflowFields(tx) : { variables: [], conditionFields: [] };
  return {
    triggers: TRIGGER_KINDS.map((k) => ({ kind: k, label: TRIGGER_LABEL[k], subject: SUBJECT_OF[k] })),
    nodes: Object.entries(NODE_CATALOG).filter(([k]) => k !== 'trigger').map(([type, n]) => ({ type, label: n.label, group: n.group, risk: n.risk, outputs: n.outputs.map((o) => ({ key: o, label: OUTPUT_LABEL[o] ?? o })) })),
    conditionFields: [...CONDITION_FIELDS, ...custom.conditionFields], variables: [...TEMPLATE_VARS, ...custom.variables],
    templates: WORKFLOW_TEMPLATES.map((t) => ({ key: t.key, name: t.name, description: t.description, group: t.group, definition: t.definition })),
  };
}

/** Dữ liệu chọn trong trình dựng (người, nhóm, vai trò, giai đoạn, phân khúc): quản lý dựng workflow không cần quyền quản trị người dùng. */
export async function workflowPickers(tx: Tx, userId: string) {
  const [users, teams, roles, stages, segments, smsTemplates, emailTemplates, surveys] = await Promise.all([
    tx.selectFrom('users').select(['id', 'full_name', 'role', 'team_id']).where('status', 'not in', ['locked', 'left', 'expired']).orderBy('full_name').execute(),
    tx.selectFrom('teams').select(['id', 'name']).orderBy('name').execute(),
    tx.selectFrom('roles').select(['key', 'name']).execute(),
    tx.selectFrom('pipeline_stages as s').innerJoin('pipelines as p', 'p.id', 's.pipeline_id').select(['s.id', 's.name', 'p.name as pipeline_name', 's.position']).orderBy('p.name').orderBy('s.position').execute(),
    tx.selectFrom('segments').select(['id', 'name']).where((eb) => eb.or([eb('shared', '=', true), eb('created_by', '=', userId)])).orderBy('name').execute(),
    tx.selectFrom('sms_templates').select(['id', 'name', 'purpose', 'body']).where('active', '=', true).orderBy('name').execute(),
    tx.selectFrom('email_templates').select(['id', 'name', 'purpose', 'subject', 'body']).where('active', '=', true).orderBy('name').execute(),
    tx.selectFrom('surveys').select(['id', 'name']).where('active', '=', true).orderBy('name').execute(),
  ]);
  // Tham số {ten} của mẫu (trừ shop, name tự điền); tự tách để không import sms.ts (tránh vòng import)
  const params = (...parts: string[]) => [...new Set([...parts.join(' ').matchAll(/\{([a-z_][a-z0-9_]*)\}/gi)].map((m) => m[1]!))].filter((k) => k !== 'shop' && k !== 'name');
  const roleKeys = [...new Set([...Object.keys(SYSTEM_ROLES).filter((k) => k !== 'agent' && k !== 'workflow'), ...roles.map((r) => r.key)])];
  return {
    users, teams, stages, segments,
    smsTemplates: smsTemplates.map((t) => ({ id: t.id, name: t.name, purpose: t.purpose, params: params(t.body) })),
    emailTemplates: emailTemplates.map((t) => ({ id: t.id, name: t.name, purpose: t.purpose, params: params(t.subject, t.body) })),
    surveys,
    roles: roleKeys.map((k) => ({ key: k, name: roles.find((r) => r.key === k)?.name ?? SYSTEM_ROLES[k as keyof typeof SYSTEM_ROLES]?.name ?? k })),
  };
}
