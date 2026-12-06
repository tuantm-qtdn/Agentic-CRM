import { useEffect, useState } from 'react'
import { Alert, Button, Card, Descriptions, Drawer, Form, Input, InputNumber, Modal, Segmented, Select, Space, Statistic, Switch, Table, Tabs, Tag, Timeline, Tooltip, Typography } from 'antd'
import { CheckOutlined, PlusOutlined, RobotOutlined, SettingOutlined } from '@ant-design/icons'
import { Link, useSearchParams } from 'react-router-dom'
import dayjs from 'dayjs'
import { api, call } from '../api'
import { can, useAuth } from '../auth'
import { PageTitle } from '../components/common'
import { GridTable } from '../components/GridTable'
import { dt, num, ORDER_STATUS, StatusTag, TASK_PRIORITY, vnd } from '../format'
import { ContactSelect } from '../templates/ContactSelect'
import { useLoad } from '../useLoad'
import type { People } from './tasks/shared'
import { CustomFieldsCard } from '../data/customFields'
import { CreateCustomInputs, customForCreate } from '../data/customFields'

type Sla = { firstResponse: 'met' | 'breached' | 'pending'; resolve: 'met' | 'breached' | 'pending'; overall: 'met' | 'breached' | 'at_risk' | 'ok'; nextDue: string | null }
type Triage = { by: 'rules' | 'ai'; kind: string; priority: string; category: string | null; reasons: string[]; summary?: string; suggestedReply?: string }
type Ticket = {
  id: string; code: string; subject: string; description: string | null; kind: string; category: string | null; priority: string; status: string; channel: string
  contact_id: string; contact_name: string; order_id: string | null; order_code: string | null; conversation_id: string | null; assignee_id: string | null; assignee_name: string | null
  first_response_due: string | null; resolve_due: string | null; first_responded_at: string | null; resolved_at: string | null; closed_at: string | null
  resolution: string | null; resolution_kind: string | null; refund_vnd: string | null; triage: Triage | null; created_at: string; slaState: Sla
}
type Detail = Ticket & { custom?: Record<string, unknown>;
  events: { id: string; kind: string; body: string | null; actor_type: string; actor_name: string | null; created_at: string }[]
  order: { id: string; code: string; status: string; total_vnd: string; paid_vnd: string } | null
}
type Settings = { sla: Record<string, { firstResponse: number; resolve: number }>; autoAssign: boolean; autoClassify: boolean }

export const TICKET_STATUS: Record<string, [string, string]> = {
  new: ['Mới', 'blue'], open: ['Đang xử lý', 'processing'], pending: ['Chờ khách', 'gold'], resolved: ['Đã xử lý', 'success'], closed: ['Đã đóng', 'default'],
}
export const TICKET_KIND: Record<string, string> = {
  complaint: 'Khiếu nại', return: 'Trả hàng', exchange: 'Đổi hàng', refund: 'Hoàn tiền', warranty: 'Bảo hành', question: 'Hỏi đáp', other: 'Khác',
}
const RESOLUTION: Record<string, string> = {
  refund: 'Hoàn tiền', exchange: 'Đổi hàng', return: 'Nhận trả hàng', repair: 'Sửa chữa, bảo hành', explain: 'Giải thích cho khách', compensate: 'Tặng bù, voucher', other: 'Khác',
}
const SLA_TAG: Record<string, [string, string]> = { breached: ['Trễ hạn', 'red'], at_risk: ['Sắp trễ', 'orange'], ok: ['Trong hạn', 'default'], met: ['Đạt SLA', 'green'] }
const opts = (m: Record<string, string>) => Object.entries(m).map(([value, label]) => ({ value, label }))
const tagOpts = (m: Record<string, [string, string]>) => Object.entries(m).map(([value, [label]]) => ({ value, label }))
const minutesText = (m: number) => (m % 1440 === 0 ? `${m / 1440} ngày` : m % 60 === 0 ? `${m / 60} giờ` : `${m} phút`)

