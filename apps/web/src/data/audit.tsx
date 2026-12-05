import { Descriptions, Drawer, Table, Tag, Typography } from 'antd'
import { dt } from '../format'

export const ACTION_LABEL: Record<string, string> = {
  'contact.create': 'Tạo khách', 'contact.update': 'Sửa khách', 'contact.merge': 'Gộp hồ sơ', 'contact.merge_undo': 'Hoàn tác gộp', 'contact.duplicate_dismiss': 'Đánh dấu không trùng', 'contact.anonymize': 'Ẩn danh hồ sơ',
  'dsr.create': 'Tạo phiếu yêu cầu dữ liệu', 'dsr.complete': 'Hoàn tất phiếu yêu cầu', 'dsr.reject': 'Từ chối phiếu yêu cầu',
  'company.create': 'Tạo công ty', 'company.update': 'Sửa công ty', 'company.delete': 'Xóa công ty',
  'segment.create': 'Tạo phân khúc', 'segment.update': 'Sửa phân khúc', 'segment.delete': 'Xóa phân khúc',
  'tenant.update': 'Sửa thông tin cửa hàng',
  'lead.create': 'Tạo lead', 'lead.update': 'Sửa lead', 'lead.status': 'Đổi trạng thái lead', 'lead.assign': 'Giao lại lead', 'lead.convert': 'Chuyển lead', 'lead.ai_score': 'AI chấm điểm lead',
  'deal.create': 'Tạo cơ hội', 'deal.update': 'Sửa cơ hội', 'deal.items': 'Sửa sản phẩm trong cơ hội', 'deal.won': 'Thắng cơ hội', 'deal.lost': 'Thua cơ hội',
  'deal.reopen': 'Mở lại cơ hội', 'deal.order': 'Tạo đơn từ cơ hội', 'pipeline.create': 'Thêm pipeline', 'pipeline.update': 'Sửa pipeline', 'pipeline.delete': 'Xóa pipeline',
  'sales.settings_update': 'Sửa cài đặt bán hàng', 'sales.reason_create': 'Thêm lý do bán hàng', 'sales.reason_update': 'Sửa lý do bán hàng',
  'sales.rule_create': 'Thêm quy tắc giao lead', 'sales.rule_update': 'Sửa quy tắc giao lead', 'sales.rule_delete': 'Xóa quy tắc giao lead',
  'product.create': 'Thêm sản phẩm', 'product.update': 'Sửa sản phẩm', 'stock.receive': 'Nhập kho', 'stock.adjust': 'Kiểm kho, điều chỉnh tồn',
  'product_category.create': 'Thêm danh mục sản phẩm', 'product_category.update': 'Sửa danh mục sản phẩm', 'product_category.delete': 'Xóa danh mục sản phẩm', 'commerce.settings': 'Sửa cấu hình kho, VAT',
  'order.create': 'Tạo đơn', 'order.update': 'Sửa đơn', 'order.draft': 'Đưa đơn về nháp', 'order.confirmed': 'Xác nhận đơn', 'order.shipping': 'Giao đơn',
  'order.completed': 'Hoàn thành đơn', 'order.cancelled': 'Hủy đơn',
  'quote.create': 'Tạo báo giá', 'quote.update': 'Sửa báo giá', 'quote.revise': 'Tạo bản mới báo giá', 'quote.send': 'Gửi báo giá', 'quote.accept': 'Khách đồng ý báo giá', 'quote.reject': 'Khách từ chối báo giá',
  'workflow.create': 'Tạo workflow', 'workflow.update': 'Sửa nháp workflow', 'workflow.publish': 'Bật workflow', 'workflow.pause': 'Tạm dừng workflow',
  'workflow.resume': 'Bật lại workflow', 'workflow.archive': 'Lưu trữ workflow', 'workflow.restore': 'Khôi phục phiên bản workflow', 'workflow.import': 'Nhập workflow',
  'workflow.run_retry': 'Chạy lại workflow', 'workflow.run_cancel': 'Dừng lần chạy workflow',
  'user.invite': 'Mời nhân viên', 'user.update': 'Sửa người dùng',
  'role.create': 'Tạo vai trò', 'role.update': 'Sửa vai trò', 'role.delete': 'Xóa vai trò', 'role.reset': 'Đưa vai trò về mặc định',
  'branch.create': 'Tạo chi nhánh', 'branch.update': 'Sửa chi nhánh', 'branch.delete': 'Xóa chi nhánh',
  'custom_field.create': 'Tạo trường tùy biến', 'custom_field.update': 'Sửa trường tùy biến', 'custom_field.delete': 'Xóa trường tùy biến',
  'attachment.add': 'Tải tệp lên', 'attachment.delete': 'Xóa tệp',
  'agent_config.update': 'Sửa cấu hình agent', 'approval.approve': 'Duyệt hành động AI', 'approval.reject': 'Từ chối hành động AI',
}

