import { useState } from 'react'
import { Alert, Button, Card, Form, Input, Modal, Segmented, Select, Space, Statistic, Switch, Tag } from 'antd'
import { EditOutlined, PlusOutlined, SettingOutlined } from '@ant-design/icons'
import { Link, useSearchParams } from 'react-router-dom'
import dayjs from 'dayjs'
import { api, call } from '../api'
import { can, useAuth } from '../auth'
import { PageTitle } from '../components/common'
import { GridTable } from '../components/GridTable'
import { ListPage, useServerList, type ListColumn } from '../templates'
import { dt, StatusTag } from '../format'
import { useLoad } from '../useLoad'
import { SendSmsDrawer, SMS_PURPOSE, SMS_STATUS, type Sms, type SmsTemplate } from './sms/shared'

type Setup = { adapter: string; adapterName: string; mock: boolean; brandname: string | null }

/** M16: nhật ký tin SMS và mẫu tin brandname. */
export default function SmsPage() {
  const [sp, setSp] = useSearchParams()
  const view = sp.get('view') === 'templates' ? 'templates' : 'log'
  const switcher = <Segmented value={view} onChange={(v) => setSp(v === 'templates' ? { view: 'templates' } : {}, { replace: true })}
    options={[{ value: 'log', label: 'Tin đã gửi' }, { value: 'templates', label: 'Mẫu tin' }]} />
  return view === 'log' ? <SmsLog switcher={switcher} /> : <Templates switcher={switcher} />
}

function SmsLog({ switcher }: { switcher: React.ReactNode }) {
  const { me } = useAuth()
  const setup = useLoad<Setup>('/sms/setup')
  const month = dayjs().startOf('month')
  const stats = useLoad<Record<string, { messages: number; segments: number }>>('/sms/stats', { from: month.toISOString(), to: month.add(1, 'month').toISOString() })
  const list = useServerList<Sms>('/sms', { filters: ['status', 'purpose'] })
  const [sending, setSending] = useState(false)
  const [phone, setPhone] = useState('')
  const p = list.params
  const s = setup.data
  const sent = Object.entries(stats.data ?? {}).filter(([k]) => ['sent', 'delivered', 'queued'].includes(k)).reduce((a, [, v]) => ({ m: a.m + v.messages, s: a.s + v.segments }), { m: 0, s: 0 })
  const columns: ListColumn<Sms>[] = [
    { key: 'created_at', title: 'Thời gian', dataIndex: 'created_at', width: 150, sortable: true, render: dt },
    { key: 'to', title: 'Người nhận', width: 200, render: (_, m) => m.contact_id ? <Link to={`/contacts/${m.contact_id}`}>{m.contact_name}</Link> : m.to_phone },
    { key: 'text', title: 'Nội dung', render: (_, m) => <><div>{m.text}</div>{m.template_name && <small style={{ color: 'var(--muted)' }}>Mẫu: {m.template_name}</small>}</> },
    { key: 'purpose', title: 'Loại', width: 100, render: (_, m) => <StatusTag map={SMS_PURPOSE} value={m.purpose} /> },
    { key: 'segments', title: 'Phần', dataIndex: 'segments', width: 70, sortable: true },
    { key: 'status', title: 'Trạng thái', width: 220, render: (_, m) => <><StatusTag map={SMS_STATUS} value={m.status} />{m.error && <div><small style={{ color: 'var(--muted)' }}>{m.error}</small></div>}</> },
    { key: 'by', title: 'Người gửi', width: 140, render: (_, m) => m.created_by_name ?? (m.source === 'agent' ? 'AI' : m.source === 'workflow' ? 'Workflow' : 'Hệ thống') },
  ]
  return <>
    <ListPage<Sms> title="SMS" sub={s ? `Nhà cung cấp: ${s.adapterName}${s.brandname ? ` · brandname ${s.brandname}` : ''}` : undefined} gridKey="sms" list={list} columns={columns}
      searchPlaceholder="Tìm theo SĐT, tên khách, nội dung"
      actions={<>
        {can(me, 'integration:configure') && <Link to="/integrations?view=advanced"><Button icon={<SettingOutlined />}>Nối nhà cung cấp SMS</Button></Link>}
      </>}
      filters={<>
        {switcher}
        <Select style={{ width: 130 }} allowClear placeholder="Trạng thái" value={p.status} onChange={(v) => list.set({ status: v })}
          options={Object.entries(SMS_STATUS).map(([value, [label]]) => ({ value, label }))} />
        <Select style={{ width: 120 }} allowClear placeholder="Loại tin" value={p.purpose} onChange={(v) => list.set({ purpose: v })}
          options={Object.entries(SMS_PURPOSE).map(([value, [label]]) => ({ value, label }))} />
      </>}
      above={<>
        {s?.mock && <Alert type="info" showIcon style={{ marginBottom: 12 }} title="SMS đang chạy giả lập: tin được ghi nhận nhưng không gửi ra ngoài. Nối nhà cung cấp SMS brandname ở trang Tích hợp." />}
        <Space wrap style={{ marginBottom: 12 }} size={16}>
          <Card size="small"><Space size={24}>
            <Statistic title="Tin tháng này" value={sent.m} />
            <Statistic title="Phần tin (tính phí)" value={sent.s} />
            <Statistic title="Lỗi" value={stats.data?.failed?.messages ?? 0} />
          </Space></Card>
          {can(me, 'conversation:reply') && <Card size="small"><div style={{ marginBottom: 6, color: 'var(--muted)' }}>Gửi tới số bất kỳ</div>
            <Space.Compact><Input aria-label="Số nhận SMS" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="Số điện thoại" maxLength={20} style={{ width: 170 }} />
              <Button type="primary" disabled={phone.trim().length < 8} onClick={() => setSending(true)}>Soạn tin</Button></Space.Compact>
          </Card>}
        </Space>
      </>} />
    <SendSmsDrawer open={sending} phone={phone.trim()} onClose={() => setSending(false)} onDone={() => { setSending(false); setPhone(''); void list.reload(); void stats.reload() }} />
  </>
}

