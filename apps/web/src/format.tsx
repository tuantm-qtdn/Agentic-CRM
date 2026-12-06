import { Tag, Tooltip, Typography } from 'antd'
import dayjs from 'dayjs'
import utc from 'dayjs/plugin/utc'
import timezone from 'dayjs/plugin/timezone'

dayjs.extend(utc)
dayjs.extend(timezone)

/** Múi giờ cửa hàng (từ /auth/me): giờ hiển thị theo cửa hàng, không theo múi giờ trình duyệt. */
let tenantTz: string | undefined
export const setTenantTimezone = (tz: string | null | undefined) => { tenantTz = tz || undefined }
export const tenantTimezone = () => tenantTz ?? 'Asia/Ho_Chi_Minh'

/** Định dạng số người dùng chọn: 'vi' = 1.234.567,89 ; 'en' = 1,234,567.89 (lưu trên trình duyệt) */
export type NumFmt = 'vi' | 'en'
export const NUM_FMT_KEY = 'crm_numfmt'
export const getNumFmt = (): NumFmt => (localStorage.getItem(NUM_FMT_KEY) === 'en' ? 'en' : 'vi')
export const setNumFmt = (f: NumFmt) => localStorage.setItem(NUM_FMT_KEY, f)
const locale = () => (getNumFmt() === 'en' ? 'en-US' : 'vi-VN')
export const decimalSep = () => (getNumFmt() === 'en' ? '.' : ',')
export const groupSep = () => (getNumFmt() === 'en' ? ',' : '.')

export const num = (v: any, digits = 0) => {
  if (v === null || v === undefined || v === '') return '—'
  const n = Number(v)
  if (Number.isNaN(n)) return String(v)
  return n.toLocaleString(locale(), { maximumFractionDigits: digits, minimumFractionDigits: 0 })
}
/** Cặp formatter/parser cho InputNumber theo định dạng số đã chọn */
export const numInputProps = (maxDigits = 6) => ({
  decimalSeparator: decimalSep(),
  formatter: (x: any) => (x === undefined || x === null || String(x) === '' ? '' : Number(x).toLocaleString(locale(), { maximumFractionDigits: maxDigits })),
  parser: (x?: string) => {
    if (!x) return null as any
    const g = groupSep(), dsep = decimalSep()
    const clean = x.split(g).join('').replace(dsep, '.').replace(/[^0-9.\-]/g, '')
    return clean === '' || clean === '-' ? (null as any) : Number(clean)
  },
})
export const money = (v: any, digits = 0) => (v === null || v === undefined ? '—' : num(v, digits))
/** Phần trăm 1 chữ số thập phân theo định dạng số người dùng (27,2%) */
export const pct1 = (v: any) => (v === null || v === undefined ? '—' : `${num(v, 1)}%`)
export const pct = (v: any) => (v === null || v === undefined ? '—' : `${num(v, 2)}%`)
export const d = (v: any) => (v ? dayjs(v).format('DD/MM/YYYY') : '—')
export const dt = (v: any) => (v ? (tenantTz ? dayjs(v).tz(tenantTz) : dayjs(v)).format('DD/MM/YYYY HH:mm') : '—')

/** Hiển thị tiền VNĐ. */
export const vnd = (v: any) => (v === null || v === undefined ? '—' : `${num(v)} ₫`)

/** Tồn có thể bán trong ô chọn sản phẩm; null = sản phẩm không quản tồn (dịch vụ). */
export const stockText = (stock: number | null | undefined) => (stock === null || stock === undefined ? 'không quản tồn' : stock > 0 ? `còn ${num(stock)}` : 'hết hàng')

