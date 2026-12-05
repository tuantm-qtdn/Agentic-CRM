import { useState } from 'react'
import { Alert, Button, Descriptions, Drawer, Form, Input, Modal, Radio, Space, Spin, Table, Tag, Typography } from 'antd'
import { Link } from 'react-router-dom'
import { api, call } from '../../api'
import { can, useAuth } from '../../auth'
import { dt, StatusTag, vnd } from '../../format'
import { useLoad } from '../../useLoad'
import { message } from '../../feedback'

export const INVOICE_STATUS: Record<string, [string, string]> = {
  draft: ['Nháp', 'default'], issuing: ['Đang phát hành', 'processing'], issued: ['Đã phát hành', 'success'], failed: ['Lỗi', 'error'],
  cancelled: ['Đã huỷ', 'default'], adjusted: ['Đã điều chỉnh', 'warning'], replaced: ['Đã thay thế', 'warning'],
}
export const INVOICE_KIND: Record<string, string> = { original: 'Hoá đơn', adjustment: 'Điều chỉnh giảm', replacement: 'Thay thế' }

type Mode = null | 'buyer' | 'cancel' | 'replace'

/** Chi tiết hoá đơn: bản thể hiện (in được), người mua (sửa trên nháp), phát hành, thử lại, thay thế, huỷ. */
export function InvoiceDrawer({ id, onClose, onChanged }: { id: string | null; onClose: () => void; onChanged: () => void }) {
  const { me } = useAuth()
  const issue = can(me, 'invoice:issue')
  const { data: inv, loading, error, reload } = useLoad<any>(id ? `/invoices/${id}` : null)
  const [mode, setMode] = useState<Mode>(null)
  const [busy, setBusy] = useState(false)
  const [form] = Form.useForm()
  const [reasonForm] = Form.useForm()
  const run = async (p: Promise<any>, ok: string) => {
    setBusy(true)
    try { const r = await call(p, ok); if (r) { setMode(null); void reload(); onChanged() } return r } finally { setBusy(false) }
  }
  const openBuyer = () => { form.setFieldsValue(inv.buyer); setMode('buyer') }
  const saveBuyer = async () => {
    let v: any
    try { v = await form.validateFields() } catch { return }
    await run(api.put(`/invoices/${id}/buyer`, v), 'Đã lưu thông tin người mua')
  }
  const doIssue = async () => {
    setBusy(true)
    try {
      const r = await call(api.post(`/invoices/${id}/issue`, {}))
      if (r) {
        if (r.status === 'issued') message.success(`Đã phát hành hoá đơn số ${r.invoice_no}. ${r.buyer?.email ? `Đã gửi hoá đơn tới ${r.buyer.email}.` : 'Người mua chưa có email nhận hoá đơn.'}`, 6)
        else if (r.status === 'failed') message.error(`Phát hành lỗi: ${r.error}`)
        void reload(); onChanged()
      }
    } finally { setBusy(false) }
  }
  const withReason = async (path: string, ok: string) => {
    let v: any
    try { v = await reasonForm.validateFields() } catch { return }
    const r = await run(api.post(`/invoices/${id}/${path}`, v), ok)
    reasonForm.resetFields()
    return r
  }
  const b = inv?.buyer ?? {}
  const canEdit = inv && ['draft', 'failed'].includes(inv.status)
  return (
    <Drawer open={!!id} onClose={onClose} size={820} className="invoice-drawer" destroyOnHidden
      title={inv ? <Space wrap>{INVOICE_KIND[inv.kind]} {inv.invoice_no ? `số ${inv.invoice_no}` : `nháp, đơn ${inv.order_code}`}<StatusTag map={INVOICE_STATUS} value={inv.status} /></Space> : 'Hoá đơn'}
      extra={inv && <Space wrap>
        {inv.status === 'issued' && <Button onClick={() => window.print()}>In</Button>}
        {issue && canEdit && <Button onClick={openBuyer}>Sửa người mua</Button>}
        {issue && canEdit && <Button type="primary" loading={busy} onClick={doIssue}>{inv.status === 'failed' ? 'Thử lại' : 'Phát hành'}</Button>}
        {issue && inv.kind === 'original' && inv.status === 'issued' && <Button onClick={() => setMode('replace')}>Lập hoá đơn thay thế</Button>}
        {issue && (canEdit || (inv.kind === 'original' && inv.status === 'issued')) && <Button danger onClick={() => setMode('cancel')}>Huỷ</Button>}
      </Space>}>
      {loading && !inv ? <Spin /> : error ? <Alert type="error" title={error} /> : inv && <>
        {inv.status === 'failed' && <Alert type="error" showIcon style={{ marginBottom: 12 }} className="invoice-error" title={`Phát hành lỗi: ${inv.error}`} description="Sửa thông tin người mua nếu cần rồi bấm Thử lại. Bấm nhiều lần cũng chỉ ra một hoá đơn." />}
        {inv.status === 'draft' && inv.kind === 'original' && <Alert type="info" showIcon style={{ marginBottom: 12 }} title="Hoá đơn nháp: dòng hàng và tiền lấy từ đơn, không sửa được. Kiểm tra người mua rồi bấm Phát hành." />}
        {inv.kind !== 'original' && inv.status === 'draft' && <Alert type="warning" showIcon style={{ marginBottom: 12 }} title={`${INVOICE_KIND[inv.kind]} cho hoá đơn số ${inv.original?.invoice_no ?? ''}`} description={`Lý do: ${inv.reason ?? '—'}. Kế toán quyết định phát hành ${inv.kind === 'adjustment' ? 'điều chỉnh, hoặc huỷ hoá đơn gốc' : 'thay thế'} theo quy định hiện hành.`} />}
        <Descriptions size="small" column={2} bordered items={[
          { key: 'o', label: 'Đơn hàng', children: <Link to={`/orders?open=${inv.order_id}`}>{inv.order_code}</Link> },
          { key: 'c', label: 'Khách', children: <Link to={`/contacts/${inv.contact_id}`}>{inv.contact_name}</Link> },
          { key: 'buyer', label: 'Người mua', span: 2, children: <div className="invoice-buyer">
            {b.type === 'company' ? <><b>{b.companyName}</b><div>MST: {b.taxCode}</div><div>Người mua hàng: {b.name}</div></> : <b>{b.name}</b>}
            {b.address && <div>{b.address}</div>}
            <div style={{ color: 'var(--muted)' }}>Email nhận hoá đơn: {b.email || 'chưa có'}</div>
          </div> },
          { key: 's', label: 'Mẫu số, ký hiệu', children: [inv.template_code, inv.series].filter(Boolean).join(' · ') || '—' },
          { key: 'n', label: 'Số hoá đơn', children: inv.invoice_no ?? '—' },
          ...(inv.issued_at ? [{ key: 'd', label: 'Ngày phát hành', children: dt(inv.issued_at) }, { key: 'by', label: 'Người phát hành', children: inv.issued_by_name ?? 'Tự động' }] : []),
          ...(inv.lookup_code ? [{ key: 'l', label: 'Mã tra cứu', children: inv.lookup_code }, { key: 't', label: 'Mã cơ quan thuế', children: inv.tax_authority_code ?? '—' }] : []),
          ...(inv.provider ? [{ key: 'p', label: 'Nhà cung cấp', span: 2, children: inv.provider === 'mock' ? <Tag color="orange">Giả lập</Tag> : inv.provider }] : []),
        ]} />
        <Table size="small" pagination={false} dataSource={(inv.lines as any[]).map((l, i) => ({ ...l, key: i }))} style={{ marginTop: 16 }} className="invoice-lines" columns={[
          { title: 'Hàng hoá, dịch vụ', dataIndex: 'name' },
          { title: 'SL', dataIndex: 'quantity', width: 70, align: 'right', render: (v, l: any) => `${v}${l.unit ? ` ${l.unit}` : ''}` },
          { title: 'Đơn giá', dataIndex: 'unitPriceVnd', width: 120, align: 'right', render: (v) => vnd(v) },
          { title: 'VAT', dataIndex: 'vatRate', width: 60, align: 'right', render: (v) => `${v}%` },
          { title: 'Thành tiền', dataIndex: 'amountVnd', width: 130, align: 'right', render: (v) => vnd(v) },
        ]} />
        <Descriptions size="small" column={1} style={{ marginTop: 8, maxWidth: 360, marginLeft: 'auto' }} items={[
          { key: 'sub', label: 'Tiền hàng', children: vnd(inv.subtotal_vnd) },
          ...(Number(inv.discount_vnd) ? [{ key: 'dc', label: 'Chiết khấu', children: vnd(inv.discount_vnd) }] : []),
          { key: 'vat', label: 'Tiền thuế GTGT', children: vnd(inv.vat_vnd) },
          { key: 'tot', label: 'Tổng thanh toán', children: <b className="invoice-total">{vnd(inv.total_vnd)}</b> },
        ]} />
        {(inv.original || inv.related?.length > 0) && <>
          <Typography.Title level={5} style={{ marginTop: 16 }}>Hoá đơn liên quan</Typography.Title>
          {inv.original && <div>Hoá đơn gốc số {inv.original.invoice_no} <StatusTag map={INVOICE_STATUS} value={inv.original.status} /></div>}
          {inv.related?.map((r: any) => <div key={r.id}>{INVOICE_KIND[r.kind]} {r.invoice_no ? `số ${r.invoice_no}` : '(nháp)'} {vnd(r.total_vnd)} <StatusTag map={INVOICE_STATUS} value={r.status} /></div>)}
        </>}
      </>}
      <Modal open={mode === 'buyer'} title="Thông tin người mua" okText="Lưu" cancelText="Đóng" onOk={saveBuyer} onCancel={() => setMode(null)} confirmLoading={busy} forceRender>
        <Form form={form} layout="vertical" className="invoice-buyer-form">
          <Form.Item name="type" label="Xuất cho"><Radio.Group options={[{ value: 'person', label: 'Cá nhân' }, { value: 'company', label: 'Công ty' }]} /></Form.Item>
          <Form.Item noStyle shouldUpdate={(a, b2) => a.type !== b2.type}>{({ getFieldValue }) => getFieldValue('type') === 'company' && <>
            <Form.Item name="companyName" label="Tên đơn vị" rules={[{ required: true, message: 'Nhập tên đơn vị' }]}><Input maxLength={300} /></Form.Item>
            <Form.Item name="taxCode" label="Mã số thuế" rules={[{ required: true, message: 'Nhập mã số thuế' }, { pattern: /^\d{10}(-\d{3})?$/, message: 'Mã số thuế gồm 10 số hoặc 10 số-3 số' }]}><Input maxLength={14} /></Form.Item>
          </>}</Form.Item>
          <Form.Item name="name" label="Họ tên người mua" rules={[{ required: true, message: 'Nhập tên người mua' }]}><Input maxLength={200} /></Form.Item>
          <Form.Item name="address" label="Địa chỉ"><Input maxLength={300} /></Form.Item>
          <Form.Item name="email" label="Email nhận hoá đơn" rules={[{ type: 'email', message: 'Email không hợp lệ' }]}><Input maxLength={200} /></Form.Item>
          <Form.Item name="idNumber" label="Số CCCD (nếu có)"><Input maxLength={20} /></Form.Item>
        </Form>
      </Modal>
      <Modal open={mode === 'cancel' || mode === 'replace'} title={mode === 'cancel' ? (inv?.status === 'issued' ? `Huỷ hoá đơn số ${inv?.invoice_no}` : 'Huỷ nháp hoá đơn') : 'Lập hoá đơn thay thế'}
        okText={mode === 'cancel' ? 'Huỷ hoá đơn' : 'Tạo nháp thay thế'} okButtonProps={{ danger: mode === 'cancel' }} cancelText="Đóng" confirmLoading={busy}
        onCancel={() => setMode(null)} onOk={() => (mode === 'cancel' ? withReason('cancel', 'Đã huỷ') : withReason('replace', 'Đã tạo nháp thay thế'))} forceRender>
        {mode === 'cancel' && inv?.status === 'issued' && <Alert type="warning" showIcon style={{ marginBottom: 12 }} title="Huỷ hoá đơn đã phát hành gửi sang nhà cung cấp hoá đơn và không hoàn tác được." />}
        <Form form={reasonForm} layout="vertical"><Form.Item name="reason" label="Lý do" rules={[{ required: true, min: 3, message: 'Ghi lý do' }]}><Input.TextArea rows={2} maxLength={500} /></Form.Item></Form>
      </Modal>
    </Drawer>
  )
}

