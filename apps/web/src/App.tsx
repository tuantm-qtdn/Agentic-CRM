import { config } from './runtimeConfig'
import { lazy, Suspense, useEffect, useState } from 'react'
import { Badge, Dropdown, Input, Layout, Menu, Modal, Popover, Spin } from 'antd'
import {
  ApiOutlined, PhoneOutlined, MailOutlined, NotificationOutlined, SmileOutlined, CustomerServiceOutlined, QuestionCircleOutlined, CommentOutlined, BellOutlined, CalendarOutlined, BgColorsOutlined, CheckOutlined, CheckSquareOutlined, CloseOutlined, DashboardOutlined,
  DownOutlined, FundOutlined, HomeOutlined, InfoCircleOutlined, LeftOutlined, LogoutOutlined, MenuOutlined, MessageOutlined, RightOutlined, RobotOutlined,
  SearchOutlined, SettingOutlined, ShopOutlined, SwapOutlined, TeamOutlined,
} from '@ant-design/icons'
import { Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom'
import { api, switchTenant } from './api'
import { can, useAuth, type Membership } from './auth'
import { usePresenceHeartbeat } from './presence'
import { getNumFmt, ROLE_LABEL, setNumFmt } from './format'
import Login from './pages/Login'
import { ThemeToggle } from './appearance'
import { CrumbCtx } from './crumb'
import { useRealtime } from './realtime'
import { RequirePerm } from './components/NoAccess'
import { NamePrompt } from './components/NamePrompt'
import { SampleBanner } from './sample'

const AppearanceModal = lazy(() => import('./appearanceModal'))

// Mỗi trang một chunk riêng để lần mở đầu nhẹ hơn
const Overview = lazy(() => import('./pages/Overview'))
const Inbox = lazy(() => import('./pages/Inbox'))
const InboxSettings = lazy(() => import('./pages/inbox/InboxSettings'))
const InboxReport = lazy(() => import('./pages/inbox/InboxReport'))
const NewStore = lazy(() => import('./pages/NewStore'))
const Contacts = lazy(() => import('./pages/Contacts'))
const ContactDetail = lazy(() => import('./pages/ContactDetail'))
const Projects = lazy(() => import('./pages/projects/Projects'))
const ProjectDetail = lazy(() => import('./pages/projects/ProjectDetail'))
const PriceSheets = lazy(() => import('./pages/projects/PriceSheets'))
const Transactions = lazy(() => import('./pages/projects/Transactions'))
const Companies = lazy(() => import('./pages/Companies'))
const CompanyDetail = lazy(() => import('./pages/Companies').then((m) => ({ default: m.CompanyDetail })))
const Duplicates = lazy(() => import('./pages/Duplicates'))
const Privacy = lazy(() => import('./pages/Privacy'))
const Leads = lazy(() => import('./pages/Leads'))
const Pipeline = lazy(() => import('./pages/Pipeline'))
const SalesReports = lazy(() => import('./pages/sales/Reports'))
const Orders = lazy(() => import('./pages/Orders'))
const Quotes = lazy(() => import('./pages/orders/Quotes'))
const Marketplaces = lazy(() => import('./pages/Marketplaces'))
const Payments = lazy(() => import('./pages/payments/Payments'))
const Invoices = lazy(() => import('./pages/invoices/Invoices'))
const OrderPrint = lazy(() => import('./pages/orders/PrintDoc').then((m) => ({ default: m.OrderPrint })))
const QuotePrint = lazy(() => import('./pages/orders/PrintDoc').then((m) => ({ default: m.QuotePrint })))
const Products = lazy(() => import('./pages/Products'))
const Tasks = lazy(() => import('./pages/Tasks'))
const CalendarPage = lazy(() => import('./pages/Calendar'))
const CallsPage = lazy(() => import('./pages/Calls'))
const SmsPage = lazy(() => import('./pages/Sms'))
const EmailPage = lazy(() => import('./pages/Email'))
const CallPopup = lazy(() => import('./pages/calls/shared').then((m) => ({ default: m.CallPopup })))
const TaskReport = lazy(() => import('./pages/tasks/TaskReport'))
const Agents = lazy(() => import('./pages/ai/Agents'))
const Approvals = lazy(() => import('./pages/ai/Approvals'))
const Runs = lazy(() => import('./pages/ai/Runs'))
const Knowledge = lazy(() => import('./pages/ai/Knowledge'))
const Campaigns = lazy(() => import('./pages/Campaigns'))
const Surveys = lazy(() => import('./pages/Surveys'))
const Tickets = lazy(() => import('./pages/Tickets'))
const Ask = lazy(() => import('./pages/Ask'))
const Integrations = lazy(() => import('./pages/Integrations'))
const Workflows = lazy(() => import('./pages/automation/Workflows'))
const WorkflowBuilder = lazy(() => import('./pages/automation/Builder'))
const WorkflowRuns = lazy(() => import('./pages/automation/Runs'))
const WorkflowRunDetail = lazy(() => import('./pages/automation/Runs').then((m) => ({ default: m.RunDetail })))
const APP_VERSION = config.version
const RELEASE = config.release
/** Nhãn môi trường ở góc menu để không nhầm staging/demo với bản thật. */
const ENV_BADGE = ({ dev: { label: 'DEV', color: '#7c3aed' }, demo: { label: 'DEMO', color: '#0891b2' }, staging: { label: 'STAGING', color: '#d97706' } } as Record<string, { label: string; color: string }>)[config.appEnv]
const AdminUsers = lazy(() => import('./pages/admin/Users'))
const AdminRoles = lazy(() => import('./pages/admin/Roles'))
const AdminBranches = lazy(() => import('./pages/admin/Branches'))
const AdminAuditLogs = lazy(() => import('./pages/admin/AuditLogs'))
const AdminCustomFields = lazy(() => import('./pages/admin/CustomFields'))
const AdminTaskTypes = lazy(() => import('./pages/admin/TaskTypes'))
const AdminStore = lazy(() => import('./pages/admin/StoreSettings'))
const AdminSales = lazy(() => import('./pages/admin/SalesSettings'))
const AdminAccessLogs = lazy(() => import('./pages/admin/AccessLogs'))
const OidcCallback = lazy(() => import('./pages/OidcCallback'))

const { Sider } = Layout
const NARROW_NAV = '(max-width: 991px)'
const MENU_DIVIDERS = new Set(['grp-sales', 'grp-work', 'grp-admin'])

type MenuNode = { key: string; label: string; icon?: any; children?: MenuNode[] }
/** Trải phẳng menu nhiều cấp, mỗi lá mang theo đường dẫn nhóm cha (dùng cho breadcrumb và ô tìm chức năng). */
function flatten(items: MenuNode[], path: { key: string; label: string }[] = []): any[] {
  return items.flatMap((i) => i.children ? flatten(i.children, [...path, { key: i.key, label: i.label }]) : [{ ...i, path, group: path.map((x) => x.label).join(' › ') || 'Chức năng' }])
}

/** Mục Hộp thư trên menu kèm số hội thoại của tôi có tin chưa đọc và số chưa giao (tự làm mới theo sự kiện). */
function InboxMenuLabel({ label }: { label: string }) {
  const [n, setN] = useState(0)
  const load = () => { void api.get('/inbox/counts').then((r) => setN(r.data.mineUnread + r.data.unassigned)).catch(() => undefined) }
  useEffect(load, [])
  useRealtime((e) => { if (e.type.startsWith('conversation.')) load() })
  return <span>{label} {n > 0 && <Badge count={n} size="small" className="inbox-menu-badge" />}</span>
}

/** Chuông thông báo: hội thoại chờ nhân viên, việc chờ duyệt và thông báo riêng (từ workflow), tự làm mới khi có sự kiện. */
function Notifications() {
  const { me } = useAuth()
  const [d, setD] = useState<any>({})
  const [mine, setMine] = useState<{ items: any[]; unread: number }>({ items: [], unread: 0 })
  const nav = useNavigate()
  const load = () => {
    if (can(me, 'report:read')) api.get('/dashboard').then((r) => setD(r.data)).catch(() => {})
    api.get('/notifications').then((r) => setMine(r.data)).catch(() => {})
  }
  useEffect(() => { load(); const t = setInterval(load, 60000); return () => clearInterval(t) }, [])
  useRealtime((e) => { if (e.type.startsWith('agent.') || e.type.startsWith('conversation.') || e.type.startsWith('automation.')) load() })
  const items = [
    { n: d.pendingConversations, title: 'Hội thoại chờ nhân viên', link: '/inbox' },
    { n: d.pendingApprovals, title: 'Việc chờ duyệt', link: '/ai/approvals' },
    { n: d.openTasks, title: 'Công việc đang mở', link: '/tasks' },
  ].filter((x) => x.n > 0)
  const unread = (d.pendingConversations || 0) + (d.pendingApprovals || 0) + mine.unread
  const readAll = () => { if (mine.unread) api.post('/notifications/read', {}).then(load).catch(() => {}) }
  const content = (
    <div style={{ width: 340, maxHeight: '60vh', overflow: 'auto' }}>
      {items.length ? items.map((x) => (
        <div key={x.link} className="ntf-row" onClick={() => nav(x.link)}>
          <span style={{ fontSize: 13, flex: 1 }}>{x.title}</span><Badge count={x.n} color="var(--p)" />
        </div>
      )) : <div style={{ padding: '8px 4px', color: 'var(--muted)', fontSize: 13 }}>Không có việc cần xử lý</div>}
      {mine.items.length > 0 && <>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', margin: '10px 0 2px', fontWeight: 600, fontSize: 13 }}>
          Thông báo của bạn{mine.unread > 0 && <a style={{ fontWeight: 400, fontSize: 12 }} onClick={readAll}>Đánh dấu đã đọc</a>}
        </div>
        <div data-testid="my-notifications">
          {mine.items.slice(0, 10).map((x: any) => (
            <div key={x.id} className="ntf-row" style={{ cursor: x.link ? 'pointer' : 'default', background: x.read_at ? undefined : 'var(--p50)' }}
              onClick={() => { api.post('/notifications/read', { ids: [x.id] }).then(load).catch(() => {}); if (x.link) nav(x.link) }}>
              <div style={{ fontSize: 13 }}><b>{x.title}</b>{x.body && <div style={{ color: 'var(--muted)' }}>{x.body}</div>}</div>
            </div>
          ))}
        </div>
      </>}
    </div>
  )
  return (
    <Popover content={content} title="Cần xử lý" trigger="click" placement="bottomRight">
      <button className="icon-btn" aria-label="Thông báo" title="Thông báo"><Badge count={unread} size="small" offset={[2, -2]}><BellOutlined style={{ fontSize: 18, color: 'var(--nav-icon)' }} /></Badge></button>
    </Popover>
  )
}

const norm = (x: string) => x.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd')

function CommandPalette({ open, onClose, entries }: { open: boolean; onClose: () => void; entries: { key: string; label: string; group: string }[] }) {
  const [q, setQ] = useState('')
  const [idx, setIdx] = useState(0)
  const nav = useNavigate()
  const list = entries.filter((e) => norm(e.label + ' ' + e.group).includes(norm(q)))
  const go = (k: string) => { nav(k); onClose(); setQ('') }
  return (
    <Modal open={open} onCancel={onClose} footer={null} closable={false} width={600} className="cmdk" style={{ top: '12vh' }} destroyOnHidden>
      <Input autoFocus className="cmdk-inp" prefix={<SearchOutlined style={{ color: 'var(--muted)' }} />} placeholder={`Tìm trong ${entries.length} chức năng…`}
        value={q} onChange={(e) => { setQ(e.target.value); setIdx(0) }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') { setIdx((i) => Math.min(i + 1, list.length - 1)); e.preventDefault() }
          if (e.key === 'ArrowUp') { setIdx((i) => Math.max(i - 1, 0)); e.preventDefault() }
          if (e.key === 'Enter' && list[idx]) go(list[idx].key)
        }} />
      <div className="cmdk-list">
        {list.length ? list.map((e, i) => (
          <div key={e.key} className={`cmdk-i ${i === idx ? 'on' : ''}`} onClick={() => go(e.key)}>
            <RightOutlined style={{ fontSize: 11, color: 'var(--subtle)' }} />{e.label}<small>{e.group}</small>
          </div>
        )) : <div style={{ padding: 24, textAlign: 'center', color: 'var(--muted)' }}>Không tìm thấy chức năng phù hợp</div>}
      </div>
    </Modal>
  )
}

