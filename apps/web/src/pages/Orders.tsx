import { useEffect, useState } from 'react'
import { Alert, Button, DatePicker, Drawer, Form, Input, Select, Space, Switch, Tag } from 'antd'
import { PlusOutlined } from '@ant-design/icons'
import { Link, useSearchParams } from 'react-router-dom'
import dayjs from 'dayjs'
import { api, errorText } from '../api'
import { can, useAuth } from '../auth'
import { message } from '../feedback'
import { BrandLabel } from '../components/BrandLogo'
import { dt, ORDER_SOURCE, ORDER_STATUS, PAYMENT_STATUS, PLATFORM, StatusTag, vnd } from '../format'
import { useLoad } from '../useLoad'
import { useRealtime } from '../realtime'
import { ContactSelect, ListPage, useServerList, type ListColumn } from '../templates'
import { LinesEditor, type LinesValue } from './orders/LinesEditor'
import { OrderDrawer } from './orders/OrderDrawer'
import { useCustomListParts } from '../data/customFields'
import { CreateCustomInputs, customForCreate } from '../data/customFields'

const ORDER_LOAD_TIMEOUT = 20_000

type Counts = { draft: number; confirmed: number; shipping: number; due: number; dueVnd: number }

/** Tạo đơn: chọn khách, thêm hàng (giá do server tính), thông tin giao hàng. Lưu nháp hoặc tạo và xác nhận luôn. */
export function CreateOrderDrawer({ open, onClose, onCreated, contactId }: { open: boolean; onClose: () => void; onCreated: (id: string) => void; contactId?: string }) {
  const [form] = Form.useForm()
  const [lines, setLines] = useState<LinesValue>({ items: [] })
  const [ok, setOk] = useState(false)
  const [busy, setBusy] = useState<null | 'draft' | 'confirm'>(null)
  const reset = () => { form.resetFields(); setLines({ items: [] }) }
  // Mở từ hộp thư: chọn sẵn khách của hội thoại
  useEffect(() => { if (open && contactId) form.setFieldsValue({ contactId }) }, [open, contactId]) // eslint-disable-line react-hooks/exhaustive-deps
  const save = async (confirm: boolean) => {
    let v: any
    try { v = await form.validateFields() } catch { return }
    setBusy(confirm ? 'confirm' : 'draft')
    try {
      const o = (await api.post('/orders', { ...v, recipientName: v.recipientName || undefined, recipientPhone: v.recipientPhone || undefined, shipAddress: v.shipAddress || undefined, note: v.note || undefined, custom: customForCreate(v.custom), ...lines })).data
      if (confirm) {
        try { await api.post(`/orders/${o.id}/confirm`, {}); message.success(`Đã tạo và xác nhận đơn ${o.code}`) }
        catch (e) { message.warning(`Đã lưu nháp đơn ${o.code} nhưng chưa xác nhận được: ${errorText(e)}`) }
      } else message.success(`Đã lưu nháp đơn ${o.code}`)
      reset(); onCreated(o.id)
    } catch (e) { message.error(errorText(e)) } finally { setBusy(null) }
  }
  return (
    <Drawer open={open} onClose={onClose} size={900} title="Tạo đơn hàng" className="create-order" destroyOnHidden afterOpenChange={(v) => { if (!v) reset() }}
      extra={<Space>
        <Button onClick={() => save(false)} loading={busy === 'draft'} disabled={!ok || !!busy}>Lưu nháp</Button>
        <Button type="primary" onClick={() => save(true)} loading={busy === 'confirm'} disabled={!ok || !!busy}>Tạo và xác nhận</Button>
      </Space>}>
      <Form form={form} layout="vertical">
        <Form.Item name="contactId" label="Khách hàng" rules={[{ required: true, message: 'Chọn khách hàng' }]}><ContactSelect className="order-contact" /></Form.Item>
        <LinesEditor value={lines} onChange={setLines} onValidity={setOk} />
        <Space.Compact block style={{ marginTop: 16 }}>
          <Form.Item name="recipientName" label="Người nhận" style={{ width: '55%' }}><Input maxLength={120} placeholder="Bỏ trống: tên khách" /></Form.Item>
          <Form.Item name="recipientPhone" label="SĐT người nhận" style={{ width: '45%' }}><Input maxLength={20} placeholder="Bỏ trống: SĐT khách" /></Form.Item>
        </Space.Compact>
        <Form.Item name="shipAddress" label="Địa chỉ giao"><Input.TextArea rows={2} maxLength={500} placeholder="Bỏ trống: địa chỉ trong hồ sơ khách" /></Form.Item>
        <Space size={24} align="start">
          <Form.Item name="cod" label="Thu hộ (COD)" valuePropName="checked"><Switch /></Form.Item>
          <Form.Item name="note" label="Ghi chú" style={{ width: 520 }}><Input.TextArea rows={1} maxLength={2000} /></Form.Item>
        </Space>
      <CreateCustomInputs entity="order" />
      </Form>
    </Drawer>
  )
}

