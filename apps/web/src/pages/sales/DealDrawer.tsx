import { useState } from 'react'
import { Alert, Button, DatePicker, Descriptions, Drawer, Empty, Form, Input, InputNumber, Modal, Select, Space, Spin, Table, Tag, Timeline, Typography } from 'antd'
import { Link } from 'react-router-dom'
import dayjs from 'dayjs'
import { api, call } from '../../api'
import { can, useAuth } from '../../auth'
import { d as day, dt, num, numInputProps, stockText, vnd } from '../../format'
import { useLoad } from '../../useLoad'
import { qtyStep, useQuantityDecimals } from '../../quantity'
import type { SalesPickers } from './LeadDrawer'
import { CustomFieldsCard } from '../../data/customFields'

export const DEAL_STATUS: Record<string, [string, string]> = { open: ['Đang mở', 'processing'], won: ['Thắng', 'success'], lost: ['Thua', 'default'] }

/** Thời lượng dễ đọc từ số giây. */
export function duration(sec?: number | string | null) {
  const s = Number(sec ?? 0)
  if (!s) return ''
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))} phút`
  if (s < 86_400) return `${Math.round(s / 3600)} giờ`
  return `${Math.round(s / 86_400)} ngày`
}

type Mode = null | 'lost' | 'edit' | 'items'

/** Hộp chọn lý do thua (dùng chung cho Kanban và chi tiết). */
export function LoseDealModal({ open, reasons, onCancel, onSubmit }: { open: boolean; reasons: SalesPickers['reasons']; onCancel: () => void; onSubmit: (v: { reasonId: string; note?: string }) => Promise<unknown> }) {
  const [form] = Form.useForm()
  const [busy, setBusy] = useState(false)
  const lost = reasons.filter((r) => r.kind === 'deal_lost')
  const reasonId = Form.useWatch('reasonId', form)
  const needsNote = lost.find((r) => r.id === reasonId)?.needs_note
  const ok = async () => {
    let v: any
    try { v = await form.validateFields() } catch { return }
    setBusy(true)
    try { await onSubmit({ reasonId: v.reasonId, note: v.note || undefined }) } finally { setBusy(false) }
  }
  return (
    <Modal open={open} title="Cơ hội thua" okText="Đánh dấu thua" cancelText="Hủy" onCancel={onCancel} onOk={ok} confirmLoading={busy} destroyOnHidden>
      <Form form={form} layout="vertical" preserve={false}>
        <Form.Item name="reasonId" label="Lý do thua" rules={[{ required: true, message: 'Chọn lý do thua' }]}><Select options={lost.map((r) => ({ value: r.id, label: r.label }))} /></Form.Item>
        <Form.Item name="note" label="Ghi chú" rules={[{ required: !!needsNote, message: 'Lý do này cần ghi chú thêm' }]}><Input.TextArea rows={2} maxLength={1000} /></Form.Item>
      </Form>
    </Modal>
  )
}

/** Chi tiết cơ hội: thông tin, sản phẩm (giá từ danh mục), giai đoạn, thắng, thua, mở lại, tạo đơn, lịch sử giai đoạn. */
export function DealDrawer({ id, pickers, onClose, onChanged }: { id: string | null; pickers?: SalesPickers; onClose: () => void; onChanged: () => void }) {
  const { me } = useAuth()
  const { data: d, loading, error, reload } = useLoad<any>(id ? `/deals/${id}` : null)
  const [mode, setMode] = useState<Mode>(null)
  const [busy, setBusy] = useState(false)
  const [form] = Form.useForm()
  const [qty, setQty] = useState<Record<string, { quantity: number; discountPct: number }>>({})
  const decimalsFor = useQuantityDecimals()
  const products = useLoad<any[]>(mode === 'items' ? '/products/picker?limit=200' : null)
  const write = can(me, 'deal:write')
  const isOpen = d?.status === 'open'

  const after = () => { setMode(null); void reload(); onChanged() }
  const run = async (p: Promise<any>, ok: string) => { setBusy(true); try { if (await call(p, ok)) after() } finally { setBusy(false) } }
  const openItems = () => {
    setQty(Object.fromEntries((d?.items ?? []).map((i: any) => [i.product_id, { quantity: i.quantity, discountPct: Number(i.discount_pct) }])))
    setMode('items')
  }
  const saveItems = () => run(api.put(`/deals/${id}/items`, { items: Object.entries(qty).filter(([, v]) => v.quantity > 0).map(([productId, v]) => ({ productId, ...v })) }), 'Đã lưu sản phẩm')
  const saveEdit = async () => {
    let v: any
    try { v = await form.validateFields() } catch { return }
    await run(api.patch(`/deals/${id}`, {
      title: v.title, ...(d.items?.length ? {} : { amountVnd: v.amountVnd ?? 0 }), expectedCloseDate: v.expectedCloseDate ? v.expectedCloseDate.format('YYYY-MM-DD') : null,
      probability: v.probability ?? null, ownerId: v.ownerId ?? null, note: v.note || null,
    }), 'Đã lưu cơ hội')
  }
  const preview = Object.entries(qty).reduce((a, [pid, v]) => a + Math.round((products.data?.find((p) => p.id === pid)?.priceVnd ?? 0) * v.quantity * (1 - v.discountPct / 100)), 0)
  const unlimited = can(me, 'settings:manage')

  return (
    <Drawer open={!!id} onClose={onClose} size={600} destroyOnHidden
      title={d ? <Space wrap>{d.title}<Tag color={DEAL_STATUS[d.status]?.[1]}>{d.status === 'open' ? d.stage?.name : DEAL_STATUS[d.status]?.[0]}</Tag></Space> : 'Cơ hội'}>
      {error && <Alert type="error" showIcon title={error} />}
      {!d && loading && <Spin />}
      {d && <>
        {write && (
          <Space wrap style={{ marginBottom: 16 }} className="deal-actions">
            {isOpen && <Button type="primary" loading={busy} onClick={() => run(api.post(`/deals/${id}/won`, {}), 'Chúc mừng, cơ hội đã thắng')}>Thắng</Button>}
            {isOpen && <Button danger onClick={() => setMode('lost')}>Thua</Button>}
            {isOpen && <Button onClick={openItems}>Sản phẩm</Button>}
            {isOpen && <Button onClick={() => setMode('edit')}>Sửa</Button>}
            {!isOpen && !d.order_id && <Button loading={busy} onClick={() => run(api.post(`/deals/${id}/reopen`, {}), 'Đã mở lại cơ hội')}>Mở lại</Button>}
            {d.status === 'won' && !d.order_id && can(me, 'order:write') && <Button type="primary" disabled={!d.items?.length} loading={busy} onClick={() => run(api.post(`/deals/${id}/order`, {}), 'Đã tạo đơn từ cơ hội')}>Tạo đơn</Button>}
          </Space>
        )}
        {d.status === 'won' && !d.order_id && !d.items?.length && <Alert type="info" showIcon style={{ marginBottom: 12 }} title="Cơ hội chưa có sản phẩm. Mở lại để thêm sản phẩm, hoặc tạo đơn ở màn Đơn hàng." />}
        {d.status === 'lost' && <Alert type="info" showIcon style={{ marginBottom: 12 }} title={`Thua: ${d.lost_reason_label ?? '—'}${d.lost_note ? ` (${d.lost_note})` : ''}`} />}
        {d.order && <Alert type="success" showIcon style={{ marginBottom: 12 }} title={<>Đã tạo đơn <Link to="/orders">{d.order.code}</Link>: {vnd(d.order.total_vnd)}</>} />}
        {isOpen && write && (
          <Space style={{ marginBottom: 12 }}>
            <span>Giai đoạn:</span>
            <Select style={{ width: 220 }} value={d.stage_id} className="deal-stage-select"
              options={d.stages.filter((s: any) => s.kind === 'open').map((s: any) => ({ value: s.id, label: `${s.name} (${s.probability}%)` }))}
              onChange={(stageId) => run(api.post(`/deals/${id}/stage`, { stageId }), 'Đã chuyển giai đoạn')} />
          </Space>
        )}
        <Descriptions size="small" column={1} bordered items={[
          { key: 'c', label: 'Khách hàng', children: <><Link to={`/contacts/${d.contact_id}`}>{d.contact?.full_name}</Link>{d.contact?.phone && <span style={{ color: 'var(--muted)' }}> · {d.contact.phone}</span>}</> },
          { key: 'a', label: 'Giá trị', children: <b>{vnd(d.amount_vnd)}</b> },
          { key: 'p', label: 'Xác suất thắng', children: `${d.effective_probability}%${d.probability == null ? ' (theo giai đoạn)' : ''} · dự báo ${vnd(d.weighted_vnd)}` },
          { key: 'e', label: 'Dự kiến chốt', children: d.expected_close_date ? day(d.expected_close_date) : '—' },
          { key: 'o', label: 'Phụ trách', children: d.owner?.full_name ?? <Tag color="warning">Chưa giao</Tag> },
          { key: 'pl', label: 'Pipeline', children: d.pipeline?.name },
          { key: 'n', label: 'Ghi chú', children: d.note ? <Typography.Paragraph style={{ whiteSpace: 'pre-wrap', margin: 0 }}>{d.note}</Typography.Paragraph> : '—' },
          ...(d.lead_id ? [{ key: 'l', label: 'Từ lead', children: <Link to={`/sales/leads?open=${d.lead_id}`}>Xem lead</Link> }] : []),
          { key: 'ca', label: 'Ngày tạo', children: dt(d.created_at) },
        ]} />
        <CustomFieldsCard entity="deal" recordId={d.id} values={d.custom} saveUrl={`/deals/${id}`} canWrite={!!(write)} onSaved={() => { void reload() }} />
        <Typography.Title level={5} style={{ marginTop: 20 }}>Sản phẩm</Typography.Title>
        {d.items?.length ? (
          <Table size="small" rowKey="id" pagination={false} dataSource={d.items} className="deal-items"
            columns={[
              { title: 'Sản phẩm', dataIndex: 'name', render: (v, r: any) => <>{v}<div style={{ fontSize: 12, color: 'var(--muted)' }}>{r.sku}</div></> },
              { title: 'SL', dataIndex: 'quantity', width: 60, align: 'right', render: (v) => num(v, 3) },
              { title: 'Đơn giá', dataIndex: 'unit_price_vnd', width: 120, align: 'right', render: vnd },
              { title: 'CK', dataIndex: 'discount_pct', width: 60, align: 'right', render: (v) => Number(v) ? `${Number(v)}%` : '—' },
              { title: 'Thành tiền', dataIndex: 'line_total_vnd', width: 130, align: 'right', render: vnd },
            ]} />
        ) : <Typography.Text type="secondary">Chưa có sản phẩm. Giá trị đang nhập tay.</Typography.Text>}
        <Typography.Title level={5} style={{ marginTop: 20 }}>Lịch sử giai đoạn</Typography.Title>
        {d.history?.length
          ? <Timeline items={d.history.map((h: any) => ({
            key: h.id,
            content: <><div>{h.from_name ? `${h.from_name} → ${h.to_name}` : `Tạo ở ${h.to_name}`}</div>
              <div style={{ fontSize: 12, color: 'var(--muted)' }}>{dt(h.changed_at)}{h.actor_name ? ` · ${h.actor_name}` : h.actor_type === 'system' ? ' · hệ thống' : ''}{h.seconds_in_from ? ` · ở ${h.from_name} ${duration(h.seconds_in_from)}` : ''}</div></>,
          }))} />
          : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="Chưa có" />}
      </>}

      <LoseDealModal open={mode === 'lost'} reasons={pickers?.reasons ?? []} onCancel={() => setMode(null)}
        onSubmit={(v) => run(api.post(`/deals/${id}/lost`, v), 'Đã đánh dấu thua')} />
      <Modal open={mode === 'edit'} title="Sửa cơ hội" okText="Lưu" cancelText="Hủy" onCancel={() => setMode(null)} onOk={saveEdit} confirmLoading={busy} destroyOnHidden>
        {d && <Form form={form} layout="vertical" preserve={false} initialValues={{
          title: d.title, amountVnd: Number(d.amount_vnd), expectedCloseDate: d.expected_close_date ? dayjs(d.expected_close_date) : undefined,
          probability: d.probability ?? undefined, ownerId: d.owner_id ?? undefined, note: d.note ?? '',
        }}>
          <Form.Item name="title" label="Tên cơ hội" rules={[{ required: true, message: 'Nhập tên' }]}><Input maxLength={200} /></Form.Item>
          <Form.Item name="amountVnd" label="Giá trị (₫)" extra={d.items?.length ? 'Tính từ sản phẩm' : undefined}><InputNumber min={0} disabled={!!d.items?.length} style={{ width: '100%' }} {...numInputProps(0)} /></Form.Item>
          <Space size={16} wrap>
            <Form.Item name="expectedCloseDate" label="Dự kiến chốt"><DatePicker format="DD/MM/YYYY" /></Form.Item>
            <Form.Item name="probability" label="Xác suất riêng (%)" extra="Để trống: theo giai đoạn"><InputNumber min={0} max={100} /></Form.Item>
          </Space>
          <Form.Item name="ownerId" label="Phụ trách"><Select allowClear showSearch optionFilterProp="label" options={(pickers?.users ?? []).map((u) => ({ value: u.id, label: u.full_name }))} /></Form.Item>
          <Form.Item name="note" label="Ghi chú"><Input.TextArea rows={3} maxLength={2000} /></Form.Item>
        </Form>}
      </Modal>
      <Modal open={mode === 'items'} title="Sản phẩm trong cơ hội" width={760} okText="Lưu" cancelText="Hủy" onCancel={() => setMode(null)} onOk={saveItems} confirmLoading={busy} destroyOnHidden>
        <Typography.Paragraph type="secondary" style={{ marginTop: 0 }}>Đơn giá lấy từ danh mục. Chiết khấu tối đa {unlimited ? 'không giới hạn (quyền quản lý)' : `${d?.max_discount_pct ?? 0}%`}.</Typography.Paragraph>
        <Table size="small" rowKey="id" pagination={false} dataSource={products.data} loading={products.loading} scroll={{ y: 340 }}
          columns={[
            { title: 'Sản phẩm', dataIndex: 'name', render: (v, p: any) => <>{v}<div style={{ fontSize: 12, color: 'var(--muted)' }}>{p.sku} · {stockText(p.stock)}</div></> },
            { title: 'Đơn giá', dataIndex: 'priceVnd', align: 'right', width: 120, render: vnd },
            { title: 'Số lượng', width: 100, render: (_, p: any) => <InputNumber size="small" min={0} step={qtyStep(decimalsFor(p.unit, p.trackStock))} precision={decimalsFor(p.unit, p.trackStock)} {...numInputProps(decimalsFor(p.unit, p.trackStock))}
              value={qty[p.id]?.quantity ?? 0} onChange={(v) => setQty({ ...qty, [p.id]: { quantity: Number(v ?? 0), discountPct: qty[p.id]?.discountPct ?? 0 } })} /> },
            { title: 'CK (%)', width: 90, render: (_, p: any) => <InputNumber size="small" min={0} max={unlimited ? 100 : d?.max_discount_pct} value={qty[p.id]?.discountPct ?? 0} disabled={!qty[p.id]?.quantity}
              onChange={(v) => setQty({ ...qty, [p.id]: { quantity: qty[p.id]?.quantity ?? 0, discountPct: Number(v ?? 0) } })} /> },
          ]} />
        <Typography.Paragraph style={{ marginTop: 12, textAlign: 'right' }}>Tạm tính: <b>{vnd(preview)}</b></Typography.Paragraph>
      </Modal>
    </Drawer>
  )
}
