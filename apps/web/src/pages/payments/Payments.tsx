import { useState } from 'react'
import { Button, Card, Col, DatePicker, Form, Input, Modal, Row, Select, Space, Statistic, Tabs, Tag } from 'antd'
import { Link, useSearchParams } from 'react-router-dom'
import dayjs from 'dayjs'
import { api, call } from '../../api'
import { can, useAuth } from '../../auth'
import { PageTitle } from '../../components/common'
import { dt, StatusTag, vnd } from '../../format'
import { useLoad } from '../../useLoad'
import { useRealtime } from '../../realtime'
import { ListPage, useServerList, type ListColumn } from '../../templates'
import { METHOD_LABEL } from './PaymentModals'
import { BrandLabel } from '../../components/BrandLogo'

type Summary = { dueVnd: number; dueCustomers: number; overdue30Vnd: number; unmatched: number; unmatchedVnd: number; collectedTodayVnd: number }
const BANK_STATUS: Record<string, [string, string]> = { unmatched: ['Chưa khớp', 'warning'], matched: ['Đã khớp', 'success'], ignored: ['Đã bỏ qua', 'default'] }

/** Ô chọn đơn còn nợ để khớp giao dịch: tìm theo mã đơn, tên hoặc SĐT khách. */
function DueOrderSelect({ value, onChange }: { value?: string; onChange?: (v: string) => void }) {
  const [q, setQ] = useState('')
  const orders = useLoad<any>('/orders', { paymentStatus: 'due', q: q || undefined, pageSize: 20 })
  return <Select showSearch filterOption={false} value={value} onChange={onChange} onSearch={setQ} loading={orders.loading} className="match-order"
    placeholder="Mã đơn, tên hoặc SĐT khách" options={(orders.data?.items ?? []).map((o: any) => ({ value: o.id, label: `${o.code} · ${o.full_name} · còn ${vnd(Number(o.total_vnd) - Number(o.paid_vnd))}` }))} />
}

function BankTxns({ onChanged }: { onChanged: () => void }) {
  const { me } = useAuth()
  const list = useServerList<any>('/payments/bank-transactions', { filters: ['status'] })
  const [act, setAct] = useState<null | { kind: 'match' | 'ignore'; row: any }>(null)
  const [form] = Form.useForm()
  const [busy, setBusy] = useState(false)
  const submit = async () => {
    let v: any
    try { v = await form.validateFields() } catch { return }
    setBusy(true)
    try {
      const r = await call(api.post(`/payments/bank-transactions/${act!.row.id}/${act!.kind}`, v), act!.kind === 'match' ? 'Đã khớp vào đơn' : 'Đã bỏ qua giao dịch')
      if (r) { setAct(null); void list.reload(); onChanged() }
    } finally { setBusy(false) }
  }
  const columns: ListColumn<any>[] = [
    { key: 'received_at', title: 'Thời gian', dataIndex: 'received_at', width: 150, sortable: true, render: (v) => dt(v) },
    { key: 'amount_vnd', title: 'Số tiền', dataIndex: 'amount_vnd', width: 140, align: 'right', sortable: true, render: (v) => vnd(v) },
    { key: 'content', title: 'Nội dung chuyển khoản', dataIndex: 'content', render: (v, r: any) => <>{v || '—'}<div style={{ fontSize: 12, color: 'var(--muted)' }}>{[r.bank, r.account_number, r.txn_code].filter(Boolean).join(' · ')}</div></> },
    { key: 'status', title: 'Trạng thái', dataIndex: 'status', width: 200, render: (v, r: any) => <>
      <StatusTag map={BANK_STATUS} value={v} />
      {r.order_code && <Link to={`/orders?open=${r.order_id}`}>{r.order_code}</Link>}
      {r.note && <div style={{ fontSize: 12, color: 'var(--muted)' }}>{r.note}</div>}
    </> },
    { key: 'act', width: 170, render: (_, r: any) => r.status === 'unmatched' && can(me, 'payment:record') && <Space size={4}>
      <Button size="small" type="primary" onClick={() => { form.resetFields(); setAct({ kind: 'match', row: r }) }}>Khớp đơn</Button>
      <Button size="small" onClick={() => { form.resetFields(); setAct({ kind: 'ignore', row: r }) }}>Bỏ qua</Button>
    </Space> },
  ]
  return <>
    <ListPage title="" gridKey="bank-txns" list={list} columns={columns} searchPlaceholder="Nội dung hoặc mã giao dịch"
      filters={<Select allowClear placeholder="Trạng thái" style={{ width: 150 }} value={list.params.status} className="bank-status-filter"
        options={Object.entries(BANK_STATUS).map(([value, [label]]) => ({ value, label }))} onChange={(status) => list.set({ status })} />} />
    <Modal open={!!act} title={act?.kind === 'match' ? 'Khớp giao dịch vào đơn' : 'Bỏ qua giao dịch'} okText={act?.kind === 'match' ? 'Khớp' : 'Bỏ qua'} cancelText="Đóng"
      onCancel={() => setAct(null)} onOk={submit} confirmLoading={busy} forceRender>
      {act && <p>{vnd(act.row.amount_vnd)} · {act.row.content || 'không có nội dung'}</p>}
      <Form form={form} layout="vertical">
        {act?.kind === 'match'
          ? <Form.Item name="orderId" label="Đơn hàng" rules={[{ required: true, message: 'Chọn đơn hàng' }]}><DueOrderSelect /></Form.Item>
          : <Form.Item name="note" label="Lý do" rules={[{ required: true, message: 'Ghi lý do bỏ qua' }]}><Input maxLength={500} placeholder="VD tiền cá nhân, hoàn ứng" /></Form.Item>}
      </Form>
    </Modal>
  </>
}

