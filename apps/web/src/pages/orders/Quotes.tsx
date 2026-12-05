import { useEffect, useState } from 'react'
import { Alert, Button, DatePicker, Descriptions, Drawer, Form, Input, Modal, Select, Space, Spin, Table, Tooltip, Typography } from 'antd'
import { PlusOutlined, PrinterOutlined, RobotOutlined } from '@ant-design/icons'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import dayjs from 'dayjs'
import { api, call, errorText } from '../../api'
import { can, useAuth } from '../../auth'
import { AiOffText, useAgentOn } from '../../components/AiOff'
import { message } from '../../feedback'
import { d, dt, num, QUOTE_STATUS, StatusTag, vnd } from '../../format'
import { useLoad } from '../../useLoad'
import { ContactSelect, ListPage, useServerList, type ListColumn } from '../../templates'
import { LinesEditor, linesFrom, TotalsBlock, totalsOf, type LinesValue } from './LinesEditor'

/** Tạo báo giá mới hoặc sửa báo giá (bản đã gửi thì server tạo phiên bản mới). */
function QuoteForm({ open, quote, onClose, onSaved }: { open: boolean; quote?: any; onClose: () => void; onSaved: (q: any) => void }) {
  const [form] = Form.useForm()
  const init = quote ? linesFrom(quote) : null
  const [lines, setLines] = useState<LinesValue>(init?.value ?? { items: [] })
  const [ok, setOk] = useState(false)
  const [busy, setBusy] = useState(false)
  // Mỗi lần mở form nạp lại dòng hàng từ báo giá (hoặc để trống khi tạo mới)
  useEffect(() => { if (open) setLines(quote ? linesFrom(quote).value : { items: [] }) }, [open]) // eslint-disable-line react-hooks/exhaustive-deps
  const save = async () => {
    let v: any
    try { v = await form.validateFields() } catch { return }
    setBusy(true)
    try {
      const body = { ...lines, validUntil: v.validUntil?.format('YYYY-MM-DD'), terms: v.terms || null, note: v.note || null }
      const q = quote ? (await api.patch(`/quotes/${quote.id}`, body)).data : (await api.post('/quotes', { ...body, contactId: v.contactId })).data
      message.success(quote ? (q.id !== quote.id ? `Đã tạo bản ${q.version} của báo giá ${q.code}` : 'Đã lưu báo giá') : `Đã tạo báo giá ${q.code}`)
      onSaved(q)
    } catch (e) { message.error(errorText(e)) } finally { setBusy(false) }
  }
  return (
    <Drawer open={open} onClose={onClose} size={900} destroyOnHidden className="quote-form"
      title={quote ? `Sửa báo giá ${quote.code}` : 'Tạo báo giá'}
      extra={<Button type="primary" onClick={save} loading={busy} disabled={!ok}>{quote?.status === 'sent' ? 'Lưu thành bản mới' : 'Lưu'}</Button>}>
      {quote?.status === 'sent' && <Alert type="info" showIcon style={{ marginBottom: 12 }} title="Báo giá đã gửi khách: lưu sẽ tạo phiên bản mới, bản cũ được giữ lại để đối chiếu." />}
      <Form form={form} layout="vertical" initialValues={quote ? { validUntil: dayjs(quote.valid_until), terms: quote.terms, note: quote.note } : {}}>
        {!quote && <Form.Item name="contactId" label="Khách hàng" rules={[{ required: true, message: 'Chọn khách hàng' }]}><ContactSelect className="quote-contact" /></Form.Item>}
        <LinesEditor value={lines} known={init?.known} onChange={setLines} onValidity={setOk} />
        <Space size={24} align="start" style={{ marginTop: 16 }}>
          <Form.Item name="validUntil" label="Hiệu lực đến" extra={quote ? undefined : 'Bỏ trống: theo số ngày trong cài đặt bán hàng'}>
            <DatePicker format="DD/MM/YYYY" disabledDate={(x) => x.isBefore(dayjs(), 'day')} />
          </Form.Item>
          <Form.Item name="note" label="Ghi chú cho khách" style={{ width: 520 }}><Input.TextArea rows={1} maxLength={2000} /></Form.Item>
        </Space>
        <Form.Item name="terms" label="Điều khoản" extra={quote ? undefined : 'Bỏ trống: điều khoản mặc định trong cài đặt bán hàng'}><Input.TextArea rows={3} maxLength={4000} /></Form.Item>
      </Form>
    </Drawer>
  )
}