function Templates({ switcher }: { switcher: React.ReactNode }) {
  const { me } = useAuth()
  const { data, loading, reload } = useLoad<SmsTemplate[]>('/sms/templates', { all: 'true' })
  const [edit, setEdit] = useState<SmsTemplate | 'new' | null>(null)
  const manage = can(me, 'settings:manage')
  return <>
    <PageTitle title="SMS" extra={<>{switcher}{manage && <Button type="primary" icon={<PlusOutlined />} onClick={() => setEdit('new')}>Thêm mẫu</Button>}</>} />
    <Alert type="info" showIcon style={{ marginBottom: 12 }} title="Dùng {ten_tham_so} trong nội dung. {shop} và {name} tự điền tên cửa hàng, tên khách. Mẫu brandname thường phải đăng ký với nhà mạng trước khi gửi." />
    <GridTable gridKey="sms-templates" rowKey="id" size="small" loading={loading} dataSource={data} pagination={false}
      columns={[
        { key: 'name', title: 'Tên mẫu', width: 200, render: (_, t: SmsTemplate) => <><b>{t.name}</b><div><small style={{ color: 'var(--muted)' }}>{t.code}</small></div></> },
        { key: 'body', title: 'Nội dung', dataIndex: 'body' },
        { key: 'purpose', title: 'Loại', width: 110, render: (_, t: SmsTemplate) => <StatusTag map={SMS_PURPOSE} value={t.purpose} /> },
        { key: 'seg', title: 'Phần', width: 70, render: (_, t: SmsTemplate) => t.segments },
        { key: 'opt', title: '', width: 160, render: (_, t: SmsTemplate) => <Space size={4}>{t.unicode && <Tag>Có dấu</Tag>}{!t.active && <Tag>Tắt</Tag>}</Space> },
        ...(manage ? [{ key: 'act', width: 60, render: (_: unknown, t: SmsTemplate) => <Button size="small" aria-label={`Sửa ${t.name}`} icon={<EditOutlined />} onClick={() => setEdit(t)} /> }] : []),
      ]} />
    {edit && <TemplateModal t={edit === 'new' ? null : edit} onClose={() => setEdit(null)} onDone={() => { setEdit(null); void reload() }} />}
  </>
}

function TemplateModal({ t, onClose, onDone }: { t: SmsTemplate | null; onClose: () => void; onDone: () => void }) {
  const [form] = Form.useForm()
  const [busy, setBusy] = useState(false)
  const save = async () => {
    let v
    try { v = await form.validateFields() } catch { return }
    setBusy(true)
    const body = { name: v.name, body: v.body, purpose: v.purpose, unicode: !!v.unicode, providerTemplateId: v.providerTemplateId || null, active: v.active !== false }
    const r = await call(t ? api.patch(`/sms/templates/${t.id}`, body) : api.post('/sms/templates', { ...body, code: v.code }), 'Đã lưu mẫu tin')
    setBusy(false)
    if (r) onDone()
  }
  return (
    <Modal open onCancel={onClose} onOk={save} okText="Lưu" confirmLoading={busy} title={t ? `Sửa mẫu: ${t.name}` : 'Thêm mẫu SMS'} destroyOnHidden>
      <Form form={form} layout="vertical" initialValues={t ? { ...t, providerTemplateId: t.provider_template_id } : { purpose: 'transactional', unicode: false, active: true }}>
        {!t && <Form.Item name="code" label="Mã mẫu" rules={[{ required: true, pattern: /^[a-z][a-z0-9_]{0,39}$/, message: 'Chữ thường không dấu, số, gạch dưới' }]}><Input placeholder="vd: chuc_mung_sinh_nhat" /></Form.Item>}
        <Form.Item name="name" label="Tên mẫu" rules={[{ required: true, message: 'Nhập tên mẫu' }]}><Input maxLength={80} /></Form.Item>
        <Form.Item name="body" label="Nội dung" rules={[{ required: true, message: 'Nhập nội dung' }]}><Input.TextArea rows={4} maxLength={1000} showCount /></Form.Item>
        <Form.Item name="purpose" label="Loại tin"><Select options={Object.entries(SMS_PURPOSE).map(([value, [label]]) => ({ value, label }))} /></Form.Item>
        <Form.Item name="providerTemplateId" label="Mã mẫu đã đăng ký với nhà mạng (nếu có)"><Input maxLength={80} /></Form.Item>
        <Space size={24}>
          <Form.Item name="unicode" label="Gửi có dấu (70 ký tự/tin)" valuePropName="checked"><Switch /></Form.Item>
          <Form.Item name="active" label="Đang dùng" valuePropName="checked"><Switch /></Form.Item>
        </Space>
      </Form>
    </Modal>
  )
}
