import type { NodeType, WorkflowDefinition } from './workflow-def';

// ---------- 10 mẫu có sẵn (WF-01) ----------
// Thông số tham chiếu tới dữ liệu của từng cửa hàng (nhóm, giai đoạn, người) để trống: trình dựng hỏi khi bật.

const ROW = 150;
const node = (id: string, type: NodeType, config: Record<string, unknown>, row: number, col = 0, name?: string) =>
  ({ id, type, config, position: { x: col * 280, y: row * ROW }, ...(name ? { name } : {}) });
const edge = (source: string, target: string, output = 'next') => ({ id: `${source}-${output}-${target}`, source, target, output });
const def = (nodes: ReturnType<typeof node>[], edges: ReturnType<typeof edge>[], cooldownMinutes = 5): WorkflowDefinition =>
  ({ nodes, edges, settings: { cooldownMinutes, manualRoles: [] } });

export type WorkflowTemplate = { key: string; name: string; description: string; group: 'Bán hàng' | 'Chăm sóc khách' | 'Đơn hàng' | 'Tuân thủ'; definition: WorkflowDefinition };

export const WORKFLOW_TEMPLATES: WorkflowTemplate[] = [
  {
    key: 'welcome_new_contact', group: 'Chăm sóc khách', name: 'Chào khách mới',
    description: 'Khách mới vào hệ thống: gắn nhãn "Khách mới" và giao việc gọi chào cho người phụ trách trong 1 ngày.',
    definition: def([
      node('trigger', 'trigger', { kind: 'contact.created' }, 0),
      node('tag', 'update_contact', { addTags: ['Khách mới'], removeTags: [] }, 1),
      node('task', 'create_task', { title: 'Gọi chào khách mới {{contact.full_name}}', dueInMinutes: 1440, assignee: { kind: 'owner' } }, 2),
    ], [edge('trigger', 'tag'), edge('tag', 'task')]),
  },
  {
    key: 'lead_round_robin', group: 'Bán hàng', name: 'Giao lead Zalo xoay vòng, nhắc nếu chưa gọi',
    description: 'Lead mới từ Zalo giao xoay vòng trong nhóm. Sau 2 giờ làm việc lead vẫn "mới" thì báo quản lý.',
    definition: def([
      node('trigger', 'trigger', { kind: 'lead.created', source: 'zalo' }, 0),
      node('assign', 'assign_owner', { mode: 'round_robin' }, 1, 0, 'Giao xoay vòng trong nhóm'),
      node('wait', 'wait', { mode: 'business', amount: 2, unit: 'hours' }, 2),
      node('check', 'condition', { match: 'all', groups: [{ match: 'all', rules: [{ field: 'lead.status', op: 'eq', value: 'new' }] }] }, 3, 0, 'Lead vẫn chưa được liên hệ?'),
      node('alert', 'notify', { to: { kind: 'role', role: 'manager' }, title: 'Lead {{contact.full_name}} chưa được gọi sau 2 giờ', body: 'Người phụ trách: {{contact.owner_name}}' }, 4, -1),
    ], [edge('trigger', 'assign'), edge('assign', 'wait'), edge('wait', 'check'), edge('check', 'alert', 'yes')]),
  },
  {
    key: 'unanswered_message', group: 'Chăm sóc khách', name: 'Nhắc tin nhắn chưa trả lời',
    description: 'Khách nhắn tin, sau 15 phút chưa ai trả lời thì báo người phụ trách hội thoại.',
    definition: def([
      node('trigger', 'trigger', { kind: 'message.received' }, 0),
      node('wait', 'wait', { mode: 'duration', amount: 15, unit: 'minutes' }, 1),
      node('check', 'condition', { match: 'all', groups: [{ match: 'all', rules: [{ field: 'conversation.unanswered', op: 'is_true' }] }] }, 2, 0, 'Vẫn chưa trả lời?'),
      node('alert', 'notify', { to: { kind: 'owner' }, title: 'Khách {{contact.full_name}} chờ trả lời 15 phút', body: '{{trigger.text}}' }, 3, -1),
    ], [edge('trigger', 'wait'), edge('wait', 'check'), edge('check', 'alert', 'yes')], 15),
  },
  {
    key: 'thank_after_payment', group: 'Đơn hàng', name: 'Cảm ơn khi đơn đã thanh toán',
    description: 'Đơn thanh toán xong: gửi tin cảm ơn kèm mã đơn qua kênh khách hay nhắn (tin giao dịch).',
    definition: def([
      node('trigger', 'trigger', { kind: 'order.paid' }, 0),
      node('send', 'send_message', { channel: 'auto', purpose: 'transactional', text: 'Cảm ơn {{contact.full_name}} đã thanh toán đơn {{order.code}} ({{order.total_vnd}}). Shop sẽ giao hàng sớm nhất!' }, 1),
    ], [edge('trigger', 'send')]),
  },
  {
    key: 'followup_3_days', group: 'Chăm sóc khách', name: 'Hỏi thăm 3 ngày sau khi mua',
    description: 'Đơn thanh toán xong, chờ 3 ngày rồi gửi tin hỏi thăm (chỉ gửi khi khách đồng ý nhận tin chăm sóc).',
    definition: def([
      node('trigger', 'trigger', { kind: 'order.paid' }, 0),
      node('wait', 'wait', { mode: 'duration', amount: 3, unit: 'days' }, 1),
      node('send', 'send_message', { channel: 'auto', purpose: 'care', text: 'Chào {{contact.full_name}}, sản phẩm trong đơn {{order.code}} dùng có tốt không ạ? Cần hỗ trợ gì cứ nhắn shop nhé!' }, 2),
    ], [edge('trigger', 'wait'), edge('wait', 'send')]),
  },
  {
    key: 'birthday_greeting', group: 'Chăm sóc khách', name: 'Chúc mừng sinh nhật',
    description: '9 giờ sáng ngày sinh nhật khách: gửi lời chúc kèm ưu đãi (chỉ khách đồng ý nhận quảng cáo).',
    definition: def([
      node('trigger', 'trigger', { kind: 'schedule', schedule: { frequency: 'birthday', time: '09:00' } }, 0),
      node('send', 'send_message', { channel: 'auto', purpose: 'marketing', text: 'Chúc mừng sinh nhật {{contact.full_name}}! Shop tặng bạn ưu đãi 10% cho đơn trong tuần này.' }, 1),
      node('tag', 'update_contact', { addTags: ['Đã chúc sinh nhật'], removeTags: [] }, 2),
    ], [edge('trigger', 'send'), edge('send', 'tag')], 60 * 24),
  },
  {
    key: 'vip_upgrade', group: 'Bán hàng', name: 'Lên hạng khách VIP',
    description: 'Đơn thanh toán xong, tổng chi tiêu từ 10 triệu: gắn nhãn VIP và báo quản lý.',
    definition: def([
      node('trigger', 'trigger', { kind: 'order.paid' }, 0),
      node('check', 'condition', { match: 'all', groups: [{ match: 'all', rules: [{ field: 'contact.total_spent_vnd', op: 'gte', value: 10_000_000 }, { field: 'contact.tags', op: 'not_contains', value: 'VIP' }] }] }, 1, 0, 'Chi tiêu từ 10 triệu, chưa là VIP?'),
      node('tag', 'update_contact', { addTags: ['VIP'], removeTags: [] }, 2, -1),
      node('alert', 'notify', { to: { kind: 'role', role: 'manager' }, title: 'Khách {{contact.full_name}} vừa lên VIP', body: 'Tổng chi tiêu {{contact.total_spent_vnd}}' }, 3, -1),
    ], [edge('trigger', 'check'), edge('check', 'tag', 'yes'), edge('tag', 'alert')]),
  },
  {
    key: 'deal_two_level_approval', group: 'Bán hàng', name: 'Duyệt 2 cấp khi cơ hội sang giai đoạn đàm phán',
    description: 'Cơ hội sang giai đoạn chọn: quản lý duyệt rồi chủ duyệt. Duyệt đủ thì giao việc gửi báo giá; từ chối thì báo người phụ trách.',
    definition: def([
      node('trigger', 'trigger', { kind: 'deal.stage_changed' }, 0),
      node('a1', 'approval', { title: 'Quản lý duyệt điều kiện cơ hội {{deal.title}}', approver: { kind: 'role', role: 'manager' }, timeoutHours: 24 }, 1, 0, 'Quản lý duyệt'),
      node('a2', 'approval', { title: 'Chủ duyệt cơ hội {{deal.title}}', approver: { kind: 'role', role: 'owner' }, timeoutHours: 24 }, 2, 0, 'Chủ duyệt'),
      node('task', 'create_task', { title: 'Gửi báo giá cho {{contact.full_name}} ({{deal.title}})', dueInMinutes: 240, assignee: { kind: 'owner' } }, 3, 0),
      node('rej', 'notify', { to: { kind: 'owner' }, title: 'Cơ hội {{deal.title}} không được duyệt' }, 3, 1),
    ], [edge('trigger', 'a1'), edge('a1', 'a2', 'approved'), edge('a1', 'rej', 'rejected'), edge('a2', 'task', 'approved'), edge('a2', 'rej', 'rejected')]),
  },
  {
    key: 'win_back_60_days', group: 'Chăm sóc khách', name: 'Gọi lại khách lâu không mua',
    description: 'Sáng thứ Hai hằng tuần: khách trong phân khúc chọn (ví dụ 60 ngày chưa mua) được tạo việc gọi chăm sóc.',
    definition: def([
      node('trigger', 'trigger', { kind: 'schedule', schedule: { frequency: 'weekly', weekday: 1, time: '09:00' } }, 0),
      node('task', 'create_task', { title: 'Gọi chăm sóc {{contact.full_name}}, lâu chưa mua', dueInMinutes: 60 * 24 * 3, assignee: { kind: 'owner' } }, 1),
    ], [edge('trigger', 'task')], 60 * 24 * 6),
  },
  {
    key: 'complaint_escalation', group: 'Tuân thủ', name: 'Xử lý khiếu nại trong 2 giờ',
    description: 'Khách được gắn nhãn "Khiếu nại": tạo việc gấp hạn 2 giờ cho người phụ trách và báo quản lý.',
    definition: def([
      node('trigger', 'trigger', { kind: 'contact.tag_added', tag: 'Khiếu nại' }, 0),
      node('task', 'create_task', { title: 'Xử lý khiếu nại của {{contact.full_name}}', dueInMinutes: 120, assignee: { kind: 'owner' } }, 1),
      node('alert', 'notify', { to: { kind: 'role', role: 'manager' }, title: 'Khiếu nại mới: {{contact.full_name}}', body: 'Hạn xử lý 2 giờ' }, 2),
    ], [edge('trigger', 'task'), edge('task', 'alert')], 60),
  },
];
