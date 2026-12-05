/** Kiểu và nhãn dùng chung cho trình dựng workflow (khớp lược đồ WorkflowDefinition ở @crm/domain). */

export type WfNode = { id: string; type: string; name?: string; position: { x: number; y: number }; config: Record<string, any> }
export type WfEdge = { id: string; source: string; target: string; output: string }
export type WfDefinition = { nodes: WfNode[]; edges: WfEdge[]; settings: { cooldownMinutes: number; manualRoles: string[] } }
export type Issue = { nodeId?: string; message: string }

export type Catalog = {
  triggers: { kind: string; label: string; subject: string }[]
  nodes: { type: string; label: string; group: 'logic' | 'action'; risk: string; outputs: { key: string; label: string }[] }[]
  conditionFields: { key: string; label: string; type: 'text' | 'number' | 'tags' | 'bool' | 'segment' | 'user' }[]
  variables: { key: string; label: string }[]
  templates: { key: string; name: string; description: string; group: string; definition: WfDefinition }[]
}

export const WF_STATUS: Record<string, [string, string]> = {
  draft: ['Nháp', 'default'], active: ['Đang bật', 'success'], paused: ['Tạm dừng', 'warning'], archived: ['Đã lưu trữ', 'default'],
}
export const RUN_STATUS: Record<string, [string, string]> = {
  running: ['Đang chạy', 'processing'], waiting: ['Đang chờ', 'blue'], waiting_approval: ['Chờ duyệt', 'gold'],
  failed: ['Lỗi', 'error'], completed: ['Hoàn tất', 'success'], cancelled: ['Đã hủy', 'default'],
}
export const OUTPUTS: Record<string, string[]> = {
  trigger: ['next'], condition: ['yes', 'no'], wait: ['next'], approval: ['approved', 'rejected', 'timeout'],
}
export const OUTPUT_LABEL: Record<string, string> = { next: '', yes: 'Đúng', no: 'Sai', approved: 'Duyệt', rejected: 'Từ chối', timeout: 'Quá hạn' }
export const OUTPUT_COLOR: Record<string, string> = { yes: '#16a34a', no: '#dc2626', approved: '#16a34a', rejected: '#dc2626', timeout: '#d97706' }
export const outputsOf = (type: string) => OUTPUTS[type] ?? ['next']

export const NODE_COLOR: Record<string, string> = {
  trigger: '#7c3aed', condition: '#0891b2', wait: '#64748b', approval: '#d97706',
  update_contact: '#2563eb', assign_owner: '#2563eb', create_task: '#2563eb', notify: '#2563eb', send_message: '#db2777', send_sms: '#db2777', send_email: '#db2777', send_survey: '#db2777', create_lead: '#2563eb', move_deal_stage: '#2563eb',
}

const UNIT: Record<string, string> = { minutes: 'phút', hours: 'giờ', days: 'ngày' }
const FREQ: Record<string, string> = { daily: 'Hằng ngày', weekly: 'Hằng tuần', birthday: 'Ngày sinh nhật khách' }
const WEEKDAY = ['Chủ nhật', 'Thứ 2', 'Thứ 3', 'Thứ 4', 'Thứ 5', 'Thứ 6', 'Thứ 7']
export const WEEKDAY_OPTIONS = WEEKDAY.map((label, value) => ({ value, label }))
export const PURPOSE: Record<string, string> = { transactional: 'Giao dịch (về đơn của khách)', care: 'Chăm sóc', marketing: 'Quảng cáo' }