function SlaTag({ s }: { s: Sla }) {
  const [label, color] = SLA_TAG[s.overall] ?? ['', 'default']
  const due = s.nextDue && s.overall !== 'met' ? `Hạn ${s.firstResponse === 'pending' ? 'phản hồi' : 'xử lý'}: ${dt(s.nextDue)}` : undefined
  return <Tooltip title={due}><Tag color={color} className={`sla-${s.overall}`}>{label}{s.overall !== 'met' && s.nextDue ? ` · ${dayjs(s.nextDue).format('DD/MM HH:mm')}` : ''}</Tag></Tooltip>
}

/** M11 Ticket CSKH: khiếu nại, đổi trả, hoàn tiền, bảo hành; theo dõi SLA; AI (A6) gợi ý phân loại và câu trả lời. */
export default function Tickets() {
  const { me } = useAuth()
  const [sp, setSp] = useSearchParams()
  const [tab, setTab] = useState('list')
  const [f, setF] = useState<{ status: string; assignee?: string; kind?: string; sla?: string; q?: string }>({ status: 'active' })
  const { data, loading, reload } = useLoad<{ items: Ticket[]; total: number }>('/tickets', { ...f, pageSize: 100 })
  const [creating, setCreating] = useState(false)
  const [settings, setSettings] = useState(false)
  const open = sp.get('open') ?? undefined
  const setOpen = (id?: string) => { const n = new URLSearchParams(sp); if (id) n.set('open', id); else n.delete('open'); setSp(n, { replace: true }) }
  return (
    <>
      <PageTitle title="Ticket CSKH" sub="Khiếu nại, đổi trả, hoàn tiền, bảo hành. Hạn phản hồi và xử lý (SLA) tính theo giờ làm việc; ticket trễ hạn được báo cho người xử lý và quản lý."
        extra={<Space>
          {can(me, 'ticket:manage') && <Button icon={<SettingOutlined />} onClick={() => setSettings(true)}>Cài đặt SLA</Button>}
          {can(me, 'ticket:write') && <Button type="primary" icon={<PlusOutlined />} onClick={() => setCreating(true)}>Tạo ticket</Button>}
        </Space>} />
      <Tabs activeKey={tab} onChange={setTab} items={[
        { key: 'list', label: 'Danh sách', children: <>
          <Space wrap style={{ marginBottom: 12 }}>
            <Segmented value={f.status} onChange={(v) => setF({ ...f, status: v as string })} options={[{ value: 'active', label: 'Đang mở' }, ...tagOpts(TICKET_STATUS), { value: 'all', label: 'Tất cả' }]} />
            <Segmented value={f.assignee ?? ''} onChange={(v) => setF({ ...f, assignee: (v as string) || undefined })} options={[{ value: '', label: 'Mọi người' }, { value: 'me', label: 'Của tôi' }, { value: 'none', label: 'Chưa giao' }]} />
            <Select aria-label="Lọc loại" allowClear placeholder="Loại" style={{ width: 140 }} value={f.kind} onChange={(kind) => setF({ ...f, kind })} options={opts(TICKET_KIND)} />
            <Select aria-label="Lọc SLA" allowClear placeholder="SLA" style={{ width: 130 }} value={f.sla} onChange={(sla) => setF({ ...f, sla })} options={[{ value: 'breached', label: 'Trễ hạn' }, { value: 'at_risk', label: 'Sắp trễ' }]} />
            <Input.Search aria-label="Tìm ticket" allowClear placeholder="Mã, tiêu đề, tên khách" style={{ width: 240 }} onSearch={(q) => setF({ ...f, q: q || undefined })} />
          </Space>
          <GridTable gridKey="tickets" rowKey="id" size="small" loading={loading} dataSource={data?.items} pagination={{ pageSize: 50, showSizeChanger: false }}
            locale={{ emptyText: 'Không có ticket' }} onRow={(t: Ticket) => ({ onClick: () => setOpen(t.id), style: { cursor: 'pointer' } })}
            columns={[
              { key: 'code', title: 'Mã', dataIndex: 'code', width: 150 },
              { key: 'subject', title: 'Tiêu đề', dataIndex: 'subject', render: (v, t: Ticket) => <><b>{v}</b><div><small style={{ color: 'var(--muted)' }}>{t.contact_name}{t.order_code ? ` · Đơn ${t.order_code}` : ''}</small></div></> },
              { key: 'kind', title: 'Loại', dataIndex: 'kind', width: 110, render: (v) => TICKET_KIND[v] ?? v },
              { key: 'priority', title: 'Ưu tiên', dataIndex: 'priority', width: 90, render: (v) => <StatusTag map={TASK_PRIORITY} value={v} /> },
              { key: 'status', title: 'Trạng thái', dataIndex: 'status', width: 120, render: (v) => <StatusTag map={TICKET_STATUS} value={v} /> },
              { key: 'sla', title: 'SLA', width: 170, render: (_, t: Ticket) => <SlaTag s={t.slaState} /> },
              { key: 'assignee', title: 'Người xử lý', dataIndex: 'assignee_name', width: 150, render: (v) => v ?? <Typography.Text type="secondary">Chưa giao</Typography.Text> },
              { key: 'created_at', title: 'Tạo lúc', dataIndex: 'created_at', width: 140, render: dt },
            ]} />
        </> },
        ...(can(me, 'report:read') ? [{ key: 'report', label: 'Báo cáo', children: tab === 'report' ? <Report /> : null }] : []),
      ]} />
      <CreateDrawer open={creating} onClose={() => setCreating(false)} onCreated={(id) => { setCreating(false); void reload(); setOpen(id) }} />
      <DetailDrawer id={open} onClose={() => setOpen()} onChanged={() => void reload()} />
      <SettingsModal open={settings} onClose={() => setSettings(false)} />
    </>
  )
}

