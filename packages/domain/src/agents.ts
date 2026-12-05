import { json } from './json';
import { AutonomyLevels, createEvent, Topics, type Actor } from '@crm/contracts';
import { newId, sql, type Tx } from '@crm/db';
import { enqueue } from '@crm/kafka';
import { z } from 'zod';
import { DomainError, invalid, notFound } from './errors';
import { resumeAfterApproval } from './workflow-engine';
import { audit } from './audit';

export const ToolRules = ['approve', 'block'] as const;
export type ToolRule = (typeof ToolRules)[number];

export const UpdateAgentConfigInput = z.object({
  autonomy: z.enum(AutonomyLevels).optional(),
  persona: z.string().max(2000).optional(),
  goal: z.string().trim().max(2000).optional(),
  /** Quy tắc riêng từng công cụ: luôn chờ duyệt hoặc không cho dùng. Không có khóa = theo mức tự chủ. */
  toolRules: z.record(z.string().max(60), z.enum(ToolRules)).optional(),
  monthlyTokenLimit: z.number().int().positive().max(1e12).nullable().optional(),
  settings: z.record(z.string(), z.unknown()).optional(),
});

/** Tên dễ đọc của công cụ agent để hiển thị trong Studio, hàng chờ duyệt và nhật ký. */
export const TOOL_LABELS: Record<string, string> = {
  search_products: 'Tìm sản phẩm, giá, tồn kho',
  update_contact: 'Cập nhật thông tin khách',
  get_my_orders: 'Xem đơn của khách',
  create_order: 'Tạo đơn nháp',
  create_payment_link: 'Gửi link thanh toán',
  handoff_to_human: 'Chuyển nhân viên',
  create_contact: 'Tạo khách hàng',
  score_lead: 'Chấm điểm lead',
  create_reminder_task: 'Tạo việc nhắc',
  summarize_conversation: 'Tóm tắt hội thoại',
};

export async function listAgentConfigs(tx: Tx) {
  return tx.selectFrom('agent_configs').selectAll().orderBy('agent_key').execute();
}

export async function getAgentConfig(tx: Tx, agentKey: string) {
  const c = await tx.selectFrom('agent_configs').selectAll().where('agent_key', '=', agentKey).executeTakeFirst();
  if (!c) throw notFound(`agent ${agentKey}`);
  return c;
}

export async function updateAgentConfig(tx: Tx, tenantId: string, agentKey: string, input: z.infer<typeof UpdateAgentConfigInput>, actor: Actor) {
  const before = await getAgentConfig(tx, agentKey);
  const after = await tx.updateTable('agent_configs').set({
    ...(input.autonomy ? { autonomy: input.autonomy } : {}),
    ...(input.persona !== undefined ? { persona: input.persona } : {}),
    ...(input.goal !== undefined ? { goal: input.goal } : {}),
    ...(input.toolRules ? { tool_rules: json(input.toolRules) } : {}),
    ...(input.monthlyTokenLimit !== undefined ? { monthly_token_limit: input.monthlyTokenLimit === null ? null : String(input.monthlyTokenLimit) } : {}),
    ...(input.settings ? { settings: json(input.settings) } : {}),
    updated_at: new Date(),
  }).where('id', '=', before.id).returningAll().executeTakeFirstOrThrow();
  await audit(tx, tenantId, actor, 'agent_config.update', 'agent_configs', before.id, before, after);
  return after;
}

export async function startRun(tx: Tx, tenantId: string, agentKey: string, trigger: string, input: unknown) {
  return tx.insertInto('agent_runs').values({ tenant_id: tenantId, id: newId(), agent_key: agentKey, trigger, input: json(input), output: null, provider: null, finished_at: null })
    .returning('id').executeTakeFirstOrThrow();
}

