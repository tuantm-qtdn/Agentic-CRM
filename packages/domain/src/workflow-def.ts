import type { Permission } from '@crm/auth';
import { z } from 'zod';

// ---------- Định nghĩa workflow (M18) ----------
// Lưu dạng đồ thị kiểu n8n (Q4): các nút và dây nối. Kiểm tra bằng cùng một lược đồ ở giao diện và server.

export const TRIGGER_KINDS = [
  'contact.created', 'contact.tag_added', 'lead.created', 'deal.stage_changed', 'order.created', 'order.paid', 'invoice.issued',
  'message.received', 'schedule', 'manual', 'webhook',
] as const;
export type TriggerKind = (typeof TRIGGER_KINDS)[number];

export const TRIGGER_LABEL: Record<TriggerKind, string> = {
  'contact.created': 'Khách mới', 'contact.tag_added': 'Khách được gắn nhãn', 'lead.created': 'Lead mới',
  'deal.stage_changed': 'Cơ hội đổi giai đoạn', 'order.created': 'Đơn mới', 'order.paid': 'Đơn đã thanh toán', 'invoice.issued': 'Đã phát hành hoá đơn',
  'message.received': 'Tin nhắn mới của khách', schedule: 'Theo lịch', manual: 'Bấm chạy tay', webhook: 'Webhook từ hệ thống khác',
};

/** Bản ghi chính của lần chạy theo trigger. */
export const SUBJECT_OF: Record<TriggerKind, 'contact' | 'lead' | 'deal' | 'order' | 'conversation' | 'none'> = {
  'contact.created': 'contact', 'contact.tag_added': 'contact', 'lead.created': 'lead', 'deal.stage_changed': 'deal',
  'order.created': 'order', 'order.paid': 'order', 'invoice.issued': 'order', 'message.received': 'conversation', schedule: 'contact', manual: 'contact', webhook: 'none',
};

export const NODE_TYPES = [
  'trigger', 'condition', 'wait', 'approval',
  'update_contact', 'assign_owner', 'create_task', 'notify', 'send_message', 'create_lead', 'move_deal_stage',
  'send_sms', 'send_email', 'send_survey',
] as const;
export type NodeType = (typeof NODE_TYPES)[number];

export type Risk = 'none' | 'low' | 'medium' | 'high';
/**
 * Danh mục nút: nhãn, nhóm, mức rủi ro (L04: rủi ro cao bắt buộc có bước duyệt đứng trước), quyền vai trò Workflow cần (L01),
 * các ngả ra (dây nối mang nhãn ngả).
 */
export const NODE_CATALOG: Record<NodeType, { label: string; group: 'trigger' | 'logic' | 'action'; risk: Risk; permission?: Permission; outputs: string[]; needsContact?: boolean }> = {
  trigger: { label: 'Khi', group: 'trigger', risk: 'none', outputs: ['next'] },
  condition: { label: 'Nếu', group: 'logic', risk: 'none', outputs: ['yes', 'no'] },
  wait: { label: 'Chờ', group: 'logic', risk: 'none', outputs: ['next'] },
  approval: { label: 'Xin duyệt', group: 'logic', risk: 'none', outputs: ['approved', 'rejected', 'timeout'] },
  update_contact: { label: 'Cập nhật khách, gắn hoặc gỡ nhãn', group: 'action', risk: 'low', permission: 'contact:write', outputs: ['next'], needsContact: true },
  assign_owner: { label: 'Giao người phụ trách', group: 'action', risk: 'low', permission: 'contact:write', outputs: ['next'] },
  create_task: { label: 'Tạo công việc', group: 'action', risk: 'low', permission: 'task:write', outputs: ['next'] },
  notify: { label: 'Gửi thông báo nội bộ', group: 'action', risk: 'low', outputs: ['next'] },
  send_message: { label: 'Gửi tin cho khách', group: 'action', risk: 'medium', permission: 'conversation:reply', outputs: ['next'], needsContact: true },
  create_lead: { label: 'Tạo lead', group: 'action', risk: 'medium', permission: 'lead:write', outputs: ['next'], needsContact: true },
  move_deal_stage: { label: 'Đổi giai đoạn cơ hội', group: 'action', risk: 'medium', permission: 'deal:write', outputs: ['next'] },
  send_sms: { label: 'Gửi SMS theo mẫu', group: 'action', risk: 'medium', permission: 'conversation:reply', outputs: ['next'], needsContact: true },
  send_email: { label: 'Gửi email theo mẫu', group: 'action', risk: 'medium', permission: 'conversation:reply', outputs: ['next'], needsContact: true },
  send_survey: { label: 'Gửi khảo sát hài lòng (NPS)', group: 'action', risk: 'medium', permission: 'conversation:reply', outputs: ['next'], needsContact: true },
};

