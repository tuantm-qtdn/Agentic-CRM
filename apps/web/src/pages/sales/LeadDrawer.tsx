import { useState } from 'react'
import { Alert, Button, Descriptions, Drawer, Empty, Form, Input, InputNumber, Modal, Select, Space, Spin, Table, Tag, Timeline, Tooltip, Typography } from 'antd'
import { Link } from 'react-router-dom'
import dayjs from 'dayjs'
import { api, call } from '../../api'
import { can, useAuth } from '../../auth'
import { dt, LEAD_STATUS, numInputProps, StatusTag, stockText, vnd } from '../../format'
import { useLoad } from '../../useLoad'
import { CustomFieldsCard } from '../../data/customFields'

export type SalesPickers = {
  users: { id: string; full_name: string; role: string; team_id: string | null }[]
  teams: { id: string; name: string }[]
  branches: { id: string; name: string }[]
  pipelines: { id: string; name: string }[]
  reasons: { id: string; kind: 'lead_disqualified' | 'deal_lost'; label: string; needs_note: boolean }[]
}

export const LEAD_SOURCES = [
  ['manual', 'Nhập tay'], ['referral', 'Giới thiệu'], ['web_form', 'Form web'], ['phone', 'Điện thoại'], ['zalo', 'Zalo'], ['messenger', 'Messenger'], ['instagram', 'Instagram'], ['whatsapp', 'WhatsApp'], ['telegram', 'Telegram'],
  ['webchat', 'Chat web'], ['store', 'Tại cửa hàng'], ['email', 'Email'], ['import', 'Nhập file'], ['api', 'API'], ['workflow', 'Tự động hóa'],
].map(([value, label]) => ({ value: value!, label: label! }))
const SOURCE_LABEL = Object.fromEntries(LEAD_SOURCES.map((s) => [s.value, s.label]))
export const sourceLabel = (v?: string | null) => (v ? SOURCE_LABEL[v] ?? v : '—')

const TEMP: Record<string, [string, string]> = { hot: ['Nóng', 'red'], warm: ['Ấm', 'orange'], cold: ['Lạnh', 'blue'] }
export function TemperatureTag({ temperature, score, reason }: { temperature?: string; score?: number | null; reason?: string | null }) {
  const [label, color] = TEMP[temperature ?? 'cold'] ?? TEMP.cold!
  const tag = <Tag color={color}>{label}{score != null ? ` · ${score}` : ''}</Tag>
  return reason ? <Tooltip title={`Vì: ${reason}`}>{tag}</Tooltip> : tag
}

type Mode = null | 'disqualify' | 'assign' | 'convert' | 'order' | 'edit' | 'contacted'
const OPEN = ['new', 'working', 'qualified']