export function CreateDrawer({ open, onClose, onCreated, defaults }: { open: boolean; onClose: () => void; onCreated: (id: string) => void; defaults?: { contactId?: string; orderId?: string; conversationId?: string; subject?: string } }) {
  const [form] = Form.useForm()
  const contactId = Form.useWatch('contactId', form) as string | undefined
  const [orders, setOrders] = useState<{ value: string; label: string }[]>([])
  const [busy, setBusy] = useState(false)
  useEffect(() => { if (open) form.setFieldsValue({ channel: 'manual', ...defaults }) }, [open]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!contactId) { setOrders([]); return }
    api.get('/orders', { params: { contactId, pageSize: 50 } }).then((r) => setOrders((r.data.items ?? []).map((o: any) => ({ value: o.id, label: `${o.code} · ${vnd(o.total_vnd)}` })))).catch(() => setOrders([]))
  }, [contactId])
  const save = async () => {
    const v = await form.validateFields()
    setBusy(true)
    const r = await call(api.post('/tickets', { ...v, custom: customForCreate(v.custom), conversationId: defaults?.conversationId }), 'Đã tạo ticket')
    setBusy(false)
    if (r) { form.resetFields(); onCreated(r.id) }
  }
  return (
    <Drawer open={open} onClose={onClose} size="large" destroyOnHidden title="Tạo ticket" extra={<Button type="primary" loading={busy} onClick={() => void save()}>Tạo</Button>}>
      <Form form={form} layout="vertical">
        <Form.Item name="contactId" label="Khách hàng" rules={[{ required: true, message: 'Chọn khách hàng' }]}><ContactSelect /></Form.Item>
        <Form.Item name="orderId" label="Đơn hàng liên quan"><Select allowClear options={orders} placeholder={contactId ? 'Không gắn đơn' : 'Chọn khách trước'} /></Form.Item>
        <Form.Item name="subject" label="Tiêu đề" rules={[{ required: true, min: 3, message: 'Nhập tiêu đề (ít nhất 3 ký tự)' }]}><Input maxLength={200} /></Form.Item>
        <Form.Item name="description" label="Khách phản ánh"><Input.TextArea rows={4} maxLength={5000} /></Form.Item>
        <Space wrap>
          <Form.Item name="kind" label="Loại" extra="Để trống: tự phân loại"><Select allowClear style={{ width: 160 }} options={opts(TICKET_KIND)} /></Form.Item>
          <Form.Item name="priority" label="Ưu tiên" extra="Để trống: tự đánh giá"><Select allowClear style={{ width: 140 }} options={tagOpts(TASK_PRIORITY)} /></Form.Item>
          <Form.Item name="channel" label="Kênh tiếp nhận"><Select style={{ width: 150 }} options={opts({ manual: 'Tại quầy', phone: 'Điện thoại', chat: 'Tin nhắn', email: 'Email', sms: 'SMS', web: 'Website' })} /></Form.Item>
        </Space>
        <CreateCustomInputs entity="ticket" />
      </Form>
    </Drawer>
  )
}