export const OUTPUT_LABEL: Record<string, string> = { next: 'Tiếp', yes: 'Đúng', no: 'Sai', approved: 'Duyệt', rejected: 'Từ chối', timeout: 'Quá hạn' };

const uuid = z.string().uuid();
const text = (max: number) => z.string().trim().max(max);

// ---- Cấu hình trigger ----
export const TriggerConfig = z.object({
  kind: z.enum(TRIGGER_KINDS),
  /** contact.tag_added: nhãn cần theo dõi */
  tag: text(60).optional(),
  /** lead.created: chỉ lead từ nguồn này */
  source: text(30).optional(),
  /** deal.stage_changed: chỉ khi sang giai đoạn này */
  stageId: uuid.optional(),
  /** message.received: chỉ kênh này */
  channel: text(20).optional(),
  /** schedule */
  schedule: z.object({
    frequency: z.enum(['daily', 'weekly', 'birthday']),
    time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Giờ dạng HH:mm'),
    weekday: z.number().int().min(0).max(6).optional(),
    /** Chạy cho khách trong phân khúc này (bỏ trống: mọi khách, tối đa 5.000 mỗi lần) */
    segmentId: uuid.optional(),
  }).optional(),
  /** webhook: khóa bí mật, tạo khi bật lần đầu */
  hookToken: z.string().max(100).optional(),
});

// ---- Điều kiện: AND/OR 2 cấp ----
export const CONDITION_OPS = ['eq', 'neq', 'contains', 'not_contains', 'gt', 'gte', 'lt', 'lte', 'is_empty', 'not_empty', 'in_segment', 'is_true', 'is_false'] as const;
export const Rule = z.object({ field: text(60).min(1), op: z.enum(CONDITION_OPS), value: z.union([z.string().max(200), z.number(), z.boolean()]).nullish() });
export const RuleGroup = z.object({ match: z.enum(['all', 'any']).default('all'), rules: z.array(Rule).min(1).max(20) });
export const ConditionConfig = z.object({ match: z.enum(['all', 'any']).default('all'), groups: z.array(RuleGroup).min(1).max(10) });

export const WaitConfig = z.object({
  /** duration: chờ đúng khoảng; business: chỉ tính giờ mở cửa (WF-05) */
  mode: z.enum(['duration', 'business']).default('duration'),
  amount: z.number().int().min(1).max(129_600),
  unit: z.enum(['minutes', 'hours', 'days']).default('hours'),
});

export const Approver = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('user'), userId: uuid }),
  z.object({ kind: z.literal('role'), role: text(40).min(1) }),
  /** Người phụ trách khách duyệt (ví dụ sale tự xác nhận) */
  z.object({ kind: z.literal('owner') }),
]);
export const ApprovalConfig = z.object({
  title: text(200).min(3),
  approver: Approver,
  timeoutHours: z.number().min(1).max(24 * 90).default(24),
});

export const UpdateContactConfig = z.object({
  addTags: z.array(text(60).min(1)).max(10).default([]),
  removeTags: z.array(text(60).min(1)).max(10).default([]),
  source: text(30).optional(),
}).refine((v) => v.addTags.length || v.removeTags.length || v.source, 'Chọn ít nhất một thay đổi');

export const AssignOwnerConfig = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('user'), userId: uuid }),
  /** Xoay vòng trong nhóm */
  z.object({ mode: z.literal('round_robin'), teamId: uuid }),
  /** Người đang ít việc mở nhất trong nhóm */
  z.object({ mode: z.literal('least_loaded'), teamId: uuid }),
]);

const Recipient = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('owner') }),
  z.object({ kind: z.literal('user'), userId: uuid }),
  z.object({ kind: z.literal('role'), role: text(40).min(1) }),
]);
export const CreateTaskConfig = z.object({
  title: text(200).min(3), dueInMinutes: z.number().int().min(0).max(60 * 24 * 90).default(60 * 24), assignee: Recipient.default({ kind: 'owner' }),
  /** Mã loại việc (call, meeting...), M7 */
  typeCode: z.string().max(40).optional(),
  priority: z.enum(['low', 'normal', 'high', 'urgent']).default('normal'),
});
export const NotifyConfig = z.object({ to: Recipient, title: text(200).min(3), body: text(1000).optional() });
export const SendMessageConfig = z.object({
  /** Kênh trò chuyện với khách; auto: kênh khách nhắn gần nhất */
  channel: z.enum(['auto', 'zalo', 'messenger', 'webchat', 'instagram', 'whatsapp', 'telegram']).default('auto'),
  /** L02: kiểm tra đồng ý theo mục đích. Giao dịch: tin về đơn của chính khách */
  purpose: z.enum(['transactional', 'care', 'marketing']),
  text: text(2000).min(1),
});
/** M10 hành trình: gửi SMS/email theo mẫu; tham số được điền {{contact.full_name}}... từ lần chạy. Đồng ý nhận tin theo mục đích của mẫu. */
export const SendSmsConfig = z.object({ templateId: uuid, params: z.record(z.string().max(40), text(500)).default({}) });
export const SendEmailConfig = z.object({ templateId: uuid, params: z.record(z.string().max(40), text(500)).default({}) });
export const SendSurveyConfig = z.object({ surveyId: uuid, channel: z.enum(['sms', 'email']).default('sms') });
export const CreateLeadConfig = z.object({ source: text(30).min(1).default('workflow') });
export const MoveDealStageConfig = z.object({ stageId: uuid });

