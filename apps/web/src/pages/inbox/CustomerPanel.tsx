import { useState } from 'react'
import { Link } from 'react-router-dom'
import { Button, DatePicker, Descriptions, Empty, Form, Input, Modal, Space, Tag, Typography } from 'antd'
import { FileAddOutlined, QrcodeOutlined, ShoppingCartOutlined, CheckSquareOutlined, CustomerServiceOutlined } from '@ant-design/icons'
import { useNavigate } from 'react-router-dom'
import dayjs from 'dayjs'
import { api, call } from '../../api'
import { can, useAuth } from '../../auth'
import { d, ORDER_STATUS, PAYMENT_STATUS, StatusTag, vnd } from '../../format'
import { useLoad } from '../../useLoad'
import { CreateOrderDrawer } from '../Orders'
import { CreateDrawer as CreateTicketDrawer } from '../Tickets'

type Order = { id: string; code: string; status: string; payment_status: string; total_vnd: number; paid_vnd: number; created_at: string }

/**
 * Cột khách bên cạnh chat (IB-09): thẻ khách rút gọn, đơn gần nhất và công nợ; tạo lead, đơn, việc,
 * gửi link/QR thanh toán mà không rời hộp thư. Nội dung thanh toán điền sẵn vào ô trả lời để nhân viên xem lại rồi gửi.
 */