/** M5: danh sách đơn có lọc nhanh theo trạng thái, công nợ; chi tiết đơn mở trong ngăn kéo (?open=). */
export default function Orders() {
  const { me } = useAuth()
  const [sp, setSp] = useSearchParams()
  const list = useServerList<any>('/orders', { filters: ['status', 'paymentStatus', 'source', 'owner', 'from', 'to', 'cf'], timeout: ORDER_LOAD_TIMEOUT })
  const cfx = useCustomListParts<any>('order', list)
  const p = list.params
  const counts = useLoad<Counts>('/orders/counts', undefined, ORDER_LOAD_TIMEOUT)
  const mp = useLoad<{ counts: { needsMatching: number } }>('/marketplaces', undefined, ORDER_LOAD_TIMEOUT)
  const [creating, setCreating] = useState(false)
  const openId = sp.get('open')
  const setOpen = (id: string | null) => setSp((prev) => { const n = new URLSearchParams(prev); if (id) n.set('open', id); else n.delete('open'); return n }, { replace: true })
  const refresh = () => { void list.reload(); void counts.reload(); void mp.reload() }
  useRealtime((e) => { if (e.type.startsWith('order.') || e.type.startsWith('payment.')) refresh() })

  const columns: ListColumn<any>[] = [
    { key: 'code', title: 'Mã đơn', dataIndex: 'code', width: 150, sortable: true },
    { key: 'full_name', title: 'Khách hàng', dataIndex: 'full_name', width: 220, render: (v, r: any) => <><Link to={`/contacts/${r.contact_id}`} onClick={(e) => e.stopPropagation()}>{v}</Link>{r.phone && <div style={{ fontSize: 12, color: 'var(--muted)' }}>{r.phone}</div>}</> },
    { key: 'total_vnd', title: 'Tổng tiền', dataIndex: 'total_vnd', align: 'right', width: 140, sortable: true, render: (v) => vnd(v) },
    { key: 'status', title: 'Trạng thái', dataIndex: 'status', width: 130, render: (v) => <StatusTag map={ORDER_STATUS} value={v} /> },
    { key: 'payment_status', title: 'Thanh toán', dataIndex: 'payment_status', width: 170, render: (v, r: any) => r.status === 'draft' || r.status === 'cancelled' ? '—' : <>
      <StatusTag map={PAYMENT_STATUS} value={v} />{v === 'partial' && <div style={{ fontSize: 12, color: 'var(--muted)' }}>còn {vnd(Number(r.total_vnd) - Number(r.paid_vnd))}</div>}{r.cod && <Tag>COD</Tag>}
    </> },
    { key: 'source', title: 'Nguồn', dataIndex: 'source', width: 110, render: (v) => v === 'chat' ? <Tag color="purple">AI chat</Tag> : PLATFORM[v] ? <BrandLabel id={v}>{PLATFORM[v][0]}</BrandLabel> : ORDER_SOURCE[v] ?? v },
    { key: 'owner_name', title: 'Phụ trách', dataIndex: 'owner_name', width: 140 },
    { key: 'branch_name', title: 'Kho bán', dataIndex: 'branch_name', width: 130 },
    { key: 'created_at', title: 'Ngày tạo', dataIndex: 'created_at', width: 150, sortable: true, render: (v) => dt(v) },
  ]
  const chip = (label: string, value: number | undefined, patch: Record<string, string | undefined>, active: boolean, extra?: string) => (
    <Button size="small" type={active ? 'primary' : 'default'} onClick={() => list.set(active ? Object.fromEntries(Object.keys(patch).map((k) => [k, undefined])) : patch)}>
      {label}: <b style={{ marginLeft: 4 }}>{value ?? (counts.loading ? '…' : '—')}</b>{extra && <span style={{ marginLeft: 4 }}>({extra})</span>}
    </Button>
  )
  return (
    <>
      <ListPage title="Đơn hàng" sub="Giá, VAT và tồn kho luôn lấy từ danh mục sản phẩm, kể cả đơn do AI tạo" gridKey="orders" list={list} columns={[...columns, ...cfx.columns]}
        toolbarBelowTitle horizontalScroll searchWidth={206} searchPlaceholder="Mã đơn, tên hoặc SĐT khách" onRowClick={(r) => setOpen(r.id)}
        titleExtra={can(me, 'order:write') && <Button type="primary" icon={<PlusOutlined />} onClick={() => setCreating(true)}>Tạo đơn</Button>}
        above={<>{!!mp.data?.counts.needsMatching && <Alert type="warning" showIcon style={{ marginBottom: 12 }} className="mp-needs-matching"
          title={<>{mp.data.counts.needsMatching} đơn sàn TMĐT có sản phẩm chưa khớp nên chưa vào danh sách và chưa trừ kho. <Link to="/marketplaces">Khớp sản phẩm</Link></>} />}
        {counts.error && <Alert type="warning" showIcon title={`Không tải được thống kê đơn hàng. ${counts.error}`} style={{ marginBottom: 12 }}
          action={<Button size="small" onClick={() => { void counts.reload() }}>Tải lại thống kê</Button>} />}
        <Space wrap style={{ marginBottom: 12 }} className="order-counts">
          {chip('Nháp', counts.data?.draft, { status: 'draft', paymentStatus: undefined }, p.status === 'draft')}
          {chip('Chờ giao', counts.data?.confirmed, { status: 'confirmed', paymentStatus: undefined }, p.status === 'confirmed')}
          {chip('Đang giao', counts.data?.shipping, { status: 'shipping', paymentStatus: undefined }, p.status === 'shipping')}
          {chip('Còn nợ', counts.data?.due, { paymentStatus: 'due', status: undefined }, p.paymentStatus === 'due', counts.data ? vnd(counts.data.dueVnd) : undefined)}
        </Space></>}
        filters={<>
          {cfx.filter}
          <Select allowClear placeholder="Trạng thái" style={{ width: 132 }} value={p.status} className="order-status-filter"
            options={[{ value: 'open', label: 'Đang xử lý' }, ...Object.entries(ORDER_STATUS).map(([value, [label]]) => ({ value, label }))]} onChange={(status) => list.set({ status })} />
          <Select allowClear placeholder="Thanh toán" style={{ width: 132 }} value={p.paymentStatus}
            options={[{ value: 'due', label: 'Còn nợ' }, ...Object.entries(PAYMENT_STATUS).map(([value, [label]]) => ({ value, label }))]} onChange={(paymentStatus) => list.set({ paymentStatus })} />
          <Select allowClear placeholder="Nguồn" style={{ width: 112 }} value={p.source} options={Object.entries(ORDER_SOURCE).map(([value, label]) => ({ value, label: PLATFORM[value] ? <BrandLabel id={value} size={14}>{label}</BrandLabel> : label }))} onChange={(source) => list.set({ source })} />
          <Select allowClear placeholder="Phụ trách" style={{ width: 112 }} value={p.owner} options={[{ value: 'me', label: 'Của tôi' }]} onChange={(owner) => list.set({ owner })} />
          <DatePicker.RangePicker style={{ width: 254, maxWidth: '100%' }} placeholder={['Từ ngày', 'Đến ngày']} format="DD/MM/YYYY" value={p.from && p.to ? [dayjs(p.from), dayjs(p.to)] : null}
            onChange={(r) => list.set({ from: r?.[0]?.format('YYYY-MM-DD'), to: r?.[1]?.format('YYYY-MM-DD') })} />
        </>} />
      <CreateOrderDrawer open={creating} onClose={() => setCreating(false)} onCreated={(id) => { setCreating(false); refresh(); setOpen(id) }} />
      <OrderDrawer id={openId} onClose={() => setOpen(null)} onChanged={refresh} />
    </>
  )
}