export const NODE_CONFIG: Record<NodeType, z.ZodType> = {
  trigger: TriggerConfig, condition: ConditionConfig, wait: WaitConfig, approval: ApprovalConfig,
  update_contact: UpdateContactConfig, assign_owner: AssignOwnerConfig, create_task: CreateTaskConfig, notify: NotifyConfig,
  send_message: SendMessageConfig, create_lead: CreateLeadConfig, move_deal_stage: MoveDealStageConfig,
  send_sms: SendSmsConfig, send_email: SendEmailConfig, send_survey: SendSurveyConfig,
};

export const WorkflowNode = z.object({
  id: z.string().regex(/^[a-zA-Z0-9_-]{1,40}$/),
  type: z.enum(NODE_TYPES),
  name: text(80).optional(),
  position: z.object({ x: z.number(), y: z.number() }).default({ x: 0, y: 0 }),
  /** Kiểm tra chi tiết theo loại nút ở validateDefinition (bản nháp được phép thiếu) */
  config: z.record(z.string(), z.unknown()).default({}),
});
export const WorkflowEdge = z.object({
  id: z.string().max(80),
  source: z.string().max(40),
  target: z.string().max(40),
  /** Ngả ra của nút nguồn (yes/no, approved/rejected/timeout, next) */
  output: z.string().max(20).default('next'),
});
export const WorkflowSettings = z.object({
  /** L06: một bản ghi không kích hoạt lại workflow này trong khoảng (phút) */
  cooldownMinutes: z.number().int().min(1).max(60 * 24 * 30).default(5),
  /** Vai trò được bấm chạy tay trên bản ghi (khi trigger là bấm tay) */
  manualRoles: z.array(text(40)).max(10).default([]),
});
export const WorkflowDefinition = z.object({
  nodes: z.array(WorkflowNode).min(1).max(51),
  edges: z.array(WorkflowEdge).max(200).default([]),
  settings: WorkflowSettings.default({ cooldownMinutes: 5, manualRoles: [] }),
});
export type WorkflowDefinition = z.infer<typeof WorkflowDefinition>;
export type WorkflowNode = z.infer<typeof WorkflowNode>;

export type DefIssue = { nodeId?: string; message: string };

/** Nút gốc (trigger) và cấu hình đã kiểm tra. */
export function triggerOf(def: WorkflowDefinition) {
  const t = def.nodes.find((n) => n.type === 'trigger');
  return t ? TriggerConfig.safeParse(t.config) : null;
}

/** Nút kế tiếp theo ngả ra. */
export function nextNodes(def: WorkflowDefinition, nodeId: string, output = 'next') {
  return def.edges.filter((e) => e.source === nodeId && e.output === output).map((e) => e.target);
}

/**
 * Kiểm tra trước khi bật (WF-02): cấu hình từng nút, dây nối, vòng lặp, ngả ra, bước duyệt trước hành động rủi ro cao (L04).
 * Trả về danh sách lỗi gắn với nút để giao diện tô đúng chỗ.
 */
