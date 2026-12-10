/** Nhãn tiếng Việt cho mã quyền của @crm/auth, nhóm theo phân hệ (dùng ở màn hình Vai trò & quyền). */
export const PERMISSION_GROUPS: { group: string; items: [string, string][] }[] = [
  { group: 'Khách hàng', items: [['contact:read', 'Xem'], ['contact:write', 'Thêm, sửa'], ['contact:delete', 'Xóa'], ['contact:export', 'Xuất Excel'], ['contact:import', 'Nhập Excel'], ['contact:merge', 'Gộp hồ sơ trùng'], ['contact:sensitive', 'Xem trường nhạy cảm (sức khỏe, dị ứng)'], ['segment:manage', 'Phân khúc dùng chung']] },
  { group: 'Bán hàng', items: [['lead:read', 'Xem lead'], ['lead:write', 'Thêm, sửa lead'], ['deal:read', 'Xem cơ hội'], ['deal:write', 'Thêm, sửa cơ hội']] },
  { group: 'Đơn hàng & thanh toán', items: [['order:read', 'Xem đơn'], ['order:write', 'Tạo, sửa đơn'], ['unit:hold', 'Giữ chỗ, phiếu tính giá, giao dịch căn (BĐS)'], ['unit:approve', 'Duyệt giao dịch căn: huỷ cọc, cho qua giấy tờ, chuyển nhượng, hàng chờ (BĐS)'], ['product:manage', 'Quản lý sản phẩm, kho'], ['payment:read', 'Xem thanh toán, công nợ'], ['payment:record', 'Ghi nhận thu tiền, khớp giao dịch'], ['payment:refund', 'Hoàn tiền'], ['invoice:view', 'Xem hoá đơn điện tử'], ['invoice:issue', 'Phát hành hoá đơn điện tử']] },
  { group: 'Hộp thư', items: [['conversation:read', 'Xem hội thoại'], ['conversation:reply', 'Trả lời khách'], ['conversation:manage', 'Điều phối hộp thư (giao người, nhãn, mẫu chung, SLA)']] },
  { group: 'Công việc', items: [['task:read', 'Xem'], ['task:write', 'Thêm, sửa']] },
  { group: 'Ticket CSKH', items: [['ticket:read', 'Xem ticket'], ['ticket:write', 'Tạo, xử lý ticket'], ['ticket:manage', 'Cài đặt SLA, xóa ticket']] },
  { group: 'Marketing', items: [['campaign:manage', 'Tạo, gửi chiến dịch SMS, email']] },
  { group: 'Tự động hóa', items: [['workflow:read', 'Xem workflow, lịch sử chạy'], ['workflow:manage', 'Dựng, sửa, thử workflow'], ['workflow:publish', 'Bật, tạm dừng workflow'], ['workflow:run', 'Bấm chạy tay trên khách']] },
  { group: 'AI Agent', items: [['agent:read_logs', 'Xem nhật ký'], ['agent:approve', 'Duyệt hành động'], ['agent:configure', 'Cấu hình agent']] },
  { group: 'Quản trị', items: [['report:read', 'Xem báo cáo'], ['user:manage', 'Người dùng, nhóm'], ['integration:configure', 'Cấu hình tích hợp'], ['compliance:manage', 'Quản lý dữ liệu cá nhân'], ['privacy:handle', 'Xử lý yêu cầu dữ liệu của khách'], ['audit:read', 'Xem nhật ký thao tác'], ['settings:manage', 'Cài đặt cửa hàng, vai trò, chi nhánh, trường tùy biến']] },
]

export const SCOPE_LABEL: Record<string, string> = {
  all: 'Toàn cửa hàng', branch: 'Chi nhánh của mình', team: 'Nhóm của mình', own: 'Khách mình phụ trách',
}

export const USER_STATUS: Record<string, [string, string]> = {
  invited: ['Đã mời', 'processing'], expired: ['Lời mời hết hạn', 'warning'], active: ['Đang hoạt động', 'success'],
  locked: ['Đã khóa', 'error'], left: ['Đã nghỉ việc', 'default'],
}
