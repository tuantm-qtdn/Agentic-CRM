import { useState } from 'react'
import { Alert, Button, Card, Form, Input, Modal, Segmented, Select, Space, Statistic, Switch, Tag } from 'antd'
import { CheckCircleFilled, CloseCircleFilled, EditOutlined, PlusOutlined, SettingOutlined } from '@ant-design/icons'
import { Link, useSearchParams } from 'react-router-dom'
import dayjs from 'dayjs'
import { api, call } from '../api'
import { can, useAuth } from '../auth'
import { PageTitle } from '../components/common'
import { GridTable } from '../components/GridTable'
import { ListPage, useServerList, type ListColumn } from '../templates'
import { dt, StatusTag } from '../format'
import { useLoad } from '../useLoad'
import { EMAIL_PURPOSE, EMAIL_STATUS, EmailStatus, EmailViewDrawer, SendEmailDrawer, type Email, type EmailTemplate } from './email/shared'

type Setup = { adapter: string; adapterName: string; mock: boolean; from: string | null; domain: string | null }
type Stats = { sent: number; delivered: number; bounced: number; failed: number; opened: number; clicked: number; openRate: number; clickRate: number; bounceRate: number }
type Check = { domain: string; spf: { ok: boolean; record: string | null; note: string }; dkim: { ok: boolean; selector: string; note: string }; dmarc: { ok: boolean; record: string | null; note: string } }

/** M17: nhật ký email gửi khách, mẫu email, kiểm tra tên miền gửi. */
export default function EmailPage() {
  const [sp, setSp] = useSearchParams()
  const view = sp.get('view') === 'templates' ? 'templates' : 'log'
  const switcher = <Segmented value={view} onChange={(v) => setSp(v === 'templates' ? { view: 'templates' } : {}, { replace: true })}
    options={[{ value: 'log', label: 'Email đã gửi' }, { value: 'templates', label: 'Mẫu email' }]} />
  return view === 'log' ? <EmailLog switcher={switcher} /> : <Templates switcher={switcher} />
}