export async function finishRun(tx: Tx, tenantId: string, runId: string, r: { status: 'completed' | 'failed' | 'handed_off' | 'waiting_approval'; output: unknown; tokensIn: number; tokensOut: number; provider?: string; steps: { seq: number; kind: string; name?: string; input?: unknown; output?: unknown }[] }) {
  await tx.updateTable('agent_runs').set({ status: r.status, output: json(r.output), tokens_in: r.tokensIn, tokens_out: r.tokensOut, provider: r.provider ?? null, finished_at: new Date() }).where('id', '=', runId).execute();
  if (r.steps.length) {
    await tx.insertInto('agent_steps').values(r.steps.map((s) => ({ tenant_id: tenantId, id: newId(), run_id: runId, seq: s.seq, kind: s.kind, name: s.name ?? null, input: json(s.input), output: json(s.output) }))).execute();
  }
}

export async function listRuns(tx: Tx, limit = 50) {
  return tx.selectFrom('agent_runs').selectAll().orderBy('started_at', 'desc').limit(Math.min(limit, 200)).execute();
}

export async function getRun(tx: Tx, runId: string) {
  const run = await tx.selectFrom('agent_runs').selectAll().where('id', '=', runId).executeTakeFirst();
  if (!run) throw notFound('lượt chạy agent');
  const steps = await tx.selectFrom('agent_steps').selectAll().where('run_id', '=', runId).orderBy('seq').execute();
  return { ...run, steps };
}

export async function requestApproval(tx: Tx, tenantId: string, runId: string, p: { tool: string; args: Record<string, unknown>; risk: string; agentKey?: string }) {
  const ai = await getAiSettings(tx);
  const row = await tx.insertInto('approval_requests').values({
    tenant_id: tenantId, id: newId(), run_id: runId, tool: p.tool, args: json(p.args), risk: p.risk, decided_by: null, decided_at: null,
    agent_key: p.agentKey ?? null, summary: describeToolCall(p.tool, p.args, await productNamesOf(tx, p.args)), due_at: new Date(Date.now() + ai.approvalHours * 3600_000),
  }).returningAll().executeTakeFirstOrThrow();
  await enqueue(tx, Topics.AgentApprovalRequested, createEvent({ type: Topics.AgentApprovalRequested, tenantId, actor: { type: 'agent', id: runId }, data: { approvalId: row.id, runId, tool: p.tool, risk: p.risk } }));
  return row;
}

export const ApprovalFilter = z.object({
  status: z.enum(['pending', 'approved', 'rejected', 'expired', 'decided']).default('pending'),
  agentKey: z.string().max(60).optional(),
});

/** Hàng chờ duyệt (và lịch sử đã quyết). Yêu cầu agent quá hạn được đánh dấu hết hạn trước khi trả về. */
export async function listApprovals(tx: Tx, raw: unknown = {}) {
  const f = ApprovalFilter.parse(typeof raw === 'string' ? { status: raw } : raw ?? {});
  await expireApprovals(tx);
  let q = tx.selectFrom('approval_requests').selectAll();
  q = f.status === 'decided' ? q.where('status', 'in', ['approved', 'rejected', 'expired']) : q.where('status', '=', f.status);
  if (f.agentKey) q = q.where('agent_key', '=', f.agentKey);
  const rows = await q.orderBy(f.status === 'pending' ? 'created_at' : 'decided_at', 'desc').limit(f.status === 'pending' ? 100 : 200).execute();
  const users = rows.map((r) => r.decided_by).filter((x): x is string => !!x);
  const names = users.length ? new Map((await tx.selectFrom('users').select(['id', 'full_name']).where('id', 'in', [...new Set(users)]).execute()).map((u) => [u.id, u.full_name])) : new Map<string, string>();
  return rows.map((r) => ({ ...r, tool_label: TOOL_LABELS[r.tool] ?? r.tool, decided_by_name: r.decided_by ? names.get(r.decided_by) ?? null : null }));
}