/** Chi tiết báo giá: dòng hàng, phiên bản; gửi, sửa, khách đồng ý (tạo đơn), khách từ chối, in PDF. */
function QuoteDrawer({ id, onClose, onChanged, onOpen }: { id: string | null; onClose: () => void; onChanged: () => void; onOpen: (id: string) => void }) {
  const { me } = useAuth()
  const nav = useNavigate()
  const write = can(me, 'order:write')
  const { data: q, loading, error, reload } = useLoad<any>(id ? `/quotes/${id}` : null)
  const [mode, setMode] = useState<null | 'edit' | 'reject'>(null)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  const run = async (p: Promise<any>, ok: string) => {
    setBusy(true)
    try { const r = await call(p, ok); if (r) { setMode(null); void reload(); onChanged() } return r } finally { setBusy(false) }
  }
  const open = q && ['draft', 'sent'].includes(q.status) && q.display_status !== 'expired'
  return (
    <Drawer open={!!id} onClose={onClose} size={820} className="quote-drawer" destroyOnHidden
      title={q ? <Space>{`Báo giá ${q.code}`}{q.version > 1 && <span style={{ color: 'var(--muted)' }}>bản {q.version}</span>}<StatusTag map={QUOTE_STATUS} value={q.display_status} /></Space> : 'Báo giá'}
      extra={q && <Space wrap>
        <Button icon={<PrinterOutlined />} onClick={() => window.open(`/quotes/${q.id}/print`, '_blank')}>In / PDF</Button>
        {write && q.status === 'draft' && open && <Button type="primary" loading={busy} onClick={() => run(api.post(`/quotes/${q.id}/send`, {}), 'Đã đánh dấu gửi khách')}>Đã gửi khách</Button>}
        {write && open && <Button type={q.status === 'sent' ? 'primary' : 'default'} loading={busy} onClick={async () => {
          const r = await run(api.post(`/quotes/${q.id}/accept`, {}), 'Đã tạo đơn nháp theo báo giá')
          if (r?.order) nav(`/orders?open=${r.order.id}`)
        }}>Khách đồng ý, tạo đơn</Button>}
      </Space>}>
      {loading && !q ? <Spin /> : error ? <Alert type="error" title={error} /> : q && <>
        {q.display_status === 'expired' && <Alert type="warning" showIcon style={{ marginBottom: 12 }} title="Báo giá đã hết hạn. Sửa để tạo bản mới theo giá hiện tại." />}
        {q.status === 'superseded' && <Alert type="info" showIcon style={{ marginBottom: 12 }} title="Đây là bản cũ, đã có bản mới hơn." />}
        {write && ['draft', 'sent'].includes(q.status) && <Space style={{ marginBottom: 12 }}>
          <Button onClick={() => setMode('edit')}>Sửa</Button>
          <Button danger onClick={() => { setNote(''); setMode('reject') }}>Khách từ chối</Button>
        </Space>}
        <Descriptions size="small" column={2} bordered items={[
          { key: 'c', label: 'Khách hàng', children: <Link to={`/contacts/${q.contact?.id}`}>{q.contact?.full_name}</Link> },
          { key: 'v', label: 'Hiệu lực đến', children: d(q.valid_until) },
          { key: 'o', label: 'Người báo giá', children: q.owner?.full_name ?? '—' },
          { key: 's', label: 'Gửi lúc', children: dt(q.sent_at) },
          ...(q.order ? [{ key: 'od', label: 'Đơn hàng', span: 2, children: <Link to={`/orders?open=${q.order.id}`}>{q.order.code}</Link> }] : []),
          ...(q.reject_note ? [{ key: 'r', label: 'Lý do từ chối', span: 2, children: q.reject_note }] : []),
          ...(q.note ? [{ key: 'n', label: 'Ghi chú', span: 2, children: q.note }] : []),
        ]} />
        <Table size="small" rowKey="id" pagination={false} dataSource={q.items} style={{ marginTop: 16 }} className="quote-items"
          columns={[
            { title: 'Sản phẩm', dataIndex: 'product_name', render: (v, i: any) => <>{v}<div style={{ fontSize: 12, color: 'var(--muted)' }}>{i.sku}</div></> },
            { title: 'SL', dataIndex: 'quantity', width: 70, align: 'right', render: (v, i: any) => `${num(v, 3)} ${i.unit}` },
            { title: 'Đơn giá', dataIndex: 'unit_price_vnd', width: 120, align: 'right', render: (v) => vnd(v) },
            { title: 'CK', dataIndex: 'discount_pct', width: 70, align: 'right', render: (v) => (v ? `${v}%` : '') },
            { title: 'Thành tiền', dataIndex: 'line_total_vnd', width: 130, align: 'right', render: (v) => vnd(v) },
          ]} />
        <TotalsBlock t={totalsOf(q)} />
        {q.versions?.length > 1 && <>
          <Typography.Title level={5} style={{ marginTop: 16 }}>Các phiên bản</Typography.Title>
          <Table size="small" rowKey="id" pagination={false} dataSource={q.versions} onRow={(v: any) => ({ onClick: () => onOpen(v.id), style: { cursor: 'pointer' } })} columns={[
            { title: 'Bản', dataIndex: 'version', width: 60 },
            { title: 'Trạng thái', dataIndex: 'status', render: (v) => <StatusTag map={QUOTE_STATUS} value={v} /> },
            { title: 'Tổng', dataIndex: 'total_vnd', align: 'right', render: (v) => vnd(v) },
            { title: 'Tạo lúc', dataIndex: 'created_at', render: (v) => dt(v) },
          ]} />
        </>}
      </>}
      {q && <QuoteForm open={mode === 'edit'} quote={q} onClose={() => setMode(null)} onSaved={(n) => { setMode(null); onChanged(); if (n.id !== q.id) onOpen(n.id); else void reload() }} />}
      <Modal open={mode === 'reject'} title="Khách từ chối báo giá" okText="Xác nhận" okButtonProps={{ danger: true }} cancelText="Đóng" confirmLoading={busy}
        onCancel={() => setMode(null)} onOk={() => run(api.post(`/quotes/${id}/reject`, { note: note || undefined }), 'Đã ghi nhận khách từ chối')}>
        <Input.TextArea rows={3} maxLength={1000} placeholder="Lý do (không bắt buộc)" value={note} onChange={(e) => setNote(e.target.value)} />
      </Modal>
    </Drawer>
  )
}