export const ENTITY_LABEL: Record<string, string> = {
  contacts: 'Khách hàng', contact: 'Khách hàng', companies: 'Công ty', segments: 'Phân khúc', users: 'Người dùng', roles: 'Vai trò', branches: 'Chi nhánh',
  custom_field_defs: 'Trường tùy biến', agent_configs: 'Cấu hình agent', workflows: 'Workflow', workflow_runs: 'Lần chạy workflow', approval_requests: 'Yêu cầu duyệt', data_subject_requests: 'Phiếu yêu cầu dữ liệu',
  leads: 'Lead', deals: 'Cơ hội', pipelines: 'Pipeline', tenants: 'Cửa hàng', sales_reasons: 'Lý do bán hàng', lead_assignment_rules: 'Quy tắc giao lead',
  lead: 'Lead', deal: 'Cơ hội', order: 'Đơn hàng', quote: 'Báo giá', product: 'Sản phẩm', product_category: 'Danh mục sản phẩm', tenant: 'Cửa hàng', task: 'Công việc', company: 'Công ty',
}

const FIELD_LABEL: Record<string, string> = {
  full_name: 'Họ tên', phone: 'Số điện thoại', email: 'Email', tags: 'Nhãn', owner_id: 'Người phụ trách', branch_id: 'Chi nhánh',
  custom: 'Trường tùy biến', status: 'Trạng thái', role: 'Vai trò', name: 'Tên', permissions: 'Quyền', dataScope: 'Phạm vi dữ liệu',
  file_name: 'Tên tệp', label: 'Nhãn trường', options: 'Lựa chọn', required: 'Bắt buộc',
}

export const actorLabel = (r: any) => r.actor_type === 'agent' ? <Tag color="purple">AI</Tag> : (r.actor_name ?? (r.actor_type === 'system' ? 'Hệ thống' : r.actor_id))

const show = (v: unknown) => v === undefined || v === null || v === '' ? <Typography.Text type="secondary">—</Typography.Text>
  : typeof v === 'object' ? <code style={{ fontSize: 12, whiteSpace: 'pre-wrap' }}>{JSON.stringify(v)}</code> : String(v)

/** Tóm tắt thay đổi một dòng nhật ký để hiện trong bảng. */
export function changeSummary(r: any) {
  if (String(r.action).startsWith('attachment.')) return (r.after ?? r.before)?.file_name ?? '—'
  return diffRows(r.before, r.after).map((d) => d.field).join(', ') || '—'
}

/** Các trường khác nhau giữa trước và sau (bỏ qua id, thời điểm). */
export function diffRows(before: any, after: any) {
  // Trường tùy biến tách thành từng dòng để thấy rõ ô nào đổi.
  const flat = (o: any) => {
    if (!o || typeof o !== 'object') return o
    const { custom, ...rest } = o
    return { ...rest, ...Object.fromEntries(Object.entries(custom ?? {}).map(([k, v]) => [`custom.${k}`, v])) }
  }
  before = flat(before); after = flat(after)
  const skip = new Set(['id', 'created_at', 'updated_at', 'at'])
  const keys = [...new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})])].filter((k) => !skip.has(k))
  return keys.filter((k) => JSON.stringify(before?.[k] ?? null) !== JSON.stringify(after?.[k] ?? null))
    .map((k) => ({ key: k, field: FIELD_LABEL[k] ?? (k.startsWith('custom.') ? `Tùy biến: ${k.slice(7)}` : k), before: before?.[k], after: after?.[k] }))
}

/** Chi tiết một dòng nhật ký: ai, lúc nào, thay đổi gì (trước → sau). */
export function AuditDrawer({ row, onClose }: { row: any | null; onClose: () => void }) {
  return (
    <Drawer open={!!row} onClose={onClose} size={640} title={row ? ACTION_LABEL[row.action] ?? row.action : ''}>
      {row && <>
        <Descriptions size="small" column={1} items={[
          { label: 'Thời điểm', children: dt(row.at) },
          { label: 'Người làm', children: actorLabel(row) },
          { label: 'Đối tượng', children: `${ENTITY_LABEL[row.entity] ?? row.entity}${row.entity_id ? ` · ${row.entity_id}` : ''}` },
        ]} />
        <Table size="small" style={{ marginTop: 16 }} pagination={false} rowKey="key" dataSource={diffRows(row.before, row.after)}
          locale={{ emptyText: 'Không có trường nào thay đổi' }}
          columns={[
            { title: 'Trường', dataIndex: 'field', width: 150 },
            { title: 'Trước', dataIndex: 'before', render: show },
            { title: 'Sau', dataIndex: 'after', render: show },
          ]} />
      </>}
    </Drawer>
  )
}