/** Tóm tắt cấu hình một bước, hiện ngay trên nút của sơ đồ. */
export function summarize(n: WfNode, cat?: Catalog): string {
  const c = n.config ?? {}
  switch (n.type) {
    case 'trigger': {
      const t = cat?.triggers.find((x) => x.kind === c.kind)?.label ?? c.kind ?? 'Chọn sự kiện'
      if (c.kind === 'schedule' && c.schedule) return `${FREQ[c.schedule.frequency] ?? ''}${c.schedule.frequency === 'weekly' && c.schedule.weekday != null ? ` (${WEEKDAY[c.schedule.weekday]})` : ''} lúc ${c.schedule.time ?? '?'}`
      return [t, c.tag && `nhãn "${c.tag}"`, c.source && `nguồn ${c.source}`, c.channel && `kênh ${c.channel}`].filter(Boolean).join(', ')
    }
    case 'condition': {
      const n2 = (c.groups ?? []).reduce((s: number, g: any) => s + (g.rules?.length ?? 0), 0)
      const first = c.groups?.[0]?.rules?.[0]
      const f = first && (cat?.conditionFields.find((x) => x.key === first.field)?.label ?? first.field)
      return first ? `${f} ${opLabel(first.op)} ${first.value ?? ''}${n2 > 1 ? ` (+${n2 - 1})` : ''}`.trim() : 'Chưa có điều kiện'
    }
    case 'wait': return c.amount ? `Chờ ${c.amount} ${UNIT[c.unit ?? 'hours']}${c.mode === 'business' ? ' làm việc' : ''}` : 'Chọn thời gian chờ'
    case 'approval': return c.title ? `${c.title}${c.timeoutHours ? ` (hạn ${c.timeoutHours} giờ)` : ''}` : 'Chọn người duyệt'
    case 'update_contact': return [c.addTags?.length && `Gắn ${c.addTags.join(', ')}`, c.removeTags?.length && `Gỡ ${c.removeTags.join(', ')}`].filter(Boolean).join('; ') || 'Chọn thay đổi'
    case 'assign_owner': return c.mode === 'round_robin' ? 'Xoay vòng trong nhóm' : c.mode === 'least_loaded' ? 'Người ít việc nhất trong nhóm' : c.mode === 'user' ? 'Người cụ thể' : 'Chọn cách giao'
    case 'create_task': case 'notify': return c.title ?? 'Nhập tiêu đề'
    case 'send_message': return c.text ? `${PURPOSE[c.purpose]?.split(' ')[0] ?? ''}: ${c.text}` : 'Nhập nội dung tin'
    case 'send_sms': return c.templateId ? 'SMS theo mẫu đã chọn' : 'Chọn mẫu SMS'
    case 'send_email': return c.templateId ? 'Email theo mẫu đã chọn' : 'Chọn mẫu email'
    case 'send_survey': return c.surveyId ? `Khảo sát qua ${c.channel === 'email' ? 'email' : 'SMS'}` : 'Chọn khảo sát'
    case 'create_lead': return `Nguồn ${c.source ?? 'workflow'}`
    case 'move_deal_stage': return c.stageId ? 'Sang giai đoạn đã chọn' : 'Chọn giai đoạn'
    default: return ''
  }
}

export const OPS: Record<string, string> = {
  eq: 'bằng', neq: 'khác', contains: 'có chứa', not_contains: 'không chứa', gt: 'lớn hơn', gte: 'từ', lt: 'nhỏ hơn', lte: 'tới',
  is_empty: 'trống', not_empty: 'không trống', in_segment: 'thuộc', is_true: 'đúng', is_false: 'sai',
}
export const opLabel = (op: string) => OPS[op] ?? op
export const OPS_BY_TYPE: Record<string, string[]> = {
  text: ['eq', 'neq', 'contains', 'not_contains', 'is_empty', 'not_empty'],
  number: ['gte', 'gt', 'lte', 'lt', 'eq', 'neq'],
  tags: ['contains', 'not_contains', 'is_empty', 'not_empty'],
  bool: ['is_true', 'is_false'],
  segment: ['in_segment', 'is_false'],
  user: ['eq', 'neq', 'is_empty', 'not_empty'],
}

/** Mã bước mới không trùng. */
export function newNodeId(def: WfDefinition, type: string) {
  let i = def.nodes.length + 1
  while (def.nodes.some((n) => n.id === `${type}_${i}`)) i++
  return `${type}_${i}`
}

/** Cấu hình mặc định khi thêm một bước. */
export function defaultConfig(type: string): Record<string, any> {
  switch (type) {
    case 'condition': return { match: 'all', groups: [{ match: 'all', rules: [{ field: 'contact.tags', op: 'contains', value: '' }] }] }
    case 'wait': return { mode: 'duration', amount: 1, unit: 'hours' }
    case 'approval': return { title: '', approver: { kind: 'role', role: 'manager' }, timeoutHours: 24 }
    case 'update_contact': return { addTags: [], removeTags: [] }
    case 'assign_owner': return { mode: 'round_robin' }
    case 'create_task': return { title: '', dueInMinutes: 1440, assignee: { kind: 'owner' } }
    case 'notify': return { to: { kind: 'owner' }, title: '' }
    case 'send_message': return { channel: 'auto', purpose: 'care', text: '' }
    case 'send_sms': case 'send_email': return { templateId: undefined, params: {} }
    case 'send_survey': return { surveyId: undefined, channel: 'sms' }
    case 'create_lead': return { source: 'workflow' }
    default: return {}
  }
}