/** M5: danh sách báo giá; in hoặc lưu PDF từ trang in của trình duyệt. */
/** A4: tạo báo giá nháp bằng câu lệnh; giá luôn theo danh mục, nhân viên xem lại rồi mới gửi. */
function AiQuoteModal({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: (q: any) => void }) {
  const [form] = Form.useForm()
  const [busy, setBusy] = useState(false)
  const submit = async () => {
    let v: any
    try { v = await form.validateFields() } catch { return }
    setBusy(true)
    try {
      const r = (await api.post('/quotes/ai-draft', { text: v.text, contactId: v.contactId || null })).data
      if (r.unmatched?.length) message.warning(`Đã tạo báo giá ${r.quote.code}. Chưa tìm thấy: ${r.unmatched.join(', ')}`)
      else message.success(`Đã tạo báo giá nháp ${r.quote.code} cho ${r.contact.fullName}`)
      form.resetFields()
      onCreated(r.quote)
    } catch (e) { message.error(errorText(e)) } finally { setBusy(false) }
  }
  return (
    <Modal open={open} onCancel={onClose} title="Tạo báo giá bằng AI" okText="Tạo báo giá nháp" onOk={submit} confirmLoading={busy} destroyOnHidden>
      <Form form={form} layout="vertical" name="ai-quote">
        <Form.Item name="text" label="Câu lệnh" rules={[{ required: true, message: 'Nhập câu lệnh báo giá' }]}
          extra="Ví dụ: báo giá cho chị Lan 0912345678: 2 kem chống nắng, 1 sữa rửa mặt, giảm 10%, hiệu lực 7 ngày">
          <Input.TextArea rows={3} maxLength={2000} autoFocus />
        </Form.Item>
        <Form.Item name="contactId" label="Khách hàng" extra="Bỏ trống: trợ lý tìm khách theo SĐT hoặc tên trong câu lệnh">
          <ContactSelect allowClear placeholder="Tìm theo tên hoặc SĐT" />
        </Form.Item>
        <Typography.Text type="secondary">Giá, VAT và hạn mức chiết khấu theo danh mục. Báo giá tạo ra là bản nháp để anh/chị xem lại trước khi gửi.</Typography.Text>
      </Form>
    </Modal>
  )
}