/** Yêu cầu của agent quá hạn duyệt: chuyển "hết hạn", lượt chạy chuyển cho người (agent không tự làm). */
export async function expireApprovals(tx: Tx, now = new Date()) {
  const rows = await tx.updateTable('approval_requests').set({ status: 'expired', decided_at: now })
    .where('status', '=', 'pending').where('source', '=', 'agent').where('due_at', 'is not', null).where('due_at', '<', now)
    .returning(['id', 'run_id']).execute();
  if (rows.length) {
    await tx.updateTable('agent_runs').set({ status: 'handed_off', finished_at: now, output: json({ error: 'Hết hạn chờ duyệt' }) })
      .where('id', 'in', rows.map((r) => r.run_id)).where('status', '=', 'waiting_approval').execute();
  }
  return rows.length;
}

/** Tên sản phẩm cho các productId trong tham số (để người duyệt đọc được). */
async function productNamesOf(tx: Tx, args: Record<string, unknown>): Promise<Record<string, string>> {
  const ids = Array.isArray(args?.items) ? (args.items as Record<string, unknown>[]).map((i) => String(i.productId ?? '')).filter((x) => /^[0-9a-f-]{36}$/i.test(x)) : [];
  if (!ids.length) return {};
  const rows = await tx.selectFrom('products').select(['id', 'name']).where('id', 'in', ids).execute();
  return Object.fromEntries(rows.map((r) => [r.id, r.name]));
}

/** Câu mô tả dễ đọc cho người duyệt, ví dụ "Gửi link thanh toán: đơn DH0012". */
export function describeToolCall(tool: string, args: Record<string, unknown>, productNames: Record<string, string> = {}): string {
  const label = TOOL_LABELS[tool] ?? tool;
  const a = args ?? {};
  const s = (v: unknown) => (v === undefined || v === null || v === '' ? '' : String(v));
  const parts: string[] = [];
  if (Array.isArray(a.items)) parts.push(a.items.map((i: Record<string, unknown>) => `${s(i.quantity) || 1} x ${s(i.name) || s(i.productName) || productNames[s(i.productId)] || s(i.sku) || s(i.productId)}`).join(', '));
  const LABEL: Record<string, string> = { orderCode: 'đơn', recipientName: 'người nhận', fullName: 'khách', recipientPhone: 'SĐT', phone: 'SĐT', shipAddress: 'địa chỉ', address: 'địa chỉ', reason: 'lý do', note: 'ghi chú' };
  for (const [k, lb] of Object.entries(LABEL)) if (s(a[k])) parts.push(`${lb} ${s(a[k])}`);
  if (a.cod === true) parts.push('thu tiền khi nhận');
  return parts.length ? `${label}: ${parts.join('; ')}`.slice(0, 300) : label;
}

/** Người duyệt quyết định. Trả về yêu cầu để bên gọi thực thi tool nếu được duyệt. */
export async function decideApproval(tx: Tx, tenantId: string, approvalId: string, approve: boolean, actor: Actor, opts: { role?: string; note?: string; editedArgs?: Record<string, unknown> } = {}) {
  await expireApprovals(tx);
  const a = await tx.selectFrom('approval_requests').selectAll().where('id', '=', approvalId).executeTakeFirst();
  if (!a) throw notFound('yêu cầu duyệt');
  if (a.status === 'expired') throw invalid('Yêu cầu đã hết hạn duyệt, agent đã chuyển cho nhân viên');
  // Bước duyệt workflow chỉ người được chỉ định (theo tên hoặc vai trò) hoặc Chủ cửa hàng quyết
  if (a.source === 'workflow' && opts.role !== 'owner') {
    const allowed = (a.assignee_user_id && a.assignee_user_id === actor.id) || (a.assignee_role && a.assignee_role === opts.role);
    if (!allowed) throw new DomainError('forbidden', 'Bạn không phải người được chỉ định duyệt bước này');
  }
  if (a.status !== 'pending') throw invalid(`Yêu cầu đã ở trạng thái ${a.status}`);
  // Sửa tham số trước khi duyệt (US16): chỉ cho sửa các trường agent đã đề xuất, không thêm trường mới
  let edited: Record<string, unknown> | null = null;
  if (approve && opts.editedArgs && a.source !== 'workflow') {
    const orig = a.args as Record<string, unknown>;
    const extra = Object.keys(opts.editedArgs).filter((k) => !(k in orig));
    if (extra.length) throw invalid(`Không được thêm trường mới: ${extra.join(', ')}`);
    if (JSON.stringify(opts.editedArgs) !== JSON.stringify(orig)) edited = { ...orig, ...opts.editedArgs };
  }
  const updated = await tx.updateTable('approval_requests').set({
    status: approve ? 'approved' : 'rejected', decided_by: actor.id, decided_at: new Date(), note: opts.note ?? null,
    ...(edited && { edited_args: json(edited), summary: describeToolCall(a.tool, edited, await productNamesOf(tx, edited)) }),
  })
    .where('id', '=', approvalId).returningAll().executeTakeFirstOrThrow();
  await audit(tx, tenantId, actor, approve ? 'approval.approve' : 'approval.reject', 'approval_requests', approvalId, a, updated);
  // Bước duyệt của workflow (M18): đi tiếp theo ngả Duyệt hoặc Từ chối
  if (a.source === 'workflow') await resumeAfterApproval(tx, tenantId, a, approve, actor.id);
  return updated;
}