function DetailDrawer({ id, onClose, onChanged }: { id?: string; onClose: () => void; onChanged: () => void }) {
  const { me } = useAuth()
  const { data: t, reload } = useLoad<Detail>(id ? `/tickets/${id}` : null)
  const people = useLoad<People>(id ? '/tasks/people' : null).data
  const [reply, setReply] = useState('')
  const [internal, setInternal] = useState(true)
  const [resolving, setResolving] = useState(false)
  const [ai, setAi] = useState(false)
  const write = can(me, 'ticket:write')
  const changed = () => { void reload(); onChanged() }
  const patch = async (body: Record<string, unknown>) => { if (await call(api.patch(`/tickets/${id}`, body), 'Đã lưu')) changed() }
  const status = async (s: string) => { if (await call(api.post(`/tickets/${id}/status`, { status: s }), 'Đã cập nhật')) changed() }
  const send = async () => {
    if (!reply.trim()) return
    if (await call(api.post(`/tickets/${id}/comments`, { body: reply, internal }), internal ? 'Đã ghi chú' : 'Đã ghi nhận trả lời khách')) { setReply(''); changed() }
  }
  const triage = async () => {
    setAi(true)
    const r = await call(api.post(`/tickets/${id}/ai-triage`))
    setAi(false)
    if (r) { void reload(); if (r.suggestedReply) { setReply(r.suggestedReply); setInternal(false) } }
  }
  const tr = t?.triage
  const isOpenStatus = t && ['new', 'open', 'pending'].includes(t.status)
  return (
    <Drawer open={!!id} onClose={onClose} size="large" title={t ? <>{t.code} <StatusTag map={TICKET_STATUS} value={t.status} /></> : 'Ticket'}
      extra={t && (write || can(me, 'payment:refund')) && <Space>
        {/* R5: kế toán, chủ hoàn tiền ngay trên ticket (không cần quyền sửa ticket) */}
        {can(me, 'payment:refund') && t.status !== 'closed' && t.order && Number(t.order.paid_vnd) > 0 && <RefundButton ticket={t} onDone={changed} />}
        {write && <>
        {isOpenStatus && t.status !== 'pending' && <Button onClick={() => void status('pending')}>Chờ khách</Button>}
        {t.status === 'pending' && <Button onClick={() => void status('open')}>Tiếp tục xử lý</Button>}
        {isOpenStatus && <Button type="primary" icon={<CheckOutlined />} onClick={() => setResolving(true)}>Đã xử lý…</Button>}
        {t.status === 'resolved' && <Button onClick={() => void status('closed')}>Đóng ticket</Button>}
        {!isOpenStatus && <Button onClick={() => void status('open')}>Mở lại</Button>}
        </>}
      </Space>}>
      {t && <>
        <Typography.Title level={5} style={{ marginTop: 0 }}>{t.subject}</Typography.Title>
        {t.description && <Typography.Paragraph style={{ whiteSpace: 'pre-wrap' }}>{t.description}</Typography.Paragraph>}
        <Descriptions size="small" column={2} bordered style={{ marginBottom: 12 }} items={[
          { label: 'Khách', children: <Link to={`/contacts/${t.contact_id}`}>{t.contact_name}</Link> },
          { label: 'Đơn', children: t.order ? <><Link to={`/orders?open=${t.order.id}`}>{t.order.code}</Link> <StatusTag map={ORDER_STATUS} value={t.order.status} /><div><small>Tổng {vnd(t.order.total_vnd)} · đã thu {vnd(t.order.paid_vnd)}</small></div></> : '—' },
          { label: 'Loại', children: write && t.status !== 'closed' ? <Select aria-label="Loại" size="small" style={{ width: 140 }} value={t.kind} onChange={(kind) => void patch({ kind })} options={opts(TICKET_KIND)} /> : TICKET_KIND[t.kind] },
          { label: 'Ưu tiên', children: write && t.status !== 'closed' ? <Select aria-label="Ưu tiên" size="small" style={{ width: 120 }} value={t.priority} onChange={(priority) => void patch({ priority })} options={tagOpts(TASK_PRIORITY)} /> : <StatusTag map={TASK_PRIORITY} value={t.priority} /> },
          { label: 'Người xử lý', children: write && t.status !== 'closed'
            ? <Select aria-label="Người xử lý" size="small" allowClear style={{ width: 180 }} value={t.assignee_id ?? undefined} placeholder="Chưa giao" onChange={(v) => void patch({ assigneeId: v ?? null })}
              options={(people?.users ?? []).map((u) => ({ value: u.id, label: u.full_name }))} />
            : t.assignee_name ?? '—' },
          { label: 'Nhóm lỗi', children: t.category ?? '—' },
          { label: 'SLA', span: 2, children: <Space wrap><SlaTag s={t.slaState} />
            <small>Phản hồi đầu: hạn {dt(t.first_response_due)}{t.first_responded_at ? `, đã phản hồi ${dt(t.first_responded_at)}` : ''}</small>
            <small>Xử lý xong: hạn {dt(t.resolve_due)}{t.resolved_at ? `, xong ${dt(t.resolved_at)}` : ''}</small></Space> },
          ...(t.resolution ? [{ label: 'Cách xử lý', span: 2, children: <>{RESOLUTION[t.resolution_kind ?? ''] ?? ''}: {t.resolution}{t.refund_vnd ? ` · Đã hoàn ${vnd(t.refund_vnd)}` : ''}</> }] : []),
        ]} />
        <CustomFieldsCard entity="ticket" recordId={t.id} values={t.custom} saveUrl={`/tickets/${id}`} canWrite={!!(write)} onSaved={changed} />
        {tr && <Alert className="ticket-triage" type={tr.by === 'ai' ? 'info' : 'success'} showIcon icon={tr.by === 'ai' ? <RobotOutlined /> : undefined} style={{ marginBottom: 12 }}
          title={<>{tr.by === 'ai' ? 'AI gợi ý' : 'Tự phân loại'}: {TICKET_KIND[tr.kind]}, ưu tiên {TASK_PRIORITY[tr.priority]?.[0]}{tr.category ? `, ${tr.category}` : ''}</>}
          description={<>{tr.summary && <div>{tr.summary}</div>}{tr.reasons.length > 0 && <small>{tr.reasons.join('; ')}</small>}</>}
          action={write && tr.by === 'ai' && (tr.kind !== t.kind || tr.priority !== t.priority || tr.category !== t.category)
            ? <Button size="small" onClick={() => void patch({ kind: tr.kind, priority: tr.priority, category: tr.category })}>Áp dụng</Button> : undefined} />}
        <Typography.Title level={5}>Diễn biến</Typography.Title>
        <Timeline items={t.events.map((e) => ({
          color: e.kind === 'sla' ? 'red' : e.kind === 'reply' ? 'blue' : e.kind === 'status' ? 'green' : 'gray',
          content: <div className={`ticket-event ticket-event-${e.kind}`}>
            <small style={{ color: 'var(--muted)' }}>{dt(e.created_at)} · {e.actor_name ?? (e.actor_type === 'agent' ? 'AI' : e.actor_type === 'system' ? 'Hệ thống' : '')}{e.kind === 'reply' ? ' · trả lời khách' : e.kind === 'note' ? ' · ghi chú nội bộ' : ''}</small>
            <div style={{ whiteSpace: 'pre-wrap' }}>{e.body}</div>
          </div>,
        }))} />
        {write && t.status !== 'closed' && <Card size="small">
          <Input.TextArea aria-label="Nội dung trao đổi" rows={3} value={reply} onChange={(e) => setReply(e.target.value)} maxLength={4000}
            placeholder={internal ? 'Ghi chú nội bộ (khách không thấy)' : t.conversation_id ? 'Trả lời khách (gửi qua hội thoại đang mở)' : 'Ghi nhận đã trả lời khách (gọi điện, gặp trực tiếp…)'} />
          <Space style={{ marginTop: 8, width: '100%', justifyContent: 'space-between' }}>
            <Space>
              <Segmented value={internal ? 'note' : 'reply'} onChange={(v) => setInternal(v === 'note')} options={[{ value: 'note', label: 'Ghi chú nội bộ' }, { value: 'reply', label: 'Trả lời khách' }]} />
              <Button icon={<RobotOutlined />} loading={ai} onClick={() => void triage()}>AI gợi ý</Button>
            </Space>
            <Button type="primary" disabled={!reply.trim()} onClick={() => void send()}>{internal ? 'Lưu ghi chú' : 'Gửi trả lời'}</Button>
          </Space>
        </Card>}
        <ResolveModal ticket={t} open={resolving} onClose={() => setResolving(false)} onDone={() => { setResolving(false); changed() }} />
      </>}
    </Drawer>
  )
}