/** Chi tiết lead và thao tác: liên hệ, đủ điều kiện, không phù hợp, giao lại, chuyển cơ hội, tạo đơn ngay. */
export function LeadDrawer({ id, pickers, onClose, onChanged }: { id: string | null; pickers?: SalesPickers; onClose: () => void; onChanged: () => void }) {
  const { me } = useAuth()
  const { data: l, loading, error, reload } = useLoad<any>(id ? `/leads/${id}` : null)
  const [mode, setMode] = useState<Mode>(null)
  const [init, setInit] = useState<Record<string, unknown>>({})
  const [busy, setBusy] = useState(false)
  const [form] = Form.useForm()
  const products = useLoad<any[]>(mode === 'order' ? '/products/picker?limit=200' : null)
  const [qty, setQty] = useState<Record<string, number>>({})
  const write = can(me, 'lead:write')
  const isOpen = l && OPEN.includes(l.status)

  const done = () => { setMode(null); setQty({}); void reload(); onChanged() }
  const run = async (p: Promise<any>, ok: string) => { setBusy(true); try { if (await call(p, ok)) done() } finally { setBusy(false) } }
  const setStatus = (status: string, extra: Record<string, unknown> = {}) => run(api.post(`/leads/${id}/status`, { status, ...extra }), 'Đã cập nhật lead')
  const open = (m: Mode, values?: Record<string, unknown>) => { setInit(values ?? {}); setMode(m) }

  const submit = async () => {
    if (mode === 'order') {
      const items = Object.entries(qty).filter(([, q]) => q > 0).map(([productId, quantity]) => ({ productId, quantity }))
      return run(api.post(`/leads/${id}/order`, { items }), 'Đã tạo đơn từ lead')
    }
    let v: any
    try { v = await form.validateFields() } catch { return } // lỗi nhập hiện dưới từng ô
    if (mode === 'disqualify') return setStatus('disqualified', { reasonId: v.reasonId, note: v.note || undefined })
    if (mode === 'assign') return run(api.post(`/leads/${id}/assign`, { ownerId: v.ownerId ?? null }), 'Đã giao lại lead')
    if (mode === 'contacted') return run(api.post(`/leads/${id}/contacted`, { note: v.note || undefined }), 'Đã ghi nhận liên hệ')
    if (mode === 'convert') return run(api.post(`/leads/${id}/convert`, { pipelineId: v.pipelineId, title: v.title || undefined, amountVnd: v.amountVnd ?? undefined }), 'Đã chuyển thành cơ hội')
    if (mode === 'edit') return run(api.patch(`/leads/${id}`, { need: v.need || null, estimatedValueVnd: v.estimatedValueVnd ?? null, source: v.source }), 'Đã lưu lead')
  }

  const reasons = (pickers?.reasons ?? []).filter((r) => r.kind === 'lead_disqualified')
  const reasonId = Form.useWatch('reasonId', form)
  const needsNote = reasons.find((r) => r.id === reasonId)?.needs_note
  const orderItems = Object.values(qty).filter((q) => q > 0).length
  const preview = Object.entries(qty).reduce((a, [pid, q]) => a + (products.data?.find((p) => p.id === pid)?.priceVnd ?? 0) * q, 0)
  const overdue = l && l.status === 'new' && !l.first_contacted_at && l.first_contact_due_at && dayjs(l.first_contact_due_at).isBefore(dayjs())
  const breakdown: { label: string; points: number }[] = Array.isArray(l?.score_breakdown) ? l.score_breakdown : []

  return (
    <Drawer open={!!id} onClose={onClose} size={560} destroyOnHidden
      title={l ? <Space>{l.contact?.full_name}<StatusTag map={LEAD_STATUS} value={l.status} /></Space> : 'Lead'}>
      {error && <Alert type="error" showIcon title={error} />}
      {!l && loading && <Spin />}
      {l && <>
        {write && isOpen && (
          <Space wrap style={{ marginBottom: 16 }} className="lead-actions">
            {!l.first_contacted_at && <Button type="primary" onClick={() => open('contacted')}>Đã liên hệ</Button>}
            {l.status !== 'qualified' && <Button onClick={() => setStatus('qualified')} loading={busy}>Đủ điều kiện</Button>}
            {l.features?.deals && can(me, 'deal:write') && <Button onClick={() => open('convert', { amountVnd: l.estimated_value_vnd == null ? undefined : Number(l.estimated_value_vnd), pipelineId: pickers?.pipelines[0]?.id })}>Chuyển thành cơ hội</Button>}
            {l.features?.quickOrder && can(me, 'order:write') && <Button onClick={() => open('order')}>Tạo đơn ngay</Button>}
            <Button onClick={() => open('assign', { ownerId: l.owner_id ?? undefined })}>Giao lại</Button>
            <Button onClick={() => open('edit', { need: l.need, estimatedValueVnd: l.estimated_value_vnd == null ? undefined : Number(l.estimated_value_vnd), source: l.source })}>Sửa</Button>
            <Button danger onClick={() => open('disqualify')}>Không phù hợp</Button>
          </Space>
        )}
        {write && l.status === 'disqualified' && <Button style={{ marginBottom: 16 }} onClick={() => setStatus('new')} loading={busy}>Mở lại lead</Button>}
        {overdue && <Alert type="error" showIcon style={{ marginBottom: 12 }} title={`Quá hạn liên hệ đầu từ ${dt(l.first_contact_due_at)}`} />}
        {l.status === 'disqualified' && <Alert type="info" showIcon style={{ marginBottom: 12 }} title={`Không phù hợp: ${l.disqualify_reason?.label ?? '—'}${l.disqualify_note ? ` (${l.disqualify_note})` : ''}`} />}
        {l.status === 'converted' && (
          <Alert type="success" showIcon style={{ marginBottom: 12 }} title={<>Đã chuyển{l.converted_deal_id && <> thành <Link to="/sales/pipeline">cơ hội</Link></>}{l.converted_order_id && <> thành <Link to="/orders">đơn hàng</Link></>}</>} />
        )}
        <Descriptions size="small" column={1} bordered items={[
          { key: 'c', label: 'Khách hàng', children: <><Link to={`/contacts/${l.contact_id}`}>{l.contact?.full_name}</Link>{l.contact?.phone && <span style={{ color: 'var(--muted)' }}> · {l.contact.phone}</span>}{l.contact?.email && <span style={{ color: 'var(--muted)' }}> · {l.contact.email}</span>}</> },
          { key: 't', label: 'Nhiệt độ', children: <TemperatureTag temperature={l.temperature} score={l.score} /> },
          { key: 'n', label: 'Nhu cầu', children: l.need ? <Typography.Paragraph style={{ whiteSpace: 'pre-wrap', margin: 0 }}>{l.need}</Typography.Paragraph> : '—' },
          { key: 'v', label: 'Giá trị dự kiến', children: l.estimated_value_vnd == null ? '—' : vnd(l.estimated_value_vnd) },
          { key: 's', label: 'Nguồn', children: sourceLabel(l.source) },
          { key: 'o', label: 'Phụ trách', children: <>{l.owner?.full_name ?? <Tag color="warning">Chưa giao</Tag>}{l.rule && <span style={{ color: 'var(--muted)' }}> · theo quy tắc "{l.rule.name}"</span>}</> },
          { key: 'd', label: 'Hạn liên hệ đầu', children: l.first_contacted_at ? `Đã liên hệ lúc ${dt(l.first_contacted_at)}` : dt(l.first_contact_due_at) },
          { key: 'i', label: 'Số lần hỏi', children: `${l.inquiry_count ?? 1} lần${l.last_inquiry_at ? `, gần nhất ${dt(l.last_inquiry_at)}` : ''}` },
          { key: 'ca', label: 'Ngày tạo', children: dt(l.created_at) },
        ]} />
        <CustomFieldsCard entity="lead" recordId={l.id} values={l.custom} saveUrl={`/leads/${id}`} canWrite={!!(write)} onSaved={() => { void reload(); onChanged() }} />
        <Typography.Title level={5} style={{ marginTop: 20 }}>Vì sao điểm {l.score ?? 0}</Typography.Title>
        {breakdown.length ? (
          <div className="lead-breakdown">
            {breakdown.map((b, i) => <div key={i} className="lead-breakdown-row"><span>{b.label}</span><b>{b.points > 0 ? '+' : ''}{b.points}</b></div>)}
          </div>
        ) : <Typography.Text type="secondary">Chưa có thông tin để chấm điểm</Typography.Text>}
        <Typography.Title level={5} style={{ marginTop: 20 }}>Lịch sử</Typography.Title>
        {l.history?.length
          ? <Timeline items={l.history.map((h: any) => ({ key: h.id, content: <><div>{h.summary}</div><div style={{ fontSize: 12, color: 'var(--muted)' }}>{dt(h.occurred_at)}{h.actor_type === 'system' ? ' · hệ thống' : h.actor_type === 'agent' ? ' · AI' : ''}</div></> }))} />
          : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="Chưa có hoạt động" />}
      </>}

      <Modal open={!!mode} onCancel={() => setMode(null)} onOk={submit} confirmLoading={busy} cancelText="Hủy" destroyOnHidden width={mode === 'order' ? 720 : 480}
        okButtonProps={{ disabled: mode === 'order' && !orderItems }}
        okText={{ disqualify: 'Đánh dấu không phù hợp', assign: 'Giao', convert: 'Chuyển thành cơ hội', order: 'Tạo đơn', edit: 'Lưu', contacted: 'Ghi nhận' }[mode ?? 'edit']}
        title={{ disqualify: 'Lead không phù hợp', assign: 'Giao lại lead', convert: 'Chuyển thành cơ hội', order: 'Tạo đơn ngay từ lead', edit: 'Sửa lead', contacted: 'Đã liên hệ khách' }[mode ?? 'edit']}>
        {mode === 'order' ? (<>
          <Table size="small" rowKey="id" pagination={false} dataSource={products.data} loading={products.loading} scroll={{ y: 320 }}
            columns={[
              { title: 'Sản phẩm', dataIndex: 'name', render: (v, p: any) => <>{v}<div style={{ fontSize: 12, color: 'var(--muted)' }}>{p.sku} · {stockText(p.stock)}</div></> },
              { title: 'Đơn giá', dataIndex: 'priceVnd', align: 'right', width: 130, render: vnd },
              { title: 'Số lượng', width: 110, render: (_, p: any) => <InputNumber size="small" min={0} max={p.stock ?? undefined} value={qty[p.id] ?? 0} onChange={(v) => setQty({ ...qty, [p.id]: Number(v ?? 0) })} /> },
            ]} />
          <Typography.Paragraph style={{ marginTop: 12, textAlign: 'right' }}>Tạm tính: <b>{vnd(preview)}</b> <span style={{ color: 'var(--muted)' }}>(giá chốt theo danh mục khi tạo đơn)</span></Typography.Paragraph>
        </>) : (
          <Form form={form} layout="vertical" preserve={false} initialValues={init}>
            {mode === 'disqualify' && <>
              <Form.Item name="reasonId" label="Lý do" rules={[{ required: true, message: 'Chọn lý do' }]}>
                <Select options={reasons.map((r) => ({ value: r.id, label: r.label }))} />
              </Form.Item>
              <Form.Item name="note" label="Ghi chú" rules={[{ required: !!needsNote, message: 'Lý do này cần ghi chú thêm' }]}><Input.TextArea rows={2} maxLength={1000} /></Form.Item>
            </>}
            {mode === 'contacted' && <Form.Item name="note" label="Ghi chú (không bắt buộc)"><Input.TextArea rows={2} maxLength={1000} placeholder="Đã gọi, khách hẹn xem hàng thứ 7" /></Form.Item>}
            {mode === 'assign' && <Form.Item name="ownerId" label="Người phụ trách" extra="Người nhận được thông báo và bắt đầu tính hạn liên hệ đầu">
              <Select allowClear showSearch optionFilterProp="label" options={(pickers?.users ?? []).map((u) => ({ value: u.id, label: u.full_name }))} />
            </Form.Item>}
            {mode === 'convert' && <>
              <Form.Item name="pipelineId" label="Pipeline" rules={[{ required: true, message: 'Chọn pipeline' }]}>
                <Select options={(pickers?.pipelines ?? []).map((p) => ({ value: p.id, label: p.name }))} />
              </Form.Item>
              <Form.Item name="title" label="Tên cơ hội" extra="Để trống: tên khách và nhu cầu"><Input maxLength={200} /></Form.Item>
              <Form.Item name="amountVnd" label="Giá trị (₫)"><InputNumber min={0} style={{ width: '100%' }} {...numInputProps(0)} /></Form.Item>
            </>}
            {mode === 'edit' && <>
              <Form.Item name="need" label="Nhu cầu"><Input.TextArea rows={3} maxLength={2000} /></Form.Item>
              <Form.Item name="estimatedValueVnd" label="Giá trị dự kiến (₫)"><InputNumber min={0} style={{ width: '100%' }} {...numInputProps(0)} /></Form.Item>
              <Form.Item name="source" label="Nguồn" rules={[{ required: true }]}><Select showSearch options={LEAD_SOURCES} /></Form.Item>
            </>}
          </Form>
        )}
      </Modal>
    </Drawer>
  )
}