function Receivables() {
  const list = useServerList<any>('/payments/receivables')
  const columns: ListColumn<any>[] = [
    { key: 'full_name', title: 'Khách hàng', dataIndex: 'full_name', render: (v, r: any) => <><Link to={`/contacts/${r.contact_id}`}>{v}</Link>{r.phone && <div style={{ fontSize: 12, color: 'var(--muted)' }}>{r.phone}</div>}</> },
    { key: 'order_count', title: 'Đơn còn nợ', dataIndex: 'order_count', width: 120, align: 'right', sortable: true, render: (v, r: any) => <Link to={`/orders?paymentStatus=due&q=${encodeURIComponent(r.phone || r.full_name)}`}>{v}</Link> },
    { key: 'due_vnd', title: 'Còn phải thu', dataIndex: 'due_vnd', width: 160, align: 'right', sortable: true, render: (v) => <b>{vnd(v)}</b> },
    { key: 'oldest_at', title: 'Nợ từ', dataIndex: 'oldest_at', width: 170, sortable: true, render: (v) => <>{dt(v)}{dayjs().diff(dayjs(v), 'day') > 30 && <Tag color="error" style={{ marginLeft: 6 }}>quá 30 ngày</Tag>}</> },
  ]
  return <ListPage title="" gridKey="receivables" rowKey="contact_id" list={list} columns={columns} searchPlaceholder="Tên hoặc SĐT khách" />
}