export default function Quotes() {
  const { me } = useAuth()
  const [sp, setSp] = useSearchParams()
  const list = useServerList<any>('/quotes', { filters: ['status', 'owner'] })
  const [creating, setCreating] = useState(false)
  const [aiOpen, setAiOpen] = useState(false)
  const aiOn = useAgentOn('copilot')
  const openId = sp.get('open')
  const setOpen = (id: string | null) => setSp((prev) => { const n = new URLSearchParams(prev); if (id) n.set('open', id); else n.delete('open'); return n }, { replace: true })
  const columns: ListColumn<any>[] = [
    { key: 'code', title: 'Mã báo giá', dataIndex: 'code', width: 160, render: (v, r: any) => <>{v}{r.version > 1 && <span style={{ color: 'var(--muted)' }}> · bản {r.version}</span>}</> },
    { key: 'full_name', title: 'Khách hàng', dataIndex: 'full_name', render: (v, r: any) => <><Link to={`/contacts/${r.contact_id}`} onClick={(e) => e.stopPropagation()}>{v}</Link>{r.phone && <div style={{ fontSize: 12, color: 'var(--muted)' }}>{r.phone}</div>}</> },
    { key: 'total_vnd', title: 'Tổng tiền', dataIndex: 'total_vnd', align: 'right', width: 140, sortable: true, render: (v) => vnd(v) },
    { key: 'display_status', title: 'Trạng thái', dataIndex: 'display_status', width: 150, render: (v, r: any) => <><StatusTag map={QUOTE_STATUS} value={v} />{r.order_code && <div style={{ fontSize: 12 }}>Đơn {r.order_code}</div>}</> },
    { key: 'valid_until', title: 'Hiệu lực đến', dataIndex: 'valid_until', width: 120, sortable: true, render: (v) => d(v) },
    { key: 'owner_name', title: 'Người báo giá', dataIndex: 'owner_name', width: 150 },
    { key: 'created_at', title: 'Ngày tạo', dataIndex: 'created_at', width: 150, sortable: true, render: (v) => dt(v) },
  ]
  return (
    <>
      <ListPage title="Báo giá" sub="Giá lấy từ danh mục; khách đồng ý thì tạo đơn đúng giá đã báo. In hoặc lưu PDF từ nút In." gridKey="quotes" list={list} columns={columns}
        searchPlaceholder="Mã báo giá, tên hoặc SĐT khách" onRowClick={(r) => setOpen(r.id)}
        filters={<>
          <Select allowClear placeholder="Trạng thái" style={{ width: 160 }} value={list.params.status} className="quote-status-filter"
            options={Object.entries(QUOTE_STATUS).map(([value, [label]]) => ({ value, label }))} onChange={(status) => list.set({ status })} />
          <Select allowClear placeholder="Người báo giá" style={{ width: 150 }} value={list.params.owner} options={[{ value: 'me', label: 'Của tôi' }]} onChange={(owner) => list.set({ owner })} />
        </>}
        actions={can(me, 'order:write') && <Space>
          {aiOn ? <Button icon={<RobotOutlined />} onClick={() => setAiOpen(true)}>Tạo bằng AI</Button>
            : <Tooltip title={<AiOffText agent="copilot" />}><Button icon={<RobotOutlined />} disabled className="quote-ai-off">Tạo bằng AI</Button></Tooltip>}
          <Button type="primary" icon={<PlusOutlined />} onClick={() => setCreating(true)}>Tạo báo giá</Button>
        </Space>} />
      <AiQuoteModal open={aiOpen} onClose={() => setAiOpen(false)} onCreated={(q) => { setAiOpen(false); void list.reload(); setOpen(q.id) }} />
      <QuoteForm open={creating} onClose={() => setCreating(false)} onSaved={(q) => { setCreating(false); void list.reload(); setOpen(q.id) }} />
      <QuoteDrawer id={openId} onClose={() => setOpen(null)} onChanged={() => void list.reload()} onOpen={setOpen} />
    </>
  )
}