/** Menu theo quyền của vai trò (mã quyền từ @crm/auth). */
/** Tên gọi theo ngành (gói ngành): BĐS gọi sản phẩm là "Căn, lô"... */
type Labels = Partial<Record<'products' | 'deals' | 'orders' | 'contacts' | 'leads', string>>

function buildMenu(me: any, labels: Labels = {}, industry?: string): MenuNode[] {
  const has = (p: string) => can(me, p)
  const canReport = has('report:read')
  const canConverse = has('conversation:read')
  const canReadLeads = has('lead:read')
  const canReadDeals = has('deal:read')
  const canReadOrders = has('order:read')
  const canReadAgentLogs = has('agent:read_logs')

  const group = (key: string, label: string, children: MenuNode[], icon?: MenuNode['icon']): MenuNode[] =>
    children.length ? [{ key, label, icon, children }] : []

  return [
    ...group('grp-overview', 'Tổng quan', canReport ? [
      { key: '/', label: 'Dashboard' },
      { key: '/ask', icon: <QuestionCircleOutlined />, label: 'Hỏi đáp số liệu' },
    ] : [], <DashboardOutlined />),
    ...group('grp-inbox', 'Hộp thư', [
      ...(canConverse ? [
        { key: '/inbox', icon: <MessageOutlined />, label: 'Hội thoại hợp nhất' },
        { key: '/calls', icon: <PhoneOutlined />, label: 'Cuộc gọi' },
        { key: '/sms', icon: <CommentOutlined />, label: 'SMS' },
        { key: '/email', icon: <MailOutlined />, label: 'Email' },
      ] : []),
      ...(has('ticket:read') ? [{ key: '/tickets', icon: <CustomerServiceOutlined />, label: 'Ticket CSKH' }] : []),
    ], <MessageOutlined />),
    ...group('grp-customers', 'Khách hàng', has('contact:read') ? [
      { key: '/contacts', label: labels.contacts ? `Danh sách ${labels.contacts.toLowerCase()}` : 'Danh sách khách' },
      { key: '/companies', label: 'Công ty' },
      ...(has('contact:merge') ? [{ key: '/duplicates', label: 'Gộp hồ sơ trùng' }] : []),
      ...(has('privacy:handle') ? [{ key: '/privacy', label: 'Yêu cầu về dữ liệu cá nhân' }] : []),
    ] : [], <TeamOutlined />),
    ...group('grp-sales', 'Bán hàng', [
      ...group('sec-presales', 'Trước bán', [
        ...(canReadLeads ? [{ key: '/sales/leads', label: 'Lead' }] : []),
        ...(canReadDeals ? [{ key: '/sales/pipeline', label: `${labels.deals ?? 'Cơ hội'} (pipeline)` }] : []),
        // BĐS 4: bất động sản dùng phiếu tính giá thay báo giá
        ...(canReadOrders ? [industry === 'real_estate' ? { key: '/projects/price-sheets', label: 'Phiếu tính giá' } : { key: '/sales/quotes', label: 'Báo giá' }] : []),
      ]),
      ...group('sec-transactions', 'Giao dịch', canReadOrders ? [
        // BĐS 4: giao dịch căn thay đơn hàng; đơn hàng còn cho bán thứ khác
        ...(industry === 'real_estate' ? [{ key: '/projects/transactions', label: 'Giao dịch căn' }] : []),
        { key: '/orders', label: industry === 'real_estate' ? 'Đơn hàng khác' : labels.orders ?? 'Đơn hàng' },
        ...(has('payment:read') ? [{ key: '/payments', label: 'Thanh toán & công nợ' }] : []),
        ...(has('invoice:view') ? [{ key: '/invoices', label: 'Hoá đơn điện tử' }] : []),
      ] : []),
      ...group('sec-catalog', 'Danh mục & kênh bán', canReadOrders ? [
        { key: '/products', label: labels.products ? `${labels.products} & tồn kho` : 'Sản phẩm & tồn kho' },
        ...(industry === 'real_estate' ? [{ key: '/projects', label: 'Dự án & bảng hàng' }] : [{ key: '/marketplaces', label: 'Sàn TMĐT' }]),
      ] : []),
      ...(canReport && (canReadLeads || canReadDeals) ? [{ key: '/sales/reports', label: 'Báo cáo bán hàng' }] : []),
    ], <FundOutlined />),
    ...group('grp-marketing', 'Marketing', [
      ...(has('campaign:manage') ? [{ key: '/campaigns', icon: <NotificationOutlined />, label: 'Chiến dịch' }] : []),
      ...(canReport ? [{ key: '/surveys', icon: <SmileOutlined />, label: 'Khảo sát NPS' }] : []),
    ], <NotificationOutlined />),
    ...group('grp-work', 'Công việc', has('task:read') ? [
      { key: '/tasks', label: 'Danh sách công việc' },
      { key: '/calendar', icon: <CalendarOutlined />, label: 'Lịch hẹn' },
    ] : [], <CheckSquareOutlined />),
    ...group('grp-ai', 'AI & Tự động hóa', [
      ...group('sec-agents', 'AI Agent', [
        ...(canReadAgentLogs ? [
          { key: '/ai/agents', label: 'Cấu hình agent' },
          { key: '/ai/knowledge', label: 'Kho kiến thức' },
        ] : []),
        ...(has('agent:approve') ? [{ key: '/ai/approvals', label: 'Hàng chờ duyệt' }] : []),
        ...(canReadAgentLogs ? [{ key: '/ai/runs', label: 'Nhật ký và chi phí' }] : []),
      ]),
      ...group('sec-workflows', 'Workflow', has('workflow:read') ? [
        { key: '/automation', label: 'Danh sách workflow' },
        { key: '/automation/runs', label: 'Lịch sử chạy workflow' },
      ] : []),
    ], <RobotOutlined />),
    ...group('grp-admin', 'Quản trị', [
      ...group('sec-organization', 'Tổ chức', has('user:manage') ? [
        { key: '/admin/users', label: 'Người dùng' },
        { key: '/admin/roles', label: 'Vai trò & quyền' },
        { key: '/admin/branches', label: 'Chi nhánh và nhóm' },
      ] : []),
      ...group('sec-settings', 'Cài đặt', [
        ...(has('settings:manage') ? [
          { key: '/admin/store', label: 'Thông tin cửa hàng' },
          { key: '/admin/sales', label: 'Cài đặt bán hàng' },
          { key: '/admin/custom-fields', label: 'Trường tùy biến' },
          { key: '/admin/task-types', label: 'Loại việc' },
        ] : []),
        ...(has('integration:configure') ? [{ key: '/integrations', label: 'Tích hợp' }] : []),
      ]),
      ...group('sec-audit', 'Nhật ký', has('audit:read') ? [
        { key: '/admin/audit-logs', label: 'Nhật ký thao tác' },
        { key: '/admin/access-logs', label: 'Nhật ký truy cập dữ liệu' },
      ] : []),
    ], <SettingOutlined />),
  ]
}