function ResolveModal({ ticket, open, onClose, onDone }: { ticket: Detail; open: boolean; onClose: () => void; onDone: () => void }) {
  const { me } = useAuth()
  const [form] = Form.useForm()
  const kind = Form.useWatch('resolutionKind', form)
  const refund = Form.useWatch('refundVnd', form)
  const canRefund = can(me, 'payment:refund') && !!ticket.order && Number(ticket.order.paid_vnd) > 0
  const save = async () => {
    const v = await form.validateFields()
    const body = { status: 'resolved', resolution: v.resolution, resolutionKind: v.resolutionKind, ...(v.resolutionKind === 'refund' && v.refundVnd ? { refund: { amountVnd: v.refundVnd, method: v.refundMethod } } : {}) }
    if (await call(api.post(`/tickets/${ticket.id}/status`, body), 'Đã xử lý xong ticket')) { form.resetFields(); onDone() }
  }
  return (
    <Modal open={open} onCancel={onClose} title="Xử lý xong ticket" okText={kind === 'refund' && refund ? `Hoàn ${vnd(refund)} và đóng việc` : 'Xác nhận'} onOk={() => void save()} destroyOnHidden>
      <Form form={form} layout="vertical" initialValues={{ resolutionKind: ticket.kind === 'refund' || ticket.kind === 'exchange' || ticket.kind === 'return' ? ticket.kind : undefined, refundMethod: 'transfer' }}>
        <Form.Item name="resolutionKind" label="Hướng xử lý" rules={[{ required: true, message: 'Chọn hướng xử lý' }]}><Select options={opts(RESOLUTION)} /></Form.Item>
        <Form.Item name="resolution" label="Cách xử lý" rules={[{ required: true, message: 'Ghi cách xử lý' }]}><Input.TextArea rows={3} maxLength={2000} /></Form.Item>
        {kind === 'refund' && (canRefund ? <Space>
          <Form.Item name="refundVnd" label={`Số tiền hoàn (tối đa ${vnd(ticket.order!.paid_vnd)})`}><InputNumber min={1} max={Number(ticket.order!.paid_vnd)} style={{ width: 200 }} /></Form.Item>
          <Form.Item name="refundMethod" label="Hình thức"><Select style={{ width: 150 }} options={opts({ transfer: 'Chuyển khoản', cash: 'Tiền mặt', card: 'Thẻ', other: 'Khác' })} /></Form.Item>
        </Space> : <Alert type="warning" showIcon title={ticket.order ? 'Anh/chị không có quyền hoàn tiền hoặc đơn chưa thu tiền. Kế toán hoặc chủ cửa hàng bấm "Hoàn tiền" ngay trên ticket này; số tiền được cộng vào báo cáo ticket.' : 'Ticket chưa gắn đơn hàng nên không hoàn tiền từ đây được.'} />)}
      </Form>
    </Modal>
  )
}