export function CustomerPanel({ contactId, channel, conversationId, onComposer }: { contactId: string; channel: string; conversationId?: string; onComposer: (text: string) => void }) {
  const { me } = useAuth()
  const nav = useNavigate()
  const c = useLoad<any>(`/contacts/${contactId}`)
  const orders = useLoad<{ items: Order[] }>(can(me, 'order:read') ? '/orders' : null, { contactId, pageSize: 5, sort: 'created_at:desc' })
  const [modal, setModal] = useState<null | 'lead' | 'task' | 'order' | 'ticket'>(null)
  const [form] = Form.useForm()

  if (c.error) return <Empty description="Khách này ngoài phạm vi dữ liệu của bạn" />
  const k = c.data
  const due = (orders.data?.items ?? []).filter((o) => !['draft', 'cancelled'].includes(o.status) && Number(o.total_vnd) > Number(o.paid_vnd))
  const sendQr = async (o: Order) => {
    const r = await call(api.post(`/orders/${o.id}/payment-request`, {}))
    if (!r) return
    const amount = vnd(r.amountVnd)
    const lines = [`Dạ anh/chị thanh toán đơn ${r.orderCode}, số tiền ${amount}.`]
    if (r.payUrl) lines.push(`Link thanh toán: ${r.payUrl}`)
    else if (r.account?.accountNo) lines.push(`Chuyển khoản: ${r.account.accountName ?? ''} - STK ${r.account.accountNo}${r.account.bankBin ? ` (ngân hàng ${r.account.bankBin})` : ''}, nội dung: ${r.orderCode}`)
    onComposer(lines.join('\n'))
  }

  return (
    <div className="customer-panel" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      {k && <>
        <div>
          <Typography.Title level={5} style={{ margin: 0 }}><Link to={`/contacts/${contactId}`}>{k.full_name}</Link></Typography.Title>
          <Space size={4} wrap style={{ marginTop: 4 }}>
            {k.phone && <Tag>{k.phone}</Tag>}
            {k.owner && <Tag color="blue">Phụ trách: {k.owner.full_name}</Tag>}
            {(k.tags ?? []).slice(0, 4).map((t: string) => <Tag key={t}>{t}</Tag>)}
          </Space>
        </div>
        <Descriptions size="small" column={1} items={[
          { key: 'n', label: 'Số đơn', children: k.stats?.orderCount ?? 0 },
          { key: 's', label: 'Đã mua', children: vnd(k.stats?.totalSpentVnd ?? 0) },
          { key: 'l', label: 'Đơn gần nhất', children: d(k.stats?.lastOrderAt) },
          ...(due.length ? [{ key: 'due', label: 'Còn nợ', children: <b style={{ color: '#cf1322' }}>{vnd(due.reduce((a, o) => a + Number(o.total_vnd) - Number(o.paid_vnd), 0))}</b> }] : []),
        ]} />
      </>}
      <Space wrap>
        {can(me, 'lead:write') && <Button size="small" icon={<FileAddOutlined />} onClick={() => { form.resetFields(); setModal('lead') }}>Tạo lead</Button>}
        {can(me, 'order:write') && <Button size="small" icon={<ShoppingCartOutlined />} onClick={() => setModal('order')}>Tạo đơn</Button>}
        {can(me, 'task:write') && <Button size="small" icon={<CheckSquareOutlined />} onClick={() => { form.resetFields(); setModal('task') }}>Tạo việc</Button>}
        {can(me, 'ticket:write') && <Button size="small" icon={<CustomerServiceOutlined />} onClick={() => setModal('ticket')}>Tạo ticket</Button>}
      </Space>
      {orders.data && <div className="panel-orders" style={{ marginTop: 12 }}>
        <b>Đơn gần đây</b>
        {orders.data.items.length === 0 ? <div style={{ color: 'var(--muted)', fontSize: 12, padding: '6px 0' }}>Chưa có đơn</div> : orders.data.items.map((o) => (
          <div key={o.id} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 0', borderBottom: '1px solid var(--line2)' }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <Link to={`/orders?open=${o.id}`}>{o.code}</Link>
              <div><Space size={4} wrap><StatusTag map={ORDER_STATUS} value={o.status} /><StatusTag map={PAYMENT_STATUS} value={o.payment_status} /><span>{vnd(o.total_vnd)}</span></Space></div>
            </div>
            {due.includes(o) && <Button size="small" icon={<QrcodeOutlined />} onClick={() => sendQr(o)}>Gửi QR</Button>}
          </div>
        ))}
      </div>}

      <Modal title="Tạo lead từ hội thoại" open={modal === 'lead'} okText="Tạo lead" cancelText="Hủy" onCancel={() => setModal(null)} destroyOnHidden
        onOk={async () => {
          const v = await form.validateFields()
          const r = await call(api.post('/leads', { contactId, source: channel, need: v.need || undefined }), 'Đã tạo lead')
          if (r) setModal(null)
        }}>
        <Form form={form} layout="vertical" name="panel-lead">
          <Form.Item name="need" label="Nhu cầu của khách"><Input.TextArea rows={3} maxLength={2000} /></Form.Item>
        </Form>
      </Modal>
      <Modal title="Tạo việc" open={modal === 'task'} okText="Tạo việc" cancelText="Hủy" onCancel={() => setModal(null)} destroyOnHidden
        onOk={async () => {
          const v = await form.validateFields()
          const r = await call(api.post('/tasks', { title: v.title, contactId, dueAt: v.due ? v.due.toISOString() : undefined }), 'Đã tạo việc')
          if (r) setModal(null)
        }}>
        <Form form={form} layout="vertical" name="panel-task" initialValues={{ due: dayjs().add(1, 'day').hour(9).minute(0) }}>
          <Form.Item name="title" label="Việc cần làm" rules={[{ required: true, message: 'Nhập việc cần làm' }]}><Input maxLength={200} /></Form.Item>
          <Form.Item name="due" label="Hạn"><DatePicker showTime format="DD/MM/YYYY HH:mm" /></Form.Item>
        </Form>
      </Modal>
      <CreateTicketDrawer open={modal === 'ticket'} defaults={{ contactId, conversationId }} onClose={() => setModal(null)} onCreated={(id) => { setModal(null); nav(`/tickets?open=${id}`) }} />
      <CreateOrderDrawer open={modal === 'order'} contactId={contactId} onClose={() => setModal(null)} onCreated={() => { setModal(null); void orders.reload(); void c.reload() }} />
    </div>
  )
}