export default function App() {
  const { me, logout } = useAuth()
  const [crumbTail, setCrumbTail] = useState<string>()
  const [apOpen, setApOpen] = useState(false)
  const [mobile, setMobile] = useState(() => window.matchMedia(NARROW_NAV).matches)
  const [navOpen, setNavOpen] = useState(false)
  const [cmdOpen, setCmdOpen] = useState(false)
  usePresenceHeartbeat(me?.kind === 'user' && can(me, 'conversation:read'))
  // Các cửa hàng của tài khoản: có từ 2 trở lên thì hiện mục chuyển cửa hàng
  const [stores, setStores] = useState<Membership[]>([])
  useEffect(() => { if (me?.kind === 'user') api.get('/auth/memberships').then((r) => setStores(r.data)).catch(() => {}) }, [me?.tenantId])
  // Gói ngành: tên gọi trên menu; tự đăng ký bật thì có mục tạo cửa hàng mới
  const [labels, setLabels] = useState<Labels>({})
  const [industry, setIndustry] = useState<string>()
  const [canSignup, setCanSignup] = useState(false)
  useEffect(() => {
    if (me?.kind !== 'user') return
    api.get('/settings/industry').then((r) => { setLabels(r.data?.labels ?? {}); setIndustry(r.data?.industry) }).catch(() => {})
    api.get('/auth/signup-enabled').then((r) => setCanSignup(!!r.data?.enabled)).catch(() => {})
  }, [me?.tenantId])
  useEffect(() => {
    const h = (e: KeyboardEvent) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setCmdOpen(true) } }
    document.addEventListener('keydown', h); return () => document.removeEventListener('keydown', h)
  }, [])
  const loc = useLocation()
  const nav = useNavigate()
  // Nhóm menu đang mở trong panel liền sidebar (null = đóng)
  const [panel, setPanel] = useState<string | null>(null)
  useEffect(() => {
    const media = window.matchMedia(NARROW_NAV)
    const onChange = () => {
      setMobile(media.matches)
      setNavOpen(false)
      setPanel(null)
    }
    media.addEventListener('change', onChange)
    return () => media.removeEventListener('change', onChange)
  }, [])
  useEffect(() => {
    if (!panel && !navOpen) return
    const h = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      if (panel) setPanel(null)
      else setNavOpen(false)
    }
    document.addEventListener('keydown', h)
    return () => document.removeEventListener('keydown', h)
  }, [panel, navOpen])
  useEffect(() => { setPanel(null); setNavOpen(false) }, [loc.pathname])
  if (!me) return <Routes><Route path="/auth/callback" element={<Suspense fallback={null}><OidcCallback /></Suspense>} /><Route path="*" element={<Login />} /></Routes>
  // Trang in (phiếu đơn, báo giá) hiện riêng, không kèm menu
  if (/^\/(orders|quotes)\/[^/]+\/print$/.test(loc.pathname)) return (
    <Suspense fallback={null}><Routes>
      <Route path="/orders/:id/print" element={<OrderPrint />} />
      <Route path="/quotes/:id/print" element={<QuotePrint />} />
    </Routes></Suspense>
  )
  const items = buildMenu(me, labels, industry)
  const flat: any[] = flatten(items)
  // Mục menu khớp dài nhất với đường dẫn hiện tại: /contacts/abc → "Khách hàng"
  const path = loc.pathname
  const cur = flat.filter((i) => i.key === path || (i.key !== '/' && path.startsWith(i.key + '/') && !flat.some((j) => j.key === path)))
    .sort((a, b) => b.key.length - a.key.length)[0]
  const selKey = cur?.key || path
  // Cấp 1 hiện trên sidebar; nhóm có cấp con mở panel liền bên phải sidebar
  const topKey = cur?.path?.[0]?.key || cur?.key || path
  const sideItems: NonNullable<React.ComponentProps<typeof Menu>['items']> = items.flatMap((i, index) => [
    ...(index > 0 && MENU_DIVIDERS.has(i.key) ? [{ type: 'divider' as const, key: `divider-${i.key}` }] : []),
    {
      key: i.key, icon: i.icon, title: i.label, 'aria-expanded': panel === i.key,
      className: panel === i.key ? 'sb-grp sb-grp-open' : 'sb-grp',
      label: <span className="sb-grp-lbl">
        <span className="sb-grp-text">
          {i.key === 'grp-inbox' && can(me, 'conversation:read') ? <InboxMenuLabel label={i.label} /> : i.label}
        </span>
        <RightOutlined className="sb-chev" />
      </span>,
    },
  ])
  const panelGroup = items.find((i) => i.key === panel)
  const closeMenu = () => { setNavOpen(false); setPanel(null) }
  const go = (k: string) => { nav(k); setPanel(null); setNavOpen(false) }
  const renderMenuLink = (item: MenuNode) => (
    <button key={item.key} className={`sb-link sb-link-top ${item.key === selKey ? 'on' : ''}`}
      aria-current={item.key === selKey ? 'page' : undefined} onClick={() => go(item.key)}>{item.icon}{item.label}</button>
  )
  const initials = me.full_name.split(' ').filter((w) => /^\p{L}/u.test(w)).slice(-2).map((w) => w[0]).join('').toUpperCase()
  const home = flat[0]?.key ?? '/'
  return (
    <>
      <header className="topbar">
        {mobile && <button className="icon-btn nav-toggle" aria-label={navOpen ? 'Đóng menu' : 'Mở menu'} aria-controls="primary-navigation"
          aria-expanded={navOpen} onClick={() => { if (navOpen) closeMenu(); else setNavOpen(true) }}><MenuOutlined style={{ fontSize: 18 }} /></button>}
        <div className="brand" onClick={() => nav(home)}>
          <span className="logo-mark">CRM</span>
          <span className="brand-text"><b>Agentic CRM</b><span>{me.tenant?.name ?? 'Bán hàng & chăm sóc khách hàng'}</span></span>
        </div>
        <button className="search" onClick={() => setCmdOpen(true)} aria-label="Tìm chức năng">
          <SearchOutlined /><span className="lbl">Tìm chức năng…</span><span className="kbd">Ctrl K</span>
        </button>
        <div className="spacer" />
        <ThemeToggle />
        <Notifications />
        <Dropdown trigger={['click']} placement="bottomRight" menu={{ items: [
          { key: 'h', type: 'group', label: 'Tài khoản', children: [
            { key: 'ap', icon: <BgColorsOutlined />, label: 'Giao diện (sáng, tối, tùy chỉnh)', onClick: () => setApOpen(true) },
          ] },
          ...(stores.length > 1 ? [{ key: 'st', type: 'group' as const, label: 'Cửa hàng', children: stores.map((m) => ({
            key: `st_${m.tenantId}`, label: m.tenantName,
            icon: m.tenantId === me.tenantId ? <CheckOutlined style={{ color: 'var(--p)' }} /> : <SwapOutlined />,
            // Đổi cửa hàng: nhớ lựa chọn rồi tải lại từ trang chủ để không còn dữ liệu của cửa hàng cũ
            onClick: () => { if (m.tenantId !== me.tenantId) { switchTenant(m.tenantId); window.location.href = '/' } },
          })) }] : []),
          ...(canSignup ? [{ key: 'newstore', icon: <ShopOutlined />, label: 'Tạo cửa hàng mới', onClick: () => nav('/new-store') }] : []),
          { key: 'nf', type: 'group', label: 'Định dạng số', children: ([['vi', '1.234.567,89 (phẩy thập phân)'], ['en', '1,234,567.89 (chấm thập phân)']] as const).map(([k, l]) => ({
            key: `nf_${k}`, icon: getNumFmt() === k ? <CheckOutlined style={{ color: 'var(--p)' }} /> : <span style={{ display: 'inline-block', width: 14 }} />, label: l,
            onClick: () => { if (getNumFmt() !== k) { setNumFmt(k); window.location.reload() } },
          })) },
          { type: 'divider' },
          { key: 'logout', icon: <LogoutOutlined />, label: 'Đăng xuất', danger: true, onClick: logout },
        ] }}>
          <div className="profile">
            <span className="av">{initials || 'U'}</span>
            <span className="pname"><b>{me.full_name}</b><small>{me.role_name ?? ROLE_LABEL[me.role] ?? me.role}{me.branch ? ` · ${me.branch.name}` : ''}</small></span>
            <DownOutlined style={{ fontSize: 11, color: 'var(--subtle)' }} />
          </div>
        </Dropdown>
        {apOpen && <Suspense fallback={null}><AppearanceModal open={apOpen} onClose={() => setApOpen(false)} /></Suspense>}
        <CommandPalette open={cmdOpen} onClose={() => setCmdOpen(false)} entries={flat.map((f) => ({ key: f.key, label: f.label, group: f.group }))} />
      </header>
      {mobile && navOpen && <div className="sb-backdrop" onClick={closeMenu} />}
      <Sider id="primary-navigation" className={`sidebar${navOpen ? ' sidebar-open' : ''}`} width="var(--sb)" theme="light" trigger={null}
        inert={mobile && !!panelGroup}>
        <div className="sb-scroll">
          <Menu mode="inline" inlineIndent={16} selectedKeys={[topKey]} items={sideItems}
            onClick={({ key }) => setPanel((current) => current === key ? null : key)} />
        </div>
        <div className="sb-foot" title={`Bản ${APP_VERSION}${RELEASE ? ` (${RELEASE.slice(0, 7)})` : ''}`}>
          <InfoCircleOutlined /> Agentic CRM · v{APP_VERSION}
          {ENV_BADGE && <span style={{ marginLeft: 6, padding: '0 6px', borderRadius: 4, fontSize: 11, fontWeight: 600, color: '#fff', background: ENV_BADGE.color }}>{ENV_BADGE.label}</span>}
        </div>
      </Sider>
      {panelGroup && (!mobile || navOpen) && (
        <aside className="sb-panel" aria-label={panelGroup.label}>
          <div className="sb-panel-head">
            {mobile && <button className="icon-btn" aria-label="Quay lại" onClick={() => setPanel(null)}><LeftOutlined /></button>}
            <span className="sb-panel-ic">{panelGroup.icon}</span><b>{panelGroup.label}</b>
            {!mobile && <button className="icon-btn" aria-label="Đóng" title="Đóng (Esc)" onClick={() => setPanel(null)}><CloseOutlined style={{ fontSize: 13 }} /></button>}
          </div>
          <div className="sb-panel-body">
            {panelGroup.children?.map((item) => item.children ? (
              <div key={item.key} className="sb-sec">
                <div className="sb-sec-t">{item.label}</div>
                {item.children.map(renderMenuLink)}
              </div>
            ) : renderMenuLink(item))}
          </div>
        </aside>
      )}
      <CrumbCtx.Provider value={setCrumbTail}>
        <main className={panelGroup ? 'main main-panel-open' : 'main'}>
          <SampleBanner />
          <NamePrompt />
          {cur && cur.key !== '/' && (
            <div className="crumb"><a onClick={() => nav(home)}><HomeOutlined /> Trang chủ</a><RightOutlined style={{ fontSize: 9 }} />
              {cur.path.map((g: any) => <span key={g.key} style={{ display: 'contents' }}><span>{g.label}</span><RightOutlined style={{ fontSize: 9 }} /></span>)}
              {crumbTail && cur.key !== loc.pathname
                ? <><a onClick={() => nav(cur.key)}>{cur.label}</a><RightOutlined style={{ fontSize: 9 }} /><span style={{ color: 'var(--text)' }}>{crumbTail}</span></>
                : <span style={{ color: 'var(--text)' }}>{cur.label}</span>}</div>
          )}
          <Suspense fallback={<div style={{ padding: 60, textAlign: 'center' }}><Spin /></div>}>
            <Routes>
              <Route path="/" element={can(me, 'report:read') ? <Overview /> : <Navigate replace to={home === '/' ? '/inbox' : home} />} />
              <Route path="/inbox" element={<RequirePerm any={['conversation:read']}><Inbox /></RequirePerm>} />
              <Route path="/inbox/settings" element={<RequirePerm any={['conversation:read']}><InboxSettings /></RequirePerm>} />
              <Route path="/inbox/report" element={<RequirePerm any={['conversation:read']}><InboxReport /></RequirePerm>} />
              <Route path="/new-store" element={<NewStore />} />
              <Route path="/contacts" element={<RequirePerm any={['contact:read']}><Contacts /></RequirePerm>} />
              <Route path="/contacts/:id" element={<RequirePerm any={['contact:read']}><ContactDetail /></RequirePerm>} />
              <Route path="/companies" element={<RequirePerm any={['contact:read']}><Companies /></RequirePerm>} />
              <Route path="/companies/:id" element={<RequirePerm any={['contact:read']}><CompanyDetail /></RequirePerm>} />
              <Route path="/duplicates" element={<RequirePerm any={['contact:merge']}><Duplicates /></RequirePerm>} />
              <Route path="/privacy" element={<RequirePerm any={['privacy:handle']}><Privacy /></RequirePerm>} />
              <Route path="/sales/leads" element={<RequirePerm any={['lead:read']}><Leads /></RequirePerm>} />
              <Route path="/sales/pipeline" element={<RequirePerm any={['deal:read']}><Pipeline /></RequirePerm>} />
              <Route path="/sales/reports" element={<RequirePerm any={['report:read']}><SalesReports /></RequirePerm>} />
              <Route path="/orders" element={<RequirePerm any={['order:read']}><Orders /></RequirePerm>} />
              <Route path="/sales/quotes" element={<RequirePerm any={['order:read']}><Quotes /></RequirePerm>} />
              <Route path="/marketplaces" element={<RequirePerm any={['order:read']}><Marketplaces /></RequirePerm>} />
              <Route path="/payments" element={<RequirePerm any={['payment:read']}><Payments /></RequirePerm>} />
              <Route path="/invoices" element={<RequirePerm any={['invoice:view']}><Invoices /></RequirePerm>} />
              <Route path="/projects" element={<RequirePerm any={['order:read']}><Projects /></RequirePerm>} />
              <Route path="/projects/transactions" element={<RequirePerm any={['order:read']}><Transactions /></RequirePerm>} />
              <Route path="/projects/price-sheets" element={<RequirePerm any={['order:read']}><PriceSheets /></RequirePerm>} />
              <Route path="/projects/:id" element={<RequirePerm any={['order:read']}><ProjectDetail /></RequirePerm>} />
              <Route path="/products" element={<RequirePerm any={['order:read']}><Products /></RequirePerm>} />
              <Route path="/tickets" element={<RequirePerm any={['ticket:read']}><Tickets /></RequirePerm>} />
              <Route path="/ask" element={<RequirePerm any={['report:read']}><Ask /></RequirePerm>} />
              <Route path="/tasks" element={<RequirePerm any={['task:read']}><Tasks /></RequirePerm>} />
              <Route path="/tasks/report" element={<RequirePerm any={['task:read']}><TaskReport /></RequirePerm>} />
              <Route path="/calendar" element={<RequirePerm any={['task:read']}><CalendarPage /></RequirePerm>} />
              <Route path="/calls" element={<RequirePerm any={['conversation:read']}><CallsPage /></RequirePerm>} />
              <Route path="/sms" element={<RequirePerm any={['conversation:read']}><SmsPage /></RequirePerm>} />
              <Route path="/email" element={<RequirePerm any={['conversation:read']}><EmailPage /></RequirePerm>} />
              <Route path="/ai" element={<Navigate replace to="/ai/agents" />} />
              <Route path="/ai/agents" element={<RequirePerm any={['agent:read_logs']}><Agents /></RequirePerm>} />
              <Route path="/ai/approvals" element={<RequirePerm any={['agent:approve']}><Approvals /></RequirePerm>} />
              <Route path="/ai/knowledge" element={<RequirePerm any={['agent:read_logs']}><Knowledge /></RequirePerm>} />
              <Route path="/campaigns" element={<RequirePerm any={['campaign:manage']}><Campaigns /></RequirePerm>} />
              <Route path="/surveys" element={<RequirePerm any={['report:read']}><Surveys /></RequirePerm>} />
              <Route path="/ai/runs" element={<RequirePerm any={['agent:read_logs']}><Runs /></RequirePerm>} />
              <Route path="/integrations" element={<RequirePerm any={['integration:configure']}><Integrations /></RequirePerm>} />
              <Route path="/automation" element={<RequirePerm any={['workflow:read']}><Workflows /></RequirePerm>} />
              <Route path="/automation/workflows" element={<Navigate replace to={{ pathname: '/automation', search: loc.search, hash: loc.hash }} />} />
              <Route path="/automation/runs" element={<RequirePerm any={['workflow:read']}><WorkflowRuns /></RequirePerm>} />
              <Route path="/automation/runs/:id" element={<RequirePerm any={['workflow:read']}><WorkflowRunDetail /></RequirePerm>} />
              <Route path="/automation/:id" element={<RequirePerm any={['workflow:read']}><WorkflowBuilder /></RequirePerm>} />
              <Route path="/admin" element={<Navigate replace to="/admin/users" />} />
              <Route path="/admin/users" element={<RequirePerm any={['user:manage']}><AdminUsers /></RequirePerm>} />
              <Route path="/admin/roles" element={<RequirePerm any={['user:manage']}><AdminRoles /></RequirePerm>} />
              <Route path="/admin/branches" element={<RequirePerm any={['user:manage']}><AdminBranches /></RequirePerm>} />
              <Route path="/admin/store" element={<RequirePerm any={['settings:manage']}><AdminStore /></RequirePerm>} />
              <Route path="/admin/sales" element={<RequirePerm any={['settings:manage']}><AdminSales /></RequirePerm>} />
              <Route path="/admin/custom-fields" element={<RequirePerm any={['settings:manage']}><AdminCustomFields /></RequirePerm>} />
              <Route path="/admin/task-types" element={<RequirePerm any={['settings:manage']}><AdminTaskTypes /></RequirePerm>} />
              <Route path="/admin/audit-logs" element={<RequirePerm any={['audit:read']}><AdminAuditLogs /></RequirePerm>} />
              <Route path="/admin/access-logs" element={<RequirePerm any={['audit:read']}><AdminAccessLogs /></RequirePerm>} />
              <Route path="/login" element={<Navigate to={home} />} />
              <Route path="*" element={<Navigate to={home} />} />
            </Routes>
          </Suspense>
          {can(me, 'conversation:read') && <Suspense fallback={null}><CallPopup /></Suspense>}
        </main>
      </CrumbCtx.Provider>
    </>
  )
}
