import { useState } from 'react'
import { Alert, Button, Descriptions, Drawer, Form, Input, InputNumber, Modal, Select, Space, Spin, Switch, Table, Tag, Timeline, Typography } from 'antd'
import { PrinterOutlined } from '@ant-design/icons'
import { Link } from 'react-router-dom'
import { api, call } from '../../api'
import { can, useAuth } from '../../auth'
import { BrandLabel } from '../../components/BrandLogo'
import { dt, num, numInputProps, ORDER_SOURCE, ORDER_STATUS, PAYMENT_STATUS, StatusTag, vnd } from '../../format'
import { useLoad } from '../../useLoad'
import { OrderInvoiceBlock } from '../invoices/InvoiceDrawer'
import { LinesEditor, linesFrom, TotalsBlock, totalsOf, type LinesValue } from './LinesEditor'
import { METHOD_LABEL, PaymentQrModal, RecordPaymentModal, RefundModal } from '../payments/PaymentModals'
import { CustomFieldsCard } from '../../data/customFields'

type Mode = null | 'items' | 'shipping' | 'cancel' | 'pay' | 'refund' | 'qr'

/** Hộp hủy đơn: bắt chọn lý do, lý do cần ghi chú thì bắt ghi chú. */
export function CancelOrderModal({ open, order, onCancel, onDone }: { open: boolean; order: any; onCancel: () => void; onDone: () => void }) {
  const reasons = useLoad<{ id: string; label: string; needs_note: boolean }[]>(open ? '/orders/cancel-reasons' : null)
  const [form] = Form.useForm()
  const [busy, setBusy] = useState(false)
  const reasonId = Form.useWatch('reasonId', form)
  const needsNote = reasons.data?.find((r) => r.id === reasonId)?.needs_note
  const ok = async () => {
    let v: any
    try { v = await form.validateFields() } catch { return }
    setBusy(true)
    try { if (await call(api.post(`/orders/${order.id}/cancel`, { reasonId: v.reasonId, note: v.note || undefined }), 'Đã hủy đơn')) onDone() } finally { setBusy(false) }
  }
  const stockNote = order?.status === 'shipping' ? 'Hàng đã xuất sẽ được nhập lại kho.' : order?.status === 'confirmed' ? 'Hàng đang giữ cho đơn sẽ được nhả ra.' : null
  return (
    <Modal open={open} title={`Hủy đơn ${order?.code ?? ''}`} okText="Hủy đơn" okButtonProps={{ danger: true }} cancelText="Đóng" onCancel={onCancel} onOk={ok} confirmLoading={busy} destroyOnHidden>
      {stockNote && <Alert type="info" showIcon style={{ marginBottom: 12 }} title={stockNote} />}
      <Form form={form} layout="vertical" preserve={false}>
        <Form.Item name="reasonId" label="Lý do hủy" rules={[{ required: true, message: 'Chọn lý do hủy' }]}>
          <Select className="cancel-reason" options={(reasons.data ?? []).map((r) => ({ value: r.id, label: r.label }))} loading={reasons.loading} />
        </Form.Item>
        <Form.Item name="note" label="Ghi chú" rules={[{ required: !!needsNote, message: 'Lý do này cần ghi chú' }]}><Input.TextArea rows={2} maxLength={1000} /></Form.Item>
      </Form>
    </Modal>
  )
}