function EmailLog({ switcher }: { switcher: React.ReactNode }) {
  const { me } = useAuth()
  const setup = useLoad<Setup>('/email/setup')
  const month = dayjs().startOf('month')
  const stats = useLoad<Stats>('/email/stats', { from: month.toISOString(), to: month.add(1, 'month').toISOString() })
  const list = useServerList<Email>('/email', { filters: ['status', 'purpose', 'opened'] })
  const [open, setOpen] = useState<string | null>(null)
  const [to, setTo] = useState('')
  const [sending, setSending] = useState(false)
  const [checking, setChecking] = useState(false)
  const p = list.params
  const s = setup.data
  const st = stats.data
  const columns: ListColumn<Email>[] = [
    { key: 'created_at', title: 'Thời gian', dataIndex: 'created_at', width: 150, sortable: true, render: dt },
    { key: 'to', title: 'Người nhận', width: 220, render: (_, m) => m.contact_id ? <Link to={`/contacts/${m.contact_id}`} onClick={(e) => e.stopPropagation()}>{m.contact_name}</Link> : m.to_email },
    { key: 'subject', title: 'Tiêu đề', render: (_, m) => <><div>{m.subject}</div>{m.template_name && <small style={{ color: 'var(--muted)' }}>Mẫu: {m.template_name}</small>}</> },
    { key: 'purpose', title: 'Loại', width: 100, render: (_, m) => <StatusTag map={EMAIL_PURPOSE} value={m.purpose} /> },
    { key: 'status', title: 'Trạng thái', width: 230, render: (_, m) => <EmailStatus m={m} /> },
    { key: 'by', title: 'Người gửi', width: 140, render: (_, m) => m.created_by_name ?? (m.source === 'agent' ? 'AI' : m.source === 'workflow' ? 'Workflow' : 'Hệ thống') },
  ]
  return <>
    <ListPage<Email> title="Email" sub={s ? `Gửi qua: ${s.adapterName}${s.from ? ` · từ ${s.from}` : ''}` : undefined} gridKey="emails" list={list} columns={columns}
      toolbarBelowTitle toolbarClassName="email-toolbar" titleExtra={switcher} searchWidth={180} searchPlaceholder="Tìm theo email, tên khách, tiêu đề" onRowClick={(m) => setOpen(m.id)}
      actions={<>
        {can(me, 'integration:configure') && <Button onClick={() => setChecking(true)}>Kiểm tra tên miền gửi</Button>}
        {can(me, 'integration:configure') && <Link to="/integrations?view=advanced"><Button icon={<SettingOutlined />}>Nối dịch vụ email</Button></Link>}
      </>}
      filters={<>
        <Select style={{ width: 114 }} allowClear placeholder="Trạng thái" value={p.status} onChange={(v) => list.set({ status: v })}
          options={Object.entries(EMAIL_STATUS).map(([value, [label]]) => ({ value, label }))} />
        <Select style={{ width: 92 }} allowClear placeholder="Loại" value={p.purpose} onChange={(v) => list.set({ purpose: v })}
          options={Object.entries(EMAIL_PURPOSE).map(([value, [label]]) => ({ value, label }))} />
        <Select style={{ width: 106 }} allowClear placeholder="Đã mở?" value={p.opened} onChange={(v) => list.set({ opened: v })}
          options={[{ value: 'true', label: 'Đã mở' }, { value: 'false', label: 'Chưa mở' }]} />
      </>}
      above={<>
        {s?.mock && <Alert type="info" showIcon style={{ marginBottom: 12 }} title="Email đang chạy giả lập: email được ghi nhận nhưng không gửi ra ngoài. Nối máy chủ SMTP hoặc dịch vụ gửi email ở trang Tích hợp." />}
        <Space wrap style={{ marginBottom: 12 }} size={16}>
          <Card size="small"><Space size={24}>
            <Statistic title="Đã gửi tháng này" value={st?.sent ?? 0} />
            <Statistic title="Tỉ lệ mở" value={st?.openRate ?? 0} suffix="%" />
            <Statistic title="Tỉ lệ bấm link" value={st?.clickRate ?? 0} suffix="%" />
            <Statistic title="Bị trả lại" value={st?.bounceRate ?? 0} suffix="%" />
          </Space></Card>
          {can(me, 'conversation:reply') && <Card size="small"><div style={{ marginBottom: 6, color: 'var(--muted)' }}>Gửi tới email bất kỳ</div>
            <Space.Compact><Input aria-label="Email nhận" value={to} onChange={(e) => setTo(e.target.value)} placeholder="ten@vidu.vn" maxLength={200} style={{ width: 220 }} />
              <Button type="primary" disabled={!/^\S+@\S+\.\S+$/.test(to.trim())} onClick={() => setSending(true)}>Soạn email</Button></Space.Compact>
          </Card>}
        </Space>
      </>} />
    <EmailViewDrawer id={open} onClose={() => setOpen(null)} />
    <SendEmailDrawer open={sending} email={to.trim()} onClose={() => setSending(false)} onDone={() => { setSending(false); setTo(''); void list.reload(); void stats.reload() }} />
    {checking && <DomainCheckModal initial={s?.domain ?? ''} onClose={() => setChecking(false)} />}
  </>
}

function DomainCheckModal({ initial, onClose }: { initial: string; onClose: () => void }) {
  const [domain, setDomain] = useState(initial)
  const [selector, setSelector] = useState('default')
  const [res, setRes] = useState<Check>()
  const [busy, setBusy] = useState(false)
  const run = async () => {
    setBusy(true)
    const r = await call<Check>(api.get('/email/domain-check', { params: { domain, selector } }))
    setBusy(false)
    if (r) setRes(r)
  }
  const row = (label: string, ok: boolean, note: string, record?: string | null) => (
    <div className="dns-row" key={label}>
      {ok ? <CheckCircleFilled style={{ color: 'var(--ok, #16a34a)' }} /> : <CloseCircleFilled style={{ color: 'var(--err)' }} />}
      <div><b>{label}</b>: {note}{record && <div><code style={{ fontSize: 12 }}>{record}</code></div>}</div>
    </div>
  )
  return (
    <Modal open onCancel={onClose} footer={null} title="Kiểm tra tên miền gửi email" destroyOnHidden>
      <p style={{ color: 'var(--muted)' }}>Tên miền gửi cần SPF, DKIM và DMARC để email không vào thư rác. Bản ghi lấy từ dịch vụ gửi email, thêm ở nơi quản lý DNS.</p>
      <Space.Compact style={{ width: '100%', marginBottom: 12 }}>
        <Input aria-label="Tên miền" value={domain} onChange={(e) => setDomain(e.target.value)} placeholder="shopabc.vn" />
        <Input aria-label="Selector DKIM" value={selector} onChange={(e) => setSelector(e.target.value)} style={{ width: 130 }} placeholder="default" />
        <Button type="primary" loading={busy} disabled={domain.trim().length < 3} onClick={run}>Kiểm tra</Button>
      </Space.Compact>
      {res && <>
        {row('SPF', res.spf.ok, res.spf.note, res.spf.record)}
        {row(`DKIM (${res.dkim.selector})`, res.dkim.ok, res.dkim.note)}
        {row('DMARC', res.dmarc.ok, res.dmarc.note, res.dmarc.record)}
      </>}
    </Modal>
  )
}

