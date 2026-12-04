import { useEffect, useState } from 'react'
import { Alert, Button, DatePicker, Form, Input, InputNumber, Modal, Select, Space, Spin, Typography } from 'antd'
import QRCode from 'qrcode'
import dayjs from 'dayjs'
import { api, call, errorText } from '../../api'
import { dt, numInputProps, vnd } from '../../format'

export const METHOD_LABEL: Record<string, string> = { cash: 'Tiền mặt', transfer: 'Chuyển khoản', cod: 'Thu hộ COD', card: 'Quẹt thẻ', vnpay: 'VNPay', other: 'Khác' }

/** Ghi nhận khoản thu cho đơn: mặc định số còn phải thu, đơn COD gợi ý phương thức COD. */
export function RecordPaymentModal({ open, order, onClose, onDone }: { open: boolean; order: any; onClose: () => void; onDone: () => void }) {
  const [form] = Form.useForm()
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (open && order) form.setFieldsValue({ amountVnd: order.due_vnd || undefined, method: order.cod ? 'cod' : 'cash', reference: undefined, note: undefined, paidAt: dayjs() })
  }, [open]) // eslint-disable-line react-hooks/exhaustive-deps
  const amount = Form.useWatch('amountVnd', form)
  const ok = async () => {
    let v: any
    try { v = await form.validateFields() } catch { return }
    setBusy(true)
    try {
      const r = await call(api.post(`/orders/${order.id}/payments`, { amountVnd: v.amountVnd, method: v.method, reference: v.reference || undefined, note: v.note || undefined, paidAt: v.paidAt ? v.paidAt.toISOString() : undefined }), 'Đã ghi nhận thu tiền')
      if (r) onDone()
    } finally { setBusy(false) }
  }
  return (
    <Modal open={open} title={`Thu tiền đơn ${order?.code ?? ''}`} okText="Ghi nhận" cancelText="Hủy" onCancel={onClose} onOk={ok} confirmLoading={busy} forceRender className="record-payment">
      {order && <Typography.Paragraph>Còn phải thu: <b>{vnd(order.due_vnd)}</b>{order.status === 'draft' && ' · Đơn nháp sẽ được xác nhận khi ghi nhận thu tiền'}</Typography.Paragraph>}
      <Form form={form} layout="vertical" name="record-payment">
        <Space.Compact block>
          <Form.Item name="amountVnd" label="Số tiền (₫)" style={{ width: '50%' }} rules={[{ required: true, message: 'Nhập số tiền' }]}>
            <InputNumber min={1} style={{ width: '100%' }} {...numInputProps(0)} />
          </Form.Item>
          <Form.Item name="method" label="Phương thức" style={{ width: '50%' }}>
            <Select options={['cash', 'transfer', 'cod', 'card', 'other'].map((v) => ({ value: v, label: METHOD_LABEL[v] }))} />
          </Form.Item>
        </Space.Compact>
        {order && amount > order.due_vnd && <Alert type="warning" showIcon style={{ marginBottom: 12 }} title={`Thu thừa ${vnd(amount - order.due_vnd)} so với số còn nợ`} />}
        <Space.Compact block>
          <Form.Item name="reference" label="Mã giao dịch / số phiếu thu" style={{ width: '50%' }} extra="Có mã thì không ghi trùng được"><Input maxLength={100} /></Form.Item>
          <Form.Item name="paidAt" label="Thời điểm thu" style={{ width: '50%' }}><DatePicker showTime format="DD/MM/YYYY HH:mm" style={{ width: '100%' }} disabledDate={(d) => d.isAfter(dayjs(), 'day')} /></Form.Item>
        </Space.Compact>
        <Form.Item name="note" label="Ghi chú"><Input.TextArea rows={2} maxLength={1000} /></Form.Item>
      </Form>
    </Modal>
  )
}