/** Lưu kết quả thực thi công cụ sau khi duyệt. */
export async function recordApprovalResult(tx: Tx, approvalId: string, result: unknown) {
  await tx.updateTable('approval_requests').set({ result: json(result) }).where('id', '=', approvalId).execute();
}

// ===== Thiết lập AI chung: đơn giá token, hạn mức, thời hạn duyệt =====

export const AiSettingsInput = z.object({
  /** Đơn giá (đồng) cho 1 triệu token vào / ra, để ước tính chi phí. */
  priceInPer1M: z.number().min(0).max(1e9).optional(),
  priceOutPer1M: z.number().min(0).max(1e9).optional(),
  /** Hạn mức token cả cửa hàng mỗi tháng; null = không giới hạn. */
  monthlyTokenLimit: z.number().int().positive().max(1e12).nullable().optional(),
  /** Số giờ chờ duyệt trước khi yêu cầu của agent hết hạn. */
  approvalHours: z.number().int().min(1).max(168).optional(),
});
export interface AiSettings { priceInPer1M: number; priceOutPer1M: number; monthlyTokenLimit: number | null; approvalHours: number }
/** Mặc định ước theo mức giá phổ biến của mô hình nhỏ (đồng / 1 triệu token); chủ cửa hàng sửa theo hóa đơn thật. */
export const DEFAULT_AI_SETTINGS: AiSettings = { priceInPer1M: 4000, priceOutPer1M: 16000, monthlyTokenLimit: null, approvalHours: 24 };

export async function getAiSettings(tx: Tx): Promise<AiSettings> {
  const t = await tx.selectFrom('tenants').select('ai_settings').executeTakeFirst();
  return { ...DEFAULT_AI_SETTINGS, ...((t?.ai_settings ?? {}) as Partial<AiSettings>) };
}

export async function updateAiSettings(tx: Tx, tenantId: string, raw: unknown, actor: Actor) {
  const b = AiSettingsInput.parse(raw);
  const before = await getAiSettings(tx);
  const after = { ...before, ...b };
  await tx.updateTable('tenants').set({ ai_settings: json(after) }).where('id', '=', tenantId).execute();
  await audit(tx, tenantId, actor, 'ai_settings.update', 'tenants', tenantId, before, after);
  return after;
}

/** Chi phí ước tính (đồng) của một lượng token theo đơn giá. */
export function tokenCost(s: Pick<AiSettings, 'priceInPer1M' | 'priceOutPer1M'>, tokensIn: number, tokensOut: number): number {
  return Math.round((tokensIn * s.priceInPer1M + tokensOut * s.priceOutPer1M) / 1e6);
}