/** Chi tiết đơn: dòng hàng, tổng tiền, thanh toán, lịch sử; thao tác theo trạng thái (xác nhận, giao, hoàn thành, hủy). */
export function OrderDrawer({ id, onClose, onChanged }: { id: string | null; onClose: () => void; onChanged: () => void }) {
  const { me } = useAuth()
  const write = can(me, 'order:write')
  const record = can(me, 'payment:record')
  const { data: o, loading, error, reload } = useLoad<any>(id ? `/orders/${id}` : null)
  const [mode, setMode] = useState<Mode>(null)
  const [busy, setBusy] = useState(false)
  const [lines, setLines] = useState<{ value: LinesValue; known: any[] } | null>(null)
  const [linesOk, setLinesOk] = useState(false)
  const [form] = Form.useForm()

  const run = async (p: Promise<any>, ok: string) => {
    setBusy(true)
    try { if (await call(p, ok)) { setMode(null); void reload(); onChanged() } } finally { setBusy(false) }
  }
  const act = (action: string, ok: string) => run(api.post(`/orders/${id}/${action}`, {}), ok)
  const openShipping = () => {
    form.setFieldsValue({ recipientName: o.recipient_name, recipientPhone: o.recipient_phone, shipAddress: o.ship_address, note: o.note, cod: o.cod, shippingFeeVnd: o.shipping_fee_vnd })
    setMode('shipping')
  }
  const saveShipping = async () => {
    let v: any
    try { v = await form.validateFields() } catch { return }
    const body: any = { note: v.note ?? null }
    if (['draft', 'confirmed'].includes(o.status)) Object.assign(body, { recipientName: v.recipientName ?? null, recipientPhone: v.recipientPhone || null, shipAddress: v.shipAddress ?? null, cod: !!v.cod, shippingFeeVnd: v.shippingFeeVnd ?? 0 })
    await run(api.patch(`/orders/${id}`, body), 'Đã lưu')
  }
  const done = () => { setMode(null); void reload(); onChanged() }

  const editable = o && ['draft', 'confirmed'].includes(o.status)
  return (
    <Drawer open={!!id} onClose={onClose} size={820} className="order-drawer" destroyOnHidden
      title={o ? <Space wrap>{`Đơn ${o.code}`}<StatusTag map={ORDER_STATUS} value={o.status} />{o.status !== 'draft' && o.status !== 'cancelled' && <StatusTag map={PAYMENT_STATUS} value={o.payment_status} />}</Space> : 'Đơn hàng'}
      extra={o && <Space wrap>
        <Button icon={<PrinterOutlined />} onClick={() => window.open(`/orders/${o.id}/print`, '_blank')}>In phiếu</Button>
        {write && o.status === 'draft' && <Button type="primary" loading={busy} onClick={() => act('confirm', 'Đã xác nhận đơn, hàng đã được giữ')}>Xác nhận</Button>}
        {write && o.status === 'confirmed' && <Button type="primary" loading={busy} onClick={() => act('ship', 'Đã xuất kho, đơn đang giao')}>Giao hàng</Button>}
        {write && o.status === 'confirmed' && <Button loading={busy} onClick={() => act('complete', 'Đơn hoàn thành')}>Bán tại quầy</Button>}
        {write && o.status === 'shipping' && <Button type="primary" loading={busy} onClick={() => act('complete', 'Đơn hoàn thành')}>Đã giao xong</Button>}
      </Space>}>
      {loading && !o ? <Spin /> : error ? <Alert type="error" title={error} /> : o && <>
        {o.status === 'draft' && <Alert type="info" showIcon style={{ marginBottom: 12 }} title="Đơn nháp chưa giữ hàng. Xác nhận để chốt giá và giữ hàng trong kho." />}
        {o.status === 'cancelled' && <Alert type="warning" showIcon style={{ marginBottom: 12 }} title={`Đã hủy: ${o.cancel_reason_label ?? ''}${o.cancel_note ? `. ${o.cancel_note}` : ''}`} />}
        {o.status !== 'cancelled' && (record || o.paid_vnd > 0) && <Space wrap style={{ marginBottom: 12, marginRight: 8 }}>
          {o.due_vnd > 0 && <Button type="primary" ghost onClick={() => setMode('qr')}>QR thanh toán</Button>}
          {record && <Button onClick={() => setMode('pay')}>Thu tiền</Button>}
          {can(me, 'payment:refund') && o.paid_vnd > 0 && <Button onClick={() => setMode('refund')}>Hoàn tiền</Button>}
        </Space>}
        {write && <Space wrap style={{ marginBottom: 12 }}>
          {o.status === 'draft' && <Button onClick={() => { setLines(linesFrom(o)); setMode('items') }}>Sửa hàng</Button>}
          {o.status !== 'cancelled' && <Button onClick={openShipping}>{editable ? 'Sửa giao hàng, ghi chú' : 'Sửa ghi chú'}</Button>}
          {o.status === 'confirmed' && <Button loading={busy} onClick={() => act('draft', 'Đơn đã về nháp, hàng giữ đã được nhả')}>Về nháp để sửa</Button>}
          {['draft', 'confirmed', 'shipping'].includes(o.status) && <Button danger onClick={() => setMode('cancel')}>Hủy đơn</Button>}
        </Space>}
        <Descriptions size="small" column={2} bordered items={[
          { key: 'c', label: 'Khách hàng', children: <Link to={`/contacts/${o.contact?.id}`}>{o.contact?.full_name}</Link> },
          { key: 'src', label: 'Nguồn', children: <>{['shopee', 'tiktok_shop'].includes(o.source) ? <BrandLabel id={o.source}>{ORDER_SOURCE[o.source]}</BrandLabel> : ORDER_SOURCE[o.source] ?? o.source}{o.quote && <> · <Link to={`/sales/quotes?open=${o.quote.id}`}>{o.quote.code}</Link></>}{o.deal && <> · {o.deal.title}</>}</> },
          { key: 'r', label: 'Người nhận', children: [o.recipient_name, o.recipient_phone].filter(Boolean).join(' · ') || '—' },
          { key: 'cod', label: 'Thu hộ (COD)', children: o.cod ? 'Có' : 'Không' },
          { key: 'a', label: 'Địa chỉ giao', span: 2, children: o.ship_address || '—' },
          { key: 'b', label: 'Kho bán', children: o.branch?.name ?? '—' },
          { key: 'o', label: 'Phụ trách', children: o.owner?.full_name ?? '—' },
          ...(o.note ? [{ key: 'n', label: 'Ghi chú', span: 2, children: o.note }] : []),
        ]} />
        <CustomFieldsCard entity="order" recordId={o.id} values={o.custom} saveUrl={`/orders/${id}`} canWrite={!!(write && o.status !== 'cancelled')} onSaved={() => { void reload() }} />
        <Table size="small" rowKey="id" pagination={false} dataSource={o.items} style={{ marginTop: 16 }} className="order-items"
          columns={[
            { title: 'Sản phẩm', dataIndex: 'product_name', render: (v, i: any) => <>{v}<div style={{ fontSize: 12, color: 'var(--muted)' }}>{i.sku}</div></> },
            { title: 'SL', dataIndex: 'quantity', width: 70, align: 'right', render: (v, i: any) => `${num(v, 3)} ${i.unit}` },
            { title: 'Đơn giá', dataIndex: 'unit_price_vnd', width: 120, align: 'right', render: (v) => vnd(v) },
            { title: 'CK', dataIndex: 'discount_pct', width: 70, align: 'right', render: (v) => (v ? `${v}%` : '') },
            { title: 'VAT', dataIndex: 'vat_rate', width: 60, align: 'right', render: (v) => `${v}%` },
            { title: 'Thành tiền', dataIndex: 'line_total_vnd', width: 130, align: 'right', render: (v) => vnd(v) },
          ]} />
        <TotalsBlock t={totalsOf(o)} />
        {o.status !== 'draft' && <Descriptions size="small" column={2} style={{ marginTop: 8 }} items={[
          { key: 'p', label: 'Đã thu', children: vnd(o.paid_vnd) }, { key: 'd', label: 'Còn phải thu', children: <b className="order-due">{vnd(o.due_vnd)}</b> },
        ]} />}
        <OrderInvoiceBlock order={o} onChanged={onChanged} />
        {o.payments?.length > 0 && <>
          <Typography.Title level={5} style={{ marginTop: 16 }}>Thanh toán</Typography.Title>
          <Table size="small" rowKey="id" pagination={false} dataSource={o.payments} className="order-payments" columns={[
            { title: 'Thời gian', dataIndex: 'paid_at', width: 140, render: (v) => dt(v) },
            { title: 'Khoản', dataIndex: 'method', width: 150, render: (v, p: any) => <>{p.kind === 'refund' ? <Tag color="red">Hoàn</Tag> : null}{METHOD_LABEL[v] ?? v}{p.provider !== 'manual' && <div style={{ fontSize: 12, color: 'var(--muted)' }}><BrandLabel id={p.provider} size={13} gap={4}>{p.provider}</BrandLabel></div>}</> },
            { title: 'Ghi chú', dataIndex: 'note', ellipsis: true, render: (v, p: any) => <>{v}{p.recorded_by_name && <div style={{ fontSize: 12, color: 'var(--muted)' }}>{p.recorded_by_name}</div>}</> },
            { title: 'Số tiền', dataIndex: 'amount_vnd', width: 130, align: 'right', render: (v, p: any) => p.kind === 'refund' ? `−${vnd(v)}` : vnd(v) },
          ]} />
        </>}
        <Typography.Title level={5} style={{ marginTop: 16 }}>Lịch sử</Typography.Title>
        <Timeline items={o.history.map((h: any) => ({
          key: h.id, content: <><StatusTag map={ORDER_STATUS} value={h.to_status} /> {dt(h.changed_at)} · {h.actor_type === 'agent' ? 'AI' : h.actor_name ?? (h.actor_type === 'integration' ? 'Hệ thống thanh toán' : 'Hệ thống')}{h.note ? <div style={{ color: 'var(--muted)' }}>{h.note}</div> : null}</>,
        }))} />
      </>}

      <Modal open={mode === 'items'} title="Sửa hàng trong đơn" width={860} okText="Lưu" cancelText="Hủy" onCancel={() => setMode(null)} confirmLoading={busy} destroyOnHidden
        okButtonProps={{ disabled: !linesOk }} onOk={() => lines && run(api.patch(`/orders/${id}`, { items: lines.value.items, discountVnd: lines.value.discountVnd ?? 0, shippingFeeVnd: lines.value.shippingFeeVnd ?? 0 }), 'Đã lưu đơn')}>
        {lines && <LinesEditor value={lines.value} known={lines.known} onChange={(value) => setLines({ ...lines, value })} onValidity={setLinesOk} />}
      </Modal>
      <Modal open={mode === 'shipping'} title="Giao hàng và ghi chú" okText="Lưu" cancelText="Hủy" onCancel={() => setMode(null)} onOk={saveShipping} confirmLoading={busy} forceRender>
        <Form form={form} layout="vertical">
          {editable && <>
            <Space.Compact block>
              <Form.Item name="recipientName" label="Người nhận" style={{ width: '55%' }}><Input maxLength={120} /></Form.Item>
              <Form.Item name="recipientPhone" label="SĐT người nhận" style={{ width: '45%' }}><Input maxLength={20} /></Form.Item>
            </Space.Compact>
            <Form.Item name="shipAddress" label="Địa chỉ giao"><Input.TextArea rows={2} maxLength={500} /></Form.Item>
            <Space size={24}>
              <Form.Item name="shippingFeeVnd" label="Phí giao hàng (₫)"><InputNumber min={0} style={{ width: 160 }} {...numInputProps(0)} /></Form.Item>
              <Form.Item name="cod" label="Thu hộ (COD)" valuePropName="checked"><Switch /></Form.Item>
            </Space>
          </>}
          <Form.Item name="note" label="Ghi chú"><Input.TextArea rows={2} maxLength={2000} /></Form.Item>
        </Form>
      </Modal>
      <CancelOrderModal open={mode === 'cancel'} order={o} onCancel={() => setMode(null)} onDone={done} />
      <RecordPaymentModal open={mode === 'pay'} order={o} onClose={() => setMode(null)} onDone={done} />
      <RefundModal open={mode === 'refund'} order={o} onClose={() => setMode(null)} onDone={done} />
      <PaymentQrModal open={mode === 'qr'} order={o} onClose={() => { setMode(null); void reload() }} />
    </Drawer>
  )
}