export const ROLE_LABEL: Record<string, string> = {
  owner: 'Chủ cửa hàng', manager: 'Quản lý', sales: 'Nhân viên bán hàng', support: 'Chăm sóc khách hàng', accountant: 'Kế toán', agent: 'AI Agent', workflow: 'Workflow tự động',
}
export const ORDER_STATUS: Record<string, [string, string]> = {
  draft: ['Nháp', 'default'], confirmed: ['Đã xác nhận', 'processing'], shipping: ['Đang giao', 'cyan'], completed: ['Hoàn thành', 'green'], cancelled: ['Đã hủy', 'error'],
}
export const PAYMENT_STATUS: Record<string, [string, string]> = {
  unpaid: ['Chưa thu', 'default'], partial: ['Thu một phần', 'warning'], paid: ['Đã thu đủ', 'success'], overpaid: ['Thu thừa', 'magenta'],
}
/** M12b: sàn TMĐT (nhãn, màu thẻ) */
export const PLATFORM: Record<string, [string, string]> = { shopee: ['Shopee', 'orange'], tiktok_shop: ['TikTok Shop', 'magenta'] }
export const ORDER_SOURCE: Record<string, string> = { manual: 'Nhân viên', chat: 'AI chat', lead: 'Từ lead', deal: 'Từ cơ hội', quote: 'Từ báo giá', api: 'API', shopee: 'Shopee', tiktok_shop: 'TikTok Shop' }
export const QUOTE_STATUS: Record<string, [string, string]> = {
  draft: ['Nháp', 'default'], sent: ['Đã gửi', 'processing'], accepted: ['Khách đồng ý', 'success'], rejected: ['Khách từ chối', 'error'],
  expired: ['Hết hạn', 'warning'], superseded: ['Đã thay bản mới', 'default'],
}
export const LEAD_STATUS: Record<string, [string, string]> = {
  new: ['Mới', 'blue'], working: ['Đang liên hệ', 'processing'], qualified: ['Đủ điều kiện', 'success'],
  disqualified: ['Không phù hợp', 'default'], converted: ['Đã chuyển', 'green'],
}
export const TASK_STATUS: Record<string, [string, string]> = {
  open: ['Chưa làm', 'default'], in_progress: ['Đang làm', 'processing'], done: ['Xong', 'success'], cancelled: ['Đã hủy', 'default'],
}
export const TASK_PRIORITY: Record<string, [string, string]> = {
  urgent: ['Gấp', 'red'], high: ['Cao', 'orange'], normal: ['Thường', 'default'], low: ['Thấp', 'default'],
}
export const CONV_STATUS: Record<string, [string, string]> = {
  open: ['Đang mở', 'processing'], pending: ['Chờ nhân viên', 'warning'], closed: ['Đã đóng', 'default'],
}
export const RUN_STATUS: Record<string, [string, string]> = {
  running: ['Đang chạy', 'processing'], waiting_approval: ['Chờ duyệt', 'warning'], completed: ['Hoàn tất', 'success'],
  failed: ['Lỗi', 'error'], handed_off: ['Chuyển người', 'purple'],
}
export const APPROVAL_STATUS: Record<string, [string, string]> = {
  pending: ['Chờ duyệt', 'warning'], approved: ['Đã duyệt', 'success'], rejected: ['Từ chối', 'error'], expired: ['Hết hạn', 'default'],
}
export const RISK: Record<string, [string, string]> = {
  low: ['Thấp', 'green'], medium: ['Trung bình', 'gold'], high: ['Cao', 'red'], critical: ['Nghiêm trọng', 'magenta'],
  read: ['Chỉ đọc', 'default'], write: ['Ghi nội bộ', 'blue'], send: ['Gửi khách', 'gold'], money: ['Liên quan tiền', 'red'], destructive: ['Xóa dữ liệu', 'magenta'],
}
export const CHANNEL_LABEL: Record<string, string> = {
  zalo: 'Zalo OA', facebook: 'Facebook', messenger: 'Messenger', instagram: 'Instagram', whatsapp: 'WhatsApp', telegram: 'Telegram', web: 'Web chat', webchat: 'Webchat', email: 'Email', sms: 'SMS', voice: 'Tổng đài', demo: 'Demo',
}

export function StatusTag({ map, value }: { map: Record<string, [string, string]>; value?: string | null }) {
  if (!value) return <span>—</span>
  const [label, color] = map[value] || [value, 'default']
  return <Tag color={color}>{label}</Tag>
}

/** Hiển thị so sánh kỳ: chênh lệch + % hoặc lý do không tính được (REQ-COMP-03) */
export function Delta({ c, goodWhenUp = true, money: isMoney = false }: { c?: any; goodWhenUp?: boolean; money?: boolean }) {
  if (!c) return null
  if (c.delta === null || c.delta === undefined)
    return <Typography.Text type="secondary" style={{ fontSize: 12 }}>{c.note || 'Thiếu dữ liệu đối chiếu'}</Typography.Text>
  const delta = Number(c.delta)
  const color = delta === 0 ? undefined : (delta > 0) === goodWhenUp ? '#389e0d' : '#cf1322'
  return (
    <Tooltip title={`Kỳ đối chiếu: ${isMoney ? money(c.base) : num(c.base)}`}>
      <span style={{ color, fontSize: 12 }}>
        {delta > 0 ? '+' : ''}{isMoney ? money(delta) : num(delta)}{' '}
        {c.pct !== null && c.pct !== undefined ? `(${Number(c.pct) > 0 ? '+' : ''}${num(c.pct, 2)}%)` : `(${c.note})`}
      </span>
    </Tooltip>
  )
}