function RefundButton({ ticket, onDone }: { ticket: Detail; onDone: () => void }) {
  const [open, setOpen] = useState(false)
  const [form] = Form.useForm()
  const max = Number(ticket.order!.paid_vnd)
  const save = async () => {
    const v = await form.validateFields()
    if (await call(api.post(`/tickets/${ticket.id}/refund`, { amountVnd: v.amountVnd, method: v.method, note: v.note || undefined }), 'Đã hoàn tiền')) { setOpen(false); form.resetFields(); onDone() }
  }
  return <>
    <Button className="ticket-refund" onClick={() => setOpen(true)}>Hoàn tiền</Button>
    <Modal open={open} onCancel={() => setOpen(false)} title={`Hoàn tiền đơn ${ticket.order!.code}`} okText="Hoàn tiền" onOk={() => void save()} destroyOnHidden>
      <Form form={form} layout="vertical" initialValues={{ method: 'transfer' }}>
        <Form.Item name="amountVnd" label={`Số tiền hoàn (tối đa ${vnd(max)})`} rules={[{ required: true, message: 'Nhập số tiền' }]}><InputNumber min={1} max={max} style={{ width: 200 }} /></Form.Item>
        <Form.Item name="method" label="Hình thức"><Select style={{ width: 150 }} options={opts({ transfer: 'Chuyển khoản', cash: 'Tiền mặt', card: 'Thẻ', other: 'Khác' })} /></Form.Item>
        <Form.Item name="note" label="Ghi chú"><Input maxLength={500} /></Form.Item>
      </Form>
    </Modal>
  </>
}

function SettingsModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { data } = useLoad<Settings>(open ? '/tickets/settings' : null)
  const [form] = Form.useForm()
  useEffect(() => { if (data) form.setFieldsValue(data) }, [data]) // eslint-disable-line react-hooks/exhaustive-deps
  const save = async () => { const v = await form.validateFields(); if (await call(api.put('/tickets/settings', v), 'Đã lưu cài đặt SLA')) onClose() }
  return (
    <Modal open={open} onCancel={onClose} onOk={() => void save()} title="Cài đặt SLA ticket" okText="Lưu" width={620} destroyOnHidden>
      <Typography.Paragraph type="secondary">Tính bằng phút làm việc theo giờ mở cửa của cửa hàng. Ví dụ 240 phút = 4 giờ làm việc.</Typography.Paragraph>
      <Form form={form} layout="vertical">
        <Table size="small" pagination={false} rowKey="p" dataSource={['urgent', 'high', 'normal', 'low'].map((p) => ({ p }))} columns={[
          { title: 'Ưu tiên', dataIndex: 'p', render: (p: string) => <StatusTag map={TASK_PRIORITY} value={p} /> },
          { title: 'Phản hồi đầu (phút)', render: (_, r: { p: string }) => <Form.Item noStyle name={['sla', r.p, 'firstResponse']}><InputNumber aria-label={`Phản hồi đầu ${r.p}`} min={5} max={10080} /></Form.Item> },
          { title: 'Xử lý xong (phút)', render: (_, r: { p: string }) => <Form.Item noStyle name={['sla', r.p, 'resolve']}><InputNumber aria-label={`Xử lý xong ${r.p}`} min={15} max={43200} /></Form.Item> },
          { title: '', render: (_, r: { p: string }) => { const s = data?.sla[r.p]; return s ? <small>{minutesText(s.firstResponse)} / {minutesText(s.resolve)}</small> : null } },
        ]} />
        <Form.Item name="autoClassify" valuePropName="checked" label="Tự phân loại theo từ khóa khi tạo" style={{ marginTop: 12 }}><Switch /></Form.Item>
        <Form.Item name="autoAssign" valuePropName="checked" label="Tự giao cho người phụ trách khách hoặc hội thoại"><Switch /></Form.Item>
      </Form>
    </Modal>
  )
}