function PaymentLog() {
  const list = useServerList<any>('/payments', { filters: ['method', 'kind', 'from', 'to'] })
  const p = list.params
  const columns: ListColumn<any>[] = [
    { key: 'paid_at', title: 'Thời gian', dataIndex: 'paid_at', width: 150, sortable: true, render: (v) => dt(v) },
    { key: 'order_code', title: 'Đơn', dataIndex: 'order_code', width: 160, render: (v, r: any) => <><Link to={`/orders?open=${r.order_id}`}>{v}</Link><div style={{ fontSize: 12, color: 'var(--muted)' }}>{r.full_name}</div></> },
    { key: 'method', title: 'Khoản', dataIndex: 'method', width: 160, render: (v, r: any) => <>{r.kind === 'refund' && <Tag color="red">Hoàn</Tag>}{v === 'vnpay' ? <BrandLabel id="vnpay">{METHOD_LABEL[v]}</BrandLabel> : METHOD_LABEL[v] ?? v}</> },
    { key: 'note', title: 'Ghi chú', dataIndex: 'note', ellipsis: true, render: (v, r: any) => <>{v}{r.recorded_by_name && <div style={{ fontSize: 12, color: 'var(--muted)' }}>{r.recorded_by_name}</div>}</> },
    { key: 'amount_vnd', title: 'Số tiền', dataIndex: 'amount_vnd', width: 140, align: 'right', sortable: true, render: (v, r: any) => r.kind === 'refund' ? `−${vnd(v)}` : vnd(v) },
  ]
  return <ListPage title="" gridKey="payment-log" list={list} columns={columns} searchPlaceholder="Mã đơn, tên hoặc SĐT khách"
    filters={<>
      <Select allowClear placeholder="Phương thức" style={{ width: 150 }} value={p.method} options={Object.entries(METHOD_LABEL).map(([value, label]) => ({ value, label }))} onChange={(method) => list.set({ method })} />
      <Select allowClear placeholder="Thu / hoàn" style={{ width: 120 }} value={p.kind} options={[{ value: 'payment', label: 'Thu' }, { value: 'refund', label: 'Hoàn' }]} onChange={(kind) => list.set({ kind })} />
      <DatePicker.RangePicker style={{ width: 240 }} format="DD/MM/YYYY" value={p.from && p.to ? [dayjs(p.from), dayjs(p.to)] : null}
        onChange={(r) => list.set({ from: r?.[0]?.format('YYYY-MM-DD'), to: r?.[1]?.format('YYYY-MM-DD') })} />
    </>} />
}

/** M6: công nợ, sổ thu chi, đối soát giao dịch ngân hàng chưa khớp đơn. */
export default function Payments() {
  const [sp, setSp] = useSearchParams()
  const summary = useLoad<Summary>('/payments/summary')
  useRealtime((e) => { if (e.type.startsWith('payment.')) void summary.reload() })
  const tab = sp.get('tab') ?? 'receivables'
  const s = summary.data
  return (
    <>
      <PageTitle title="Thanh toán & công nợ" sub="Số còn phải thu tính từ đơn đã xác nhận trở đi. Tiền về qua Tingee tự khớp đơn theo QR hoặc mã đơn trong nội dung chuyển khoản." />
      <Row gutter={[16, 16]} style={{ marginBottom: 16 }} className="payment-summary">
        <Col xs={12} lg={6}><Card size="small"><Statistic title="Còn phải thu" value={s ? vnd(s.dueVnd) : '…'} /><div style={{ color: 'var(--muted)' }}>{s?.dueCustomers ?? '…'} khách</div></Card></Col>
        <Col xs={12} lg={6}><Card size="small"><Statistic title="Nợ quá 30 ngày" value={s ? vnd(s.overdue30Vnd) : '…'} /></Card></Col>
        <Col xs={12} lg={6}><Card size="small" style={{ cursor: 'pointer' }} onClick={() => setSp({ tab: 'bank', status: 'unmatched' })}><Statistic title="Giao dịch chưa khớp" value={s?.unmatched ?? '…'} /><div style={{ color: 'var(--muted)' }}>{s ? vnd(s.unmatchedVnd) : ''}</div></Card></Col>
        <Col xs={12} lg={6}><Card size="small"><Statistic title="Đã thu hôm nay" value={s ? vnd(s.collectedTodayVnd) : '…'} /></Card></Col>
      </Row>
      <Tabs activeKey={tab} onChange={(k) => setSp({ tab: k })} destroyOnHidden items={[
        { key: 'receivables', label: 'Công nợ theo khách', children: <Receivables /> },
        { key: 'log', label: 'Sổ thu, hoàn', children: <PaymentLog /> },
        { key: 'bank', label: `Giao dịch ngân hàng${s?.unmatched ? ` (${s.unmatched} chưa khớp)` : ''}`, children: <BankTxns onChanged={() => void summary.reload()} /> },
      ]} />
    </>
  )
}