/** Khối hoá đơn trong chi tiết đơn: sale thấy có hay chưa; kế toán mở hoá đơn hoặc tạo nháp. */
export function OrderInvoiceBlock({ order, onChanged }: { order: any; onChanged: () => void }) {
  const { me } = useAuth()
  const { data, reload } = useLoad<any>(`/orders/${order.id}/invoice`)
  const [busy, setBusy] = useState(false)
  if (!data || order.status === 'draft') return null
  const view = can(me, 'invoice:view')
  const paid = ['paid', 'overpaid'].includes(order.payment_status)
  const original = data.invoices?.find((i: any) => i.kind === 'original')
  return (
    <Space wrap className="order-invoice" style={{ marginTop: 8 }}>
      <span>Hoá đơn điện tử:</span>
      {data.hasInvoice ? <Tag color="green">Đã xuất</Tag> : data.status ? <StatusTag map={INVOICE_STATUS} value={data.status} /> : <Tag>Chưa xuất</Tag>}
      {view && data.invoices?.map((i: any) => <Link key={i.id} to={`/invoices?open=${i.id}`}>{INVOICE_KIND[i.kind]} {i.invoice_no ? `số ${i.invoice_no}` : '(nháp)'}</Link>)}
      {can(me, 'invoice:issue') && paid && !original && order.status !== 'cancelled' && <Button size="small" loading={busy} onClick={async () => {
        setBusy(true)
        try { if (await call(api.post(`/orders/${order.id}/invoice`, {}), 'Đã tạo nháp hoá đơn')) { void reload(); onChanged() } } finally { setBusy(false) }
      }}>Tạo nháp hoá đơn</Button>}
    </Space>
  )
}