function Report() {
  const [days, setDays] = useState(30)
  const { data } = useLoad<any>('/tickets/report', { days })
  return (
    <>
      <Segmented style={{ marginBottom: 12 }} value={days} onChange={(v) => setDays(v as number)} options={[{ value: 7, label: '7 ngày' }, { value: 30, label: '30 ngày' }, { value: 90, label: '90 ngày' }]} />
      {data && <>
        <Card size="small" className="ticket-stats" style={{ marginBottom: 12 }}><Space size={28} wrap>
          <Statistic title="Ticket mới" value={data.created} />
          <Statistic title="Đã xử lý" value={data.resolved} />
          <Statistic title="Đang mở" value={data.open} />
          <Statistic title="Đạt SLA phản hồi" value={data.firstResponseSla === null ? '—' : `${num(data.firstResponseSla, 1)}%`} />
          <Statistic title="Đạt SLA xử lý" value={data.resolveSla === null ? '—' : `${num(data.resolveSla, 1)}%`} />
          <Statistic title="Phản hồi đầu TB" value={data.avgFirstResponseMinutes === null ? '—' : minutesText(data.avgFirstResponseMinutes)} />
          <Statistic title="Xử lý xong TB" value={data.avgResolveHours === null ? '—' : `${num(data.avgResolveHours, 1)} giờ`} />
          <Statistic title="Đã hoàn tiền" value={vnd(data.refundVnd)} />
        </Space></Card>
        <Space align="start" wrap>
          <Table size="small" pagination={false} rowKey="kind" title={() => 'Theo loại'} dataSource={data.byKind} columns={[{ title: 'Loại', dataIndex: 'label' }, { title: 'Số ticket', dataIndex: 'n', align: 'right' }]} />
          <Table size="small" pagination={false} rowKey="category" title={() => 'Nhóm lỗi nhiều nhất'} dataSource={data.byCategory} columns={[{ title: 'Nhóm lỗi', dataIndex: 'category' }, { title: 'Số ticket', dataIndex: 'n', align: 'right' }]} />
          <Table size="small" pagination={false} rowKey={(r: any) => r.assigneeId ?? 'none'} title={() => 'Theo người xử lý'} dataSource={data.byAssignee}
            columns={[{ title: 'Người xử lý', dataIndex: 'name' }, { title: 'Ticket', dataIndex: 'n', align: 'right' }, { title: 'Đang mở', dataIndex: 'open', align: 'right' }, { title: 'Trễ hạn', dataIndex: 'breached', align: 'right' }]} />
        </Space>
      </>}
    </>
  )
}