export function validateDefinition(def: WorkflowDefinition): DefIssue[] {
  const issues: DefIssue[] = [];
  const byId = new Map(def.nodes.map((n) => [n.id, n]));
  if (byId.size !== def.nodes.length) issues.push({ message: 'Mã nút bị trùng' });
  const triggers = def.nodes.filter((n) => n.type === 'trigger');
  if (triggers.length !== 1) issues.push({ message: 'Workflow cần đúng một bước "Khi" (trigger)' });
  if (def.nodes.length > 51) issues.push({ message: 'Tối đa 50 bước' });
  const trigger = triggers[0] ? TriggerConfig.safeParse(triggers[0].config) : null;
  const subject = trigger?.success ? SUBJECT_OF[trigger.data.kind] : null;

  for (const n of def.nodes) {
    const r = NODE_CONFIG[n.type].safeParse(n.config);
    if (!r.success) issues.push({ nodeId: n.id, message: r.error.issues.map((i) => i.message).join('; ') });
    if (n.type === 'trigger' && r.success) {
      const t = r.data as z.infer<typeof TriggerConfig>;
      if (t.kind === 'schedule' && !t.schedule) issues.push({ nodeId: n.id, message: 'Chọn lịch chạy' });
      if (t.kind === 'schedule' && t.schedule?.frequency === 'weekly' && t.schedule.weekday === undefined) issues.push({ nodeId: n.id, message: 'Chọn thứ trong tuần' });
      if (t.kind === 'contact.tag_added' && !t.tag) issues.push({ nodeId: n.id, message: 'Chọn nhãn cần theo dõi' });
    }
    if (NODE_CATALOG[n.type].needsContact && subject === 'none') issues.push({ nodeId: n.id, message: 'Trigger webhook không gắn với khách nên không dùng được bước này' });
    if (n.type === 'move_deal_stage' && subject && subject !== 'deal') issues.push({ nodeId: n.id, message: 'Chỉ dùng khi trigger là cơ hội đổi giai đoạn' });
    // Ngả ra: nút thường tối đa một dây mỗi ngả (chạy song song để giai đoạn 2)
    for (const out of NODE_CATALOG[n.type].outputs) {
      if (nextNodes(def, n.id, out).length > 1) issues.push({ nodeId: n.id, message: `Ngả "${OUTPUT_LABEL[out] ?? out}" chỉ nối tới một bước` });
    }
    if (n.type === 'trigger' && !nextNodes(def, n.id).length) issues.push({ nodeId: n.id, message: 'Nối bước "Khi" tới bước đầu tiên' });
  }
  for (const e of def.edges) {
    const s = byId.get(e.source); const t = byId.get(e.target);
    if (!s || !t) { issues.push({ message: 'Có dây nối tới bước không tồn tại' }); continue; }
    if (!NODE_CATALOG[s.type].outputs.includes(e.output)) issues.push({ nodeId: s.id, message: `Bước "${s.name ?? NODE_CATALOG[s.type].label}" không có ngả "${e.output}"` });
    if (t.type === 'trigger') issues.push({ nodeId: t.id, message: 'Không nối dây vào bước "Khi"' });
  }
  // Bước không nối tới từ trigger
  const reach = new Set<string>();
  const stack = triggers.map((t) => t.id);
  while (stack.length) { const id = stack.pop()!; if (reach.has(id)) continue; reach.add(id); for (const e of def.edges) if (e.source === id) stack.push(e.target); }
  for (const n of def.nodes) if (!reach.has(n.id)) issues.push({ nodeId: n.id, message: 'Bước chưa được nối từ bước trước' });
  // Vòng lặp (DFS tìm cạnh quay lui)
  const state = new Map<string, 1 | 2>();
  const dfs = (id: string): boolean => {
    state.set(id, 1);
    for (const e of def.edges.filter((x) => x.source === id)) {
      const st = state.get(e.target);
      if (st === 1) { issues.push({ nodeId: e.target, message: 'Dây nối tạo vòng lặp vô hạn' }); return true; }
      if (!st && dfs(e.target)) return true;
    }
    state.set(id, 2);
    return false;
  };
  for (const t of triggers) dfs(t.id);
  // L04: hành động rủi ro cao cần một bước duyệt (ngả Duyệt) trên mọi đường đi tới nó
  for (const n of def.nodes.filter((x) => NODE_CATALOG[x.type].risk === 'high')) {
    if (!allPathsApproved(def, n.id)) issues.push({ nodeId: n.id, message: 'Hành động rủi ro cao cần bước "Xin duyệt" đứng trước' });
  }
  return issues;
}

function allPathsApproved(def: WorkflowDefinition, target: string, seen = new Set<string>()): boolean {
  if (seen.has(target)) return true;
  seen.add(target);
  const incoming = def.edges.filter((e) => e.target === target);
  if (!incoming.length) return false;
  return incoming.every((e) => {
    const src = def.nodes.find((n) => n.id === e.source);
    if (src?.type === 'approval' && e.output === 'approved') return true;
    return allPathsApproved(def, e.source, seen);
  });
}

/** Định nghĩa trống: chỉ có bước "Khi". */
export function blankDefinition(kind: TriggerKind = 'contact.created'): WorkflowDefinition {
  return { nodes: [{ id: 'trigger', type: 'trigger', position: { x: 0, y: 0 }, config: { kind } }], edges: [], settings: { cooldownMinutes: 5, manualRoles: [] } };
}