function Templates({ switcher }: { switcher: React.ReactNode }) {
  const { me } = useAuth()
  const { data, loading, reload } = useLoad<EmailTemplate[]>('/email/templates', { all: 'true' })
  const [edit, setEdit] = useState<EmailTemplate | 'new' | null>(null)
  const manage = can(me, 'settings:manage')
  return <>
    <PageTitle title="Email" extra={<>{switcher}{manage && <Button type="primary" icon={<PlusOutlined />} onClick={() => setEdit('new')}>Thêm mẫu</Button>}</>} />
    <Alert type="info" showIcon style={{ marginBottom: 12 }} title="Dùng {ten_tham_so} trong tiêu đề và nội dung. {shop} và {name} tự điền tên cửa hàng, tên khách. Nội dung là HTML đơn giản (<p>, <b>, <a href>)." />
    <GridTable gridKey="email-templates" rowKey="id" size="small" loading={loading} dataSource={data} pagination={false}
      columns={[
        { key: 'name', title: 'Tên mẫu', width: 200, render: (_, t: EmailTemplate) => <><b>{t.name}</b><div><small style={{ color: 'var(--muted)' }}>{t.code}</small></div></> },
        { key: 'subject', title: 'Tiêu đề', dataIndex: 'subject' },
        { key: 'purpose', title: 'Loại', width: 110, render: (_, t: EmailTemplate) => <StatusTag map={EMAIL_PURPOSE} value={t.purpose} /> },
        { key: 'opt', title: '', width: 80, render: (_, t: EmailTemplate) => !t.active && <Tag>Tắt</Tag> },
        ...(manage ? [{ key: 'act', width: 60, render: (_: unknown, t: EmailTemplate) => <Button size="small" aria-label={`Sửa ${t.name}`} icon={<EditOutlined />} onClick={() => setEdit(t)} /> }] : []),
      ]} />
    {edit && <TemplateModal t={edit === 'new' ? null : edit} onClose={() => setEdit(null)} onDone={() => { setEdit(null); void reload() }} />}
  </>
}

function TemplateModal({ t, onClose, onDone }: { t: EmailTemplate | null; onClose: () => void; onDone: () => void }) {
  const [form] = Form.useForm()
  const [busy, setBusy] = useState(false)
  const save = async () => {
    let v
    try { v = await form.validateFields() } catch { return }
    setBusy(true)
    const body = { name: v.name, subject: v.subject, body: v.body, purpose: v.purpose, active: v.active !== false }
    const r = await call(t ? api.patch(`/email/templates/${t.id}`, body) : api.post('/email/templates', { ...body, code: v.code }), 'Đã lưu mẫu email')
    setBusy(false)
    if (r) onDone()
  }
  return (
    <Modal open onCancel={onClose} onOk={save} okText="Lưu" confirmLoading={busy} title={t ? `Sửa mẫu: ${t.name}` : 'Thêm mẫu email'} width={640} destroyOnHidden>
      <Form form={form} layout="vertical" initialValues={t ?? { purpose: 'transactional', active: true }}>
        {!t && <Form.Item name="code" label="Mã mẫu" rules={[{ required: true, pattern: /^[a-z][a-z0-9_]{0,39}$/, message: 'Chữ thường không dấu, số, gạch dưới' }]}><Input placeholder="vd: chao_mung" /></Form.Item>}
        <Form.Item name="name" label="Tên mẫu" rules={[{ required: true, message: 'Nhập tên mẫu' }]}><Input maxLength={80} /></Form.Item>
        <Form.Item name="subject" label="Tiêu đề" rules={[{ required: true, message: 'Nhập tiêu đề' }]}><Input maxLength={200} /></Form.Item>
        <Form.Item name="body" label="Nội dung (HTML)" rules={[{ required: true, message: 'Nhập nội dung' }]}><Input.TextArea rows={8} maxLength={50000} /></Form.Item>
        <Space size={24}>
          <Form.Item name="purpose" label="Loại"><Select style={{ width: 160 }} options={Object.entries(EMAIL_PURPOSE).map(([value, [label]]) => ({ value, label }))} /></Form.Item>
          <Form.Item name="active" label="Đang dùng" valuePropName="checked"><Switch /></Form.Item>
        </Space>
      </Form>
    </Modal>
  )
}