/** Hoàn tiền: không quá số đã thu, bắt ghi lý do. */
export function RefundModal({ open, order, onClose, onDone }: { open: boolean; order: any; onClose: () => void; onDone: () => void }) {
  const [form] = Form.useForm()
  const [busy, setBusy] = useState(false)
  useEffect(() => { if (open) form.resetFields() }, [open]) // eslint-disable-line react-hooks/exhaustive-deps
  const ok = async () => {
    let v: any
    try { v = await form.validateFields() } catch { return }
    setBusy(true)
    try { if (await call(api.post(`/orders/${order.id}/refunds`, v), 'Đã ghi nhận hoàn tiền')) onDone() } finally { setBusy(false) }
  }
  return (
    <Modal open={open} title={`Hoàn tiền đơn ${order?.code ?? ''}`} okText="Hoàn tiền" okButtonProps={{ danger: true }} cancelText="Hủy" onCancel={onClose} onOk={ok} confirmLoading={busy} forceRender>
      {order && <Typography.Paragraph>Đã thu: <b>{vnd(order.paid_vnd)}</b></Typography.Paragraph>}
      <Form form={form} layout="vertical" name="refund" initialValues={{ method: 'transfer' }}>
        <Space.Compact block>
          <Form.Item name="amountVnd" label="Số tiền hoàn (₫)" style={{ width: '50%' }} rules={[{ required: true, message: 'Nhập số tiền' }]}>
            <InputNumber min={1} max={order?.paid_vnd} style={{ width: '100%' }} {...numInputProps(0)} />
          </Form.Item>
          <Form.Item name="method" label="Hoàn qua" style={{ width: '50%' }}>
            <Select options={['transfer', 'cash', 'card', 'other'].map((v) => ({ value: v, label: METHOD_LABEL[v] }))} />
          </Form.Item>
        </Space.Compact>
        <Form.Item name="note" label="Lý do hoàn" rules={[{ required: true, message: 'Ghi lý do hoàn tiền' }]}><Input.TextArea rows={2} maxLength={1000} /></Form.Item>
      </Form>
    </Modal>
  )
}

/** Ảnh QR từ chuỗi VietQR/EMVCo, vẽ ngay trên trình duyệt. */
export function QrImage({ payload, size = 240 }: { payload: string; size?: number }) {
  const [src, setSrc] = useState<string>()
  useEffect(() => { QRCode.toDataURL(payload, { width: size, margin: 1 }).then(setSrc, () => setSrc(undefined)) }, [payload, size])
  return src ? <img src={src} width={size} height={size} alt="Mã QR thanh toán" className="pay-qr" /> : <Spin />
}

/** QR thanh toán số còn nợ: Tingee (QR động, tự khớp) hoặc VietQR tĩnh có mã đơn trong nội dung. */
export function PaymentQrModal({ open, order, onClose }: { open: boolean; order: any; onClose: () => void }) {
  const [data, setData] = useState<any>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    if (!open || !order) return
    setData(null); setError(null)
    api.post(`/orders/${order.id}/payment-request`, {}).then((r) => setData(r.data), (e) => setError(errorText(e)))
  }, [open]) // eslint-disable-line react-hooks/exhaustive-deps
  const copy = async (text: string) => { await navigator.clipboard?.writeText(text) }
  return (
    <Modal open={open} title={`Thanh toán đơn ${order?.code ?? ''}`} footer={null} onCancel={onClose} destroyOnHidden className="payment-qr">
      {error ? <Alert type="error" showIcon title={error} /> : !data ? <Spin /> : <div style={{ textAlign: 'center' }}>
        {data.qrPayload && <QrImage payload={data.qrPayload} />}
        <Typography.Title level={4} style={{ margin: '8px 0' }}>{vnd(data.amountVnd)}</Typography.Title>
        <div>Nội dung chuyển khoản: <Typography.Text strong copyable>{data.orderCode}</Typography.Text></div>
        {data.account?.accountNo && <div style={{ color: 'var(--muted)' }}>{data.account.accountName ? `${data.account.accountName} · ` : ''}STK {data.account.accountNo}</div>}
        <div style={{ color: 'var(--muted)', marginTop: 4 }}>{data.providerName}{data.expiresAt ? ` · hết hạn ${dt(data.expiresAt)}` : ''}</div>
        {data.payUrl && <p style={{ marginTop: 12 }}><a href={data.payUrl} target="_blank" rel="noreferrer">Mở trang thanh toán</a></p>}
        {data.qrPayload && <Button style={{ marginTop: 12 }} onClick={() => copy(data.qrPayload)}>Sao chép chuỗi QR</Button>}
        <Alert style={{ marginTop: 12, textAlign: 'left' }} type="info" showIcon title={data.provider === 'tingee' ? 'Khách chuyển khoản xong, đơn tự cập nhật đã thu.' : 'Khi tiền về, ghi nhận thu tiền trên đơn hoặc khớp ở trang Thanh toán.'} />
      </div>}
    </Modal>
  )
}
