import { Col, Row } from 'antd'
import { useNavigate } from 'react-router-dom'
import { Kpi, PageTitle } from '../components/common'
import { useLoad } from '../useLoad'
import { useRealtime } from '../realtime'
import { useAuth } from '../auth'

/** R3: ghi rõ số liệu theo phạm vi dữ liệu của người xem */
const SCOPE_SUB: Record<string, string> = {
  all: 'Số liệu cửa hàng', branch: 'Số liệu của chi nhánh anh/chị', team: 'Số liệu của khách nhóm anh/chị phụ trách', own: 'Số liệu của khách anh/chị phụ trách',
}

type Dash = { contacts: number; leads: number; openDeals: number; orders: number; paidRevenueVnd: number; pendingConversations: number; pendingApprovals: number; openTasks: number }

export default function Overview() {
  const { me } = useAuth()
  const { data, reload } = useLoad<Dash>('/dashboard')
  const nav = useNavigate()
  useRealtime(() => { void reload() })
  const k: [string, keyof Dash, string, string?][] = [
    ['Khách hàng', 'contacts', '/contacts'], ['Lead', 'leads', '/sales/leads'], ['Cơ hội', 'openDeals', '/sales/pipeline'],
    ['Đơn hàng', 'orders', '/orders'], ['Doanh thu đã thu', 'paidRevenueVnd', '/orders', '₫'],
    ['Hội thoại chờ nhân viên', 'pendingConversations', '/inbox'], ['AI Agent chờ duyệt', 'pendingApprovals', '/ai/approvals'], ['Công việc đang mở', 'openTasks', '/tasks'],
  ]
  return (
    <>
      <PageTitle title="Tổng quan" sub={`${SCOPE_SUB[me?.dataScope ?? 'all'] ?? SCOPE_SUB.all}, tự làm mới khi có tin nhắn hoặc thanh toán mới`} />
      <Row gutter={[16, 16]}>
        {k.map(([t, f, link, suffix]) => (
          <Col key={f} xs={12} md={8} xl={6}>
            <Kpi title={t} value={data?.[f]} suffix={suffix} isMoney={!!suffix} onClick={() => nav(link)} />
          </Col>
        ))}
      </Row>
    </>
  )
}
