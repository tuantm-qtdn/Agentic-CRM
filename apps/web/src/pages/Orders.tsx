import { useState } from 'react'
import { Alert, Button, Form, InputNumber, Modal, Select, Table, Tag, Typography } from 'antd'
import { PlusOutlined } from '@ant-design/icons'
import { Link } from 'react-router-dom'
import { api, call } from '../api'
import { can, useAuth } from '../auth'
import { dt, ORDER_STATUS, StatusTag, stockText, vnd } from '../format'
import { useLoad } from '../useLoad'
import { useRealtime } from '../realtime'
import { ContactSelect, ListPage, useServerList, type ListColumn } from '../templates'

type Product = { id: string; sku: string; name: string; priceVnd: number; stock: number | null }

export default function Orders() {
  const { me } = useAuth()
  const [open, setOpen] = useState(false)
  const list = useServerList<any>('/orders', { filters: ['status'] })
  const reload = list.reload
  const products = useLoad<Product[]>(open ? '/products/picker?limit=200' : null)
  useRealtime((e) => { if (e.type.startsWith('order.') || e.type.startsWith('payment.')) void reload() })
  const [contactId, setContactId] = useState<string>()
  const [qty, setQty] = useState<Record<string, number>>({})
  const [pay, setPay] = useState<any>(null)
  const items = Object.entries(qty).filter(([, q]) => q > 0).map(([productId, quantity]) => ({ productId, quantity }))
  // Chỉ để xem trước; tổng tiền thật do server tính từ giá trong DB
  const preview = items.reduce((a, i) => a + (products.data?.find((p) => p.id === i.productId)?.priceVnd ?? 0) * i.quantity, 0)
  const create = async () => {
    if (await call(api.post('/orders', { contactId, items }), 'Đã tạo đơn')) { setOpen(false); setQty({}); setContactId(undefined); void reload() }
  }
  const payLink = async (code: string) => { const r = await call(api.post(`/orders/${code}/payment-link`, {})); if (r) setPay({ code, ...r }) }
  const columns: ListColumn<any>[] = [
    { key: 'code', title: 'Mã đơn', dataIndex: 'code', width: 150, sortable: true },
    { key: 'full_name', title: 'Khách hàng', dataIndex: 'full_name', render: (v, r: any) => r.contact_id ? <Link to={`/contacts/${r.contact_id}`}>{v}</Link> : v },
    { key: 'total_vnd', title: 'Tổng tiền', dataIndex: 'total_vnd', align: 'right', width: 150, sortable: true, render: vnd },
    { key: 'status', title: 'Trạng thái', dataIndex: 'status', width: 140, render: (v) => <StatusTag map={ORDER_STATUS} value={v} /> },
    { key: 'created_by_type', title: 'Tạo bởi', dataIndex: 'created_by_type', width: 110, render: (v) => v === 'agent' ? <Tag color="purple">AI</Tag> : 'Nhân viên' },
    { key: 'created_at', title: 'Thời gian', dataIndex: 'created_at', width: 150, sortable: true, render: dt },
    { key: 'act', width: 140, render: (_, o: any) => o.status === 'draft' && can(me, 'order:write') && <Button size="small" onClick={() => payLink(o.code)}>Link thanh toán</Button> },
  ]
  return (
    <>
      <ListPage title="Đơn hàng" sub="Giá và tồn kho luôn lấy từ danh mục sản phẩm, kể cả đơn do AI tạo" gridKey="orders" list={list} columns={columns}
        searchPlaceholder="Mã đơn, tên hoặc SĐT khách"
        filters={<Select allowClear placeholder="Trạng thái" style={{ width: 150 }} value={list.params.status}
          options={Object.entries(ORDER_STATUS).map(([value, [label]]) => ({ value, label }))} onChange={(status) => list.set({ status })} />}
        actions={can(me, 'order:write') && <Button type="primary" icon={<PlusOutlined />} onClick={() => setOpen(true)}>Tạo đơn</Button>} />
      <Modal title="Tạo đơn hàng" open={open} width={720} onOk={create} okText="Tạo đơn" okButtonProps={{ disabled: !contactId || !items.length }} onCancel={() => setOpen(false)} cancelText="Hủy" destroyOnHidden>
        <Form layout="vertical">
          <Form.Item label="Khách hàng" required>
            <ContactSelect value={contactId} onChange={setContactId} />
          </Form.Item>
        </Form>
        <Table size="small" rowKey="id" pagination={false} dataSource={products.data} scroll={{ y: 320 }}
          columns={[
            { title: 'Sản phẩm', dataIndex: 'name', render: (v, p) => <>{v}<div style={{ fontSize: 12, color: 'var(--muted)' }}>{p.sku} · {stockText(p.stock)}</div></> },
            { title: 'Đơn giá', dataIndex: 'priceVnd', align: 'right', width: 130, render: vnd },
            { title: 'Số lượng', width: 110, render: (_, p) => <InputNumber size="small" min={0} max={p.stock ?? undefined} value={qty[p.id] ?? 0} onChange={(v) => setQty({ ...qty, [p.id]: Number(v ?? 0) })} /> },
          ]} />
        <Typography.Paragraph style={{ marginTop: 12, textAlign: 'right' }}>Tạm tính: <b>{vnd(preview)}</b></Typography.Paragraph>
      </Modal>
      <Modal title={`Thanh toán đơn ${pay?.code ?? ''}`} open={!!pay} footer={null} onCancel={() => setPay(null)}>
        {pay && <>
          <Tag>{pay.provider}</Tag>
          {pay.payUrl && <p style={{ marginTop: 12 }}><a href={pay.payUrl} target="_blank" rel="noreferrer">{pay.payUrl}</a></p>}
          {pay.qrPayload && <Alert style={{ marginTop: 12, wordBreak: 'break-all' }} type="info" title="Chuỗi VietQR" description={pay.qrPayload} />}
        </>}
      </Modal>
    </>
  )
}