/** Đầu tháng theo giờ Việt Nam (UTC+7). */
export function monthStartVn(now = new Date()): Date {
  const vn = new Date(now.getTime() + 7 * 3600_000);
  return new Date(Date.UTC(vn.getUTCFullYear(), vn.getUTCMonth(), 1) - 7 * 3600_000);
}

/**
 * Hạn mức token tháng này: của riêng agent và của cả cửa hàng.
 * `over` là thông điệp khi đã vượt (agent không chạy nữa, việc chuyển cho người), null nếu còn hạn mức.
 */
export async function agentBudget(tx: Tx, agentKey: string, now = new Date()) {
  const [cfg, ai] = await Promise.all([
    tx.selectFrom('agent_configs').select('monthly_token_limit').where('agent_key', '=', agentKey).executeTakeFirst(),
    getAiSettings(tx),
  ]);
  const from = monthStartVn(now);
  const rows = await tx.selectFrom('agent_runs').select(['agent_key', sql<string>`sum(tokens_in + tokens_out)`.as('t')])
    .where('started_at', '>=', from).groupBy('agent_key').execute();
  const tenantUsed = rows.reduce((n, r) => n + Number(r.t ?? 0), 0);
  const used = Number(rows.find((r) => r.agent_key === agentKey)?.t ?? 0);
  const limit = cfg?.monthly_token_limit ? Number(cfg.monthly_token_limit) : null;
  const tenantLimit = ai.monthlyTokenLimit;
  const over = limit !== null && used >= limit ? `Agent đã dùng hết hạn mức ${limit.toLocaleString('vi-VN')} token tháng này`
    : tenantLimit !== null && tenantUsed >= tenantLimit ? `Cửa hàng đã dùng hết hạn mức ${tenantLimit.toLocaleString('vi-VN')} token AI tháng này`
    : null;
  return { used, limit, tenantUsed, tenantLimit, over };
}

// ===== Nhật ký và thống kê =====

export const AgentRunFilter = z.object({
  agentKey: z.string().max(60).optional(),
  status: z.enum(['running', 'waiting_approval', 'completed', 'failed', 'handed_off']).optional(),
  from: z.string().datetime({ offset: true }).or(z.string().date()).optional(),
  to: z.string().datetime({ offset: true }).or(z.string().date()).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
});

/** Danh sách lượt chạy có lọc, kèm chi phí ước tính từng lượt. */
export async function searchRuns(tx: Tx, raw: unknown) {
  const f = AgentRunFilter.parse(raw ?? {});
  let q = tx.selectFrom('agent_runs').selectAll();
  if (f.agentKey) q = q.where('agent_key', '=', f.agentKey);
  if (f.status) q = q.where('status', '=', f.status);
  if (f.from) q = q.where('started_at', '>=', vnDate(f.from, false));
  if (f.to) q = q.where('started_at', '<', vnDate(f.to, true));
  const [rows, ai] = await Promise.all([q.orderBy('started_at', 'desc').limit(f.limit).execute(), getAiSettings(tx)]);
  return rows.map((r) => ({ ...r, cost: tokenCost(ai, r.tokens_in, r.tokens_out) }));
}

/** Ngày dạng YYYY-MM-DD hiểu theo giờ Việt Nam; `end` = đầu ngày hôm sau (mốc loại trừ). */
function vnDate(v: string, end: boolean): Date {
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return new Date(new Date(`${v}T00:00:00+07:00`).getTime() + (end ? 86400_000 : 0));
  return new Date(v);
}

export const StatsFilter = z.object({ days: z.coerce.number().int().min(1).max(90).default(30) });

/**
 * Thống kê Agent Studio (US05): số lượt, kết quả, token, chi phí theo agent và theo ngày;
 * số yêu cầu duyệt theo trạng thái; hạn mức tháng này.
 */
export async function agentStats(tx: Tx, raw: unknown = {}, now = new Date()) {
  const { days } = StatsFilter.parse(raw ?? {});
  const from = new Date(now.getTime() - days * 86400_000);
  const ai = await getAiSettings(tx);
  const byAgent = await tx.selectFrom('agent_runs').select([
    'agent_key',
    sql<string>`count(*)`.as('runs'),
    sql<string>`count(*) filter (where status = 'completed')`.as('completed'),
    sql<string>`count(*) filter (where status = 'failed')`.as('failed'),
    sql<string>`count(*) filter (where status = 'handed_off')`.as('handed_off'),
    sql<string>`count(*) filter (where status = 'waiting_approval')`.as('waiting'),
    sql<string>`coalesce(sum(tokens_in), 0)`.as('tokens_in'),
    sql<string>`coalesce(sum(tokens_out), 0)`.as('tokens_out'),
  ]).where('started_at', '>=', from).groupBy('agent_key').execute();
  const daily = await tx.selectFrom('agent_runs').select([
    sql<string>`to_char(started_at at time zone 'Asia/Ho_Chi_Minh', 'YYYY-MM-DD')`.as('day'),
    sql<string>`count(*)`.as('runs'),
    sql<string>`coalesce(sum(tokens_in), 0)`.as('tokens_in'),
    sql<string>`coalesce(sum(tokens_out), 0)`.as('tokens_out'),
  ]).where('started_at', '>=', from).groupBy(sql`1`).orderBy(sql`1`).execute();
  const approvals = await tx.selectFrom('approval_requests').select(['status', sql<string>`count(*)`.as('n')])
    .where('source', '=', 'agent').where('created_at', '>=', from).groupBy('status').execute();
  const monthFrom = monthStartVn(now);
  const month = await tx.selectFrom('agent_runs').select([sql<string>`coalesce(sum(tokens_in), 0)`.as('i'), sql<string>`coalesce(sum(tokens_out), 0)`.as('o')])
    .where('started_at', '>=', monthFrom).executeTakeFirst();
  const agents = byAgent.map((r) => {
    const ti = Number(r.tokens_in), to = Number(r.tokens_out);
    return { agentKey: r.agent_key, runs: Number(r.runs), completed: Number(r.completed), failed: Number(r.failed), handedOff: Number(r.handed_off), waiting: Number(r.waiting), tokensIn: ti, tokensOut: to, cost: tokenCost(ai, ti, to) };
  }).sort((a, b) => b.runs - a.runs);
  const sum = (k: 'runs' | 'tokensIn' | 'tokensOut' | 'cost' | 'completed' | 'failed' | 'handedOff') => agents.reduce((n, a) => n + a[k], 0);
  const mi = Number(month?.i ?? 0), mo = Number(month?.o ?? 0);
  return {
    days,
    totals: { runs: sum('runs'), completed: sum('completed'), failed: sum('failed'), handedOff: sum('handedOff'), tokensIn: sum('tokensIn'), tokensOut: sum('tokensOut'), cost: sum('cost') },
    agents,
    daily: daily.map((d) => ({ day: d.day, runs: Number(d.runs), tokens: Number(d.tokens_in) + Number(d.tokens_out), cost: tokenCost(ai, Number(d.tokens_in), Number(d.tokens_out)) })),
    approvals: Object.fromEntries(approvals.map((a) => [a.status, Number(a.n)])) as Record<string, number>,
    month: { tokens: mi + mo, cost: tokenCost(ai, mi, mo), limit: ai.monthlyTokenLimit },
    prices: { priceInPer1M: ai.priceInPer1M, priceOutPer1M: ai.priceOutPer1M },
  };
}

/** Dùng cho trợ lý gọi trực tiếp từ giao diện: hết hạn mức thì báo lỗi rõ ràng cho nhân viên. */
export async function assertAgentBudget(tx: Tx, agentKey: string) {
  const b = await agentBudget(tx, agentKey);
  if (b.over) throw invalid(`${b.over}. Chủ cửa hàng có thể nâng hạn mức ở Agent Studio.`);
}
