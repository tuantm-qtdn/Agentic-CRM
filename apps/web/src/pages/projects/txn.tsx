import { useEffect, useMemo, useState } from 'react'
import { Alert, Button, Checkbox, DatePicker, Descriptions, Drawer, Dropdown, Empty, Form, Input, InputNumber, Modal, Popconfirm, Radio, Select, Space, Spin, Steps, Table, Tabs, Tag, Timeline, Tooltip, Typography, Upload } from 'antd'
import { ArrowDownOutlined, ArrowUpOutlined, DeleteOutlined, DownOutlined, FileWordOutlined, FilePdfOutlined, PaperClipOutlined, PlusOutlined, UploadOutlined } from '@ant-design/icons'
import dayjs from 'dayjs'
import { Link } from 'react-router-dom'
import { api, call, download, errorText } from '../../api'
import { can, useAuth } from '../../auth'
import { d, dt, numInputProps, vnd } from '../../format'
import { message } from '../../feedback'
import { ContactSelect } from '../../templates'
import { useLoad } from '../../useLoad'
import { CustomFieldsCard } from '../../data/customFields'
import type { Sheet } from './pricing'

/** Gói bất động sản BĐS 4: giao dịch căn thay cho đơn hàng: mốc, giấy tờ theo mốc, tiền, huỷ, đổi căn, chuyển nhượng, ráp căn, hợp đồng mẫu. */

export type TxnPhase = 'held' | 'deposited' | 'sold'
type DocFile = { id: string; milestone: string; doc_key: string; attachment_id: string; file_name: string; uploaded_by: string | null; uploaded_by_name: string | null; created_at: string }
export type TxnMilestone = {
  key: string; label: string; phase: TxnPhase; unitStatus: string | null; money: 'booking' | 'deposit' | null
  docs: { key: string; label: string; required: boolean; files: DocFile[] }[]
  index: number; state: 'done' | 'current' | 'todo'; phaseLabel: string; missingDocs: string[]; moneyNeed: number; moneyShort: number
}
type CoOwner = { name: string; phone: string | null; idNumber: string | null; relation: string | null; contactId: string | null }
type TxnEvent = { id: string; kind: string; from_value: string | null; to_value: string | null; note: string | null; data: any; actor_name: string | null; created_at: string }
type Payment = { id: string; kind: 'payment' | 'refund' | 'forfeit'; purpose: string; amount_vnd: number; method: string; paid_at: string; reference: string | null; note: string | null; recorded_by_name: string | null }
export type Txn = {
  id: string; code: string; project_id: string; project_name: string; product_id: string; unit_name: string; sku: string; floor: string | null; block_name: string | null
  contact_id: string; contact_name: string; contact_phone: string | null; owner_id: string | null; owner_name: string | null; deal_id: string | null
  co_owners: CoOwner[]; price_vnd: number; discount_vnd: number; total_vnd: number; booking_vnd: number; deposit_vnd: number; paid_vnd: number; forfeited_vnd: number; remaining_vnd: number
  milestone: string; milestone_label: string; milestone_at: string; phase: TxnPhase; milestones: TxnMilestone[]; status: 'active' | 'completed' | 'cancelled'
  stock_state: string; booking_until: string | null; cancel_request: { outcome: string; refundVnd: number; reason: string; requestedBy: string; requestedAt: string; policy: string } | null
  cancel_outcome: string | null; cancel_reason: string | null; cancelled_at: string | null; custom: Record<string, unknown>; note: string | null
  events: TxnEvent[]; payments: Payment[]; hold: { id: string; status: string; expires_at: string } | null
  price_sheet: { id: string; code: string; status: string; valid_until: string | null; plan: { name: string } | null; maintenanceVnd: number } | null
  policy: { bookingRefundDays: number; bookingRefundable: boolean }; created_at: string
}
export type TxnRow = Pick<Txn, 'id' | 'code' | 'project_id' | 'project_name' | 'product_id' | 'unit_name' | 'sku' | 'contact_id' | 'contact_name' | 'owner_id' | 'owner_name' | 'milestone' | 'milestone_at' | 'status' | 'total_vnd' | 'paid_vnd' | 'booking_until' | 'created_at'> & {
  milestone_label: string; milestone_index: number; milestone_count: number; phase: TxnPhase; cancel_pending: boolean; contact_phone: string | null; cancel_outcome: string | null
}

export const TXN_STATUS: Record<string, [string, string]> = { active: ['Đang chạy', 'processing'], completed: ['Hoàn tất', 'success'], cancelled: ['Đã huỷ', 'default'] }
export const PHASE_COLOR: Record<TxnPhase, string> = { held: 'gold', deposited: 'blue', sold: 'green' }
const CANCEL_LABEL: Record<string, string> = { forfeit: 'Mất cọc', refund: 'Hoàn tiền', release: 'Trả căn' }
const PURPOSE: Record<string, string> = { booking: 'Tiền booking', deposit: 'Tiền cọc', installment: 'Thanh toán đợt', transfer_fee: 'Phí chuyển nhượng', other: 'Khác' }
const METHOD: Record<string, string> = { transfer: 'Chuyển khoản', cash: 'Tiền mặt', card: 'Quẹt thẻ', other: 'Khác' }

/** Lỗi tải tệp dạng blob: đọc thông báo tiếng Việt từ JSON */
async function blobError(e: any) {
  try { const j = JSON.parse(await e.response.data.text()); return j.error ?? j.detail ?? errorText(e) } catch { return errorText(e) }
}
function saveBlob(blob: Blob, name: string) {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}
const fileNameOf = (h: string | undefined, fallback: string) => {
  const m = h?.match(/filename\*=UTF-8''([^;]+)/)
  return m ? decodeURIComponent(m[1]!) : fallback
}

// ---------- Danh sách ----------

export function TxnTable({ rows, loading, onOpen, hideProject }: { rows: TxnRow[]; loading?: boolean; onOpen: (id: string) => void; hideProject?: boolean }) {
  return <Table<TxnRow> rowKey="id" size="middle" loading={loading} dataSource={rows} className="txn-table" scroll={{ x: 1100 }}
    onRow={(r) => ({ onClick: () => onOpen(r.id), style: { cursor: 'pointer' } })}
    locale={{ emptyText: 'Chưa có giao dịch. Mở bảng hàng, bấm một căn rồi "Tạo giao dịch".' }}
    columns={[
      { title: 'Mã', dataIndex: 'code', width: 150 },
      { title: 'Căn', dataIndex: 'sku', width: 140, render: (v, r) => <>{v}{!hideProject && <div style={{ fontSize: 12, color: 'var(--muted)' }}>{r.project_name}</div>}</> },
      { title: 'Khách', dataIndex: 'contact_name', render: (v, r) => <>{v}<div style={{ fontSize: 12, color: 'var(--muted)' }}>{r.contact_phone}</div></> },
      { title: 'Mốc', width: 210, render: (_, r) => <Space size={4} wrap><Tag color={PHASE_COLOR[r.phase]} className={`txn-milestone-${r.milestone}`}>{r.milestone_label}</Tag>
        <span style={{ fontSize: 12, color: 'var(--muted)' }}>{r.milestone_index}/{r.milestone_count}</span>{r.cancel_pending && <Tag color="red">Chờ duyệt huỷ</Tag>}</Space> },
      { title: 'Giá trị', dataIndex: 'total_vnd', width: 150, align: 'right', render: vnd },
      { title: 'Đã thu', dataIndex: 'paid_vnd', width: 140, align: 'right', render: vnd },
      { title: 'Phụ trách', dataIndex: 'owner_name', width: 140, render: (v) => v ?? '—' },
      { title: 'Trạng thái', dataIndex: 'status', width: 130, render: (v, r) => <><Tag color={TXN_STATUS[v]?.[1]}>{TXN_STATUS[v]?.[0]}</Tag>{r.cancel_outcome && <div style={{ fontSize: 12 }}>{CANCEL_LABEL[r.cancel_outcome]}</div>}</> },
      { title: 'Cập nhật mốc', dataIndex: 'milestone_at', width: 140, render: dt },
    ]} />
}

// ---------- Tạo giao dịch ----------

export function CreateTxnModal({ open, onClose, onCreated, unit, contactId: presetContact }: {
  open: boolean; onClose: () => void; onCreated: (id: string) => void
  unit?: { id: string; sku: string; projectId: string } | null; contactId?: string | null
}) {
  const { me } = useAuth()
  const approver = can(me, 'unit:approve')
  const [form] = Form.useForm()
  const [busy, setBusy] = useState(false)
  const projects = useLoad<{ id: string; name: string }[]>(open && !unit ? '/re/projects' : null, { status: 'all' })
  const projectId = Form.useWatch('projectId', form) ?? unit?.projectId
  const productId = Form.useWatch('productId', form) ?? unit?.id
  const contactId = Form.useWatch('contactId', form)
  const board = useLoad<any>(open && !unit && projectId ? `/re/projects/${projectId}/board` : null)
  const sheets = useLoad<Sheet[]>(open && productId ? '/re/price-sheets' : null, { productId, ...(contactId ? { contactId } : {}) })
  const cfg = useLoad<any>(open && projectId ? `/re/projects/${projectId}/txn-config` : null)
  useEffect(() => { if (open) form.setFieldsValue({ contactId: presetContact ?? undefined, priceSheetId: undefined, coOwners: [], note: '' }) }, [open, presetContact, form])
  const unitOptions = useMemo(() => Object.values<any>(board.data?.units ?? {})
    .filter((u) => (u.phase === 'open' && u.status.sellable) || (u.phase === 'held' && u.hold?.heldBy === me?.userId))
    .sort((a, b) => a.sku.localeCompare(b.sku, 'vi', { numeric: true }))
    .map((u) => ({ value: u.id, label: `${u.sku} · ${vnd(u.price_vnd)}${u.phase === 'held' ? ' · bạn đang giữ' : ''}` })), [board.data, me?.userId])
  const usable = (sheets.data ?? []).filter((s) => s.status === 'ready' || s.status === 'approved')
  const submit = async () => {
    let v: any
    try { v = await form.validateFields() } catch { return }
    setBusy(true)
    try {
      const r = await call(api.post('/re/transactions', {
        productId: unit?.id ?? v.productId, contactId: v.contactId, priceSheetId: v.priceSheetId || null, note: v.note || null,
        coOwners: (v.coOwners ?? []).filter((o: any) => o?.name).map((o: any) => ({ name: o.name, relation: o.relation || null, phone: o.phone || null, idNumber: o.idNumber || null })),
        ...(v.startMilestone ? { startMilestone: v.startMilestone } : {}),
      }), 'Đã tạo giao dịch')
      if (r) { onCreated(r.id); onClose() }
    } finally { setBusy(false) }
  }
  return <Modal open={open} title={unit ? `Tạo giao dịch căn ${unit.sku}` : 'Tạo giao dịch căn'} onCancel={onClose} onOk={submit} okText="Tạo giao dịch" cancelText="Huỷ"
    confirmLoading={busy} destroyOnHidden width={640} className="txn-create-modal">
    <Alert type="info" showIcon style={{ marginBottom: 12 }} title="Giao dịch bắt đầu ở mốc đầu (giữ chỗ). Giá lấy từ phiếu tính giá đã duyệt hoặc giá căn hiện hành, không nhập tay." />
    <Form form={form} layout="vertical" preserve={false}>
      {!unit && <Space.Compact block>
        <Form.Item name="projectId" label="Dự án" style={{ width: '45%' }} rules={[{ required: true, message: 'Chọn dự án' }]}>
          <Select showSearch optionFilterProp="label" options={(projects.data ?? []).map((p) => ({ value: p.id, label: p.name }))} onChange={() => form.setFieldValue('productId', undefined)} />
        </Form.Item>
        <Form.Item name="productId" label="Căn" style={{ width: '55%' }} rules={[{ required: true, message: 'Chọn căn' }]}>
          <Select showSearch optionFilterProp="label" loading={board.loading} disabled={!projectId} options={unitOptions} placeholder="Căn còn bán hoặc bạn đang giữ" className="txn-unit-select" />
        </Form.Item>
      </Space.Compact>}
      <Form.Item name="contactId" label="Khách mua" rules={[{ required: true, message: 'Chọn khách' }]}>
        <ContactSelect placeholder="Tìm khách theo tên, số điện thoại" />
      </Form.Item>
      <Form.Item name="priceSheetId" label="Phiếu tính giá" extra={usable.length ? 'Chọn phiếu đã duyệt để chốt giá sau chiết khấu và tiền cọc theo phương án' : 'Chưa có phiếu dùng được cho căn này: giá lấy theo giá căn hiện hành'}>
        <Select allowClear options={usable.map((s) => ({ value: s.id, label: `${s.code} · ${vnd(s.net_vnd)} · ${s.snapshot.plan?.name ?? 'không phương án'}${s.contact_name ? ` · ${s.contact_name}` : ''}` }))} className="txn-sheet-select" />
      </Form.Item>
      <Typography.Text strong>Người đồng sở hữu</Typography.Text>
      <Form.List name="coOwners">{(fields, { add, remove }) => <>
        {fields.map((f) => <Space.Compact key={f.key} block style={{ marginTop: 6 }}>
          <Form.Item name={[f.name, 'name']} noStyle rules={[{ required: true, message: 'Nhập tên' }]}><Input placeholder="Họ tên" style={{ width: '32%' }} /></Form.Item>
          <Form.Item name={[f.name, 'relation']} noStyle><Input placeholder="Quan hệ" style={{ width: '18%' }} /></Form.Item>
          <Form.Item name={[f.name, 'phone']} noStyle><Input placeholder="SĐT" style={{ width: '20%' }} /></Form.Item>
          <Form.Item name={[f.name, 'idNumber']} noStyle><Input placeholder="CCCD" style={{ width: '22%' }} /></Form.Item>
          <Button icon={<DeleteOutlined />} onClick={() => remove(f.name)} aria-label="Bỏ người đồng sở hữu" />
        </Space.Compact>)}
        <Button type="dashed" size="small" icon={<PlusOutlined />} onClick={() => add({})} style={{ marginTop: 6, marginBottom: 12 }} disabled={fields.length >= 5}>Thêm người đồng sở hữu</Button>
      </>}</Form.List>
      {approver && cfg.data && <Form.Item name="startMilestone" label="Bắt đầu từ mốc (nhập giao dịch đang chạy từ trước)" extra="Chỉ quản lý. Bỏ trống để bắt đầu từ mốc đầu.">
        <Select allowClear options={cfg.data.config.milestones.map((m: any) => ({ value: m.key, label: m.label }))} />
      </Form.Item>}
      <Form.Item name="note" label="Ghi chú"><Input.TextArea rows={2} maxLength={1000} /></Form.Item>
    </Form>
  </Modal>
}

// ---------- Chi tiết ----------

const EVENT_TEXT = (e: TxnEvent, label: (k: string | null) => string): string => {
  switch (e.kind) {
    case 'created': return `Tạo giao dịch ở mốc ${label(e.to_value)}`
    case 'milestone': return `${label(e.from_value)} → ${label(e.to_value)}${e.data?.skipped?.length ? ` (bỏ qua ${e.data.skipped.join(', ')})` : ''}`
    case 'override': return `${label(e.from_value)} → ${label(e.to_value)}: quản lý cho qua (${(e.data?.missing ?? []).join('; ')}). Lý do: ${e.data?.reason ?? ''}`
    case 'document': return `Nộp giấy tờ ${e.note ?? ''}`
    case 'document_removed': return 'Gỡ giấy tờ'
    case 'payment': return `Thu ${e.note ?? ''}`
    case 'refund': return e.note ?? 'Hoàn tiền'
    case 'cancel_requested': return `Đề nghị huỷ (${CANCEL_LABEL[e.to_value ?? ''] ?? ''}${e.data?.refundVnd ? ` ${vnd(e.data.refundVnd)}` : ''}): ${e.note ?? ''}`
    case 'cancel_rejected': return `Từ chối đề nghị huỷ${e.note ? `: ${e.note}` : ''}`
    case 'cancel': return `Huỷ giao dịch: ${CANCEL_LABEL[e.to_value ?? ''] ?? ''}${e.data?.refund ? `, hoàn ${vnd(e.data.refund)}` : ''}${e.data?.retained ? `, giữ lại ${vnd(e.data.retained)}` : ''}. ${e.note ?? ''}`
    case 'change_unit': return `Đổi căn ${e.from_value} → ${e.to_value}: ${e.data?.diff ? (e.data.diff > 0 ? `khách đóng thêm ${vnd(e.data.diff)}` : `giảm ${vnd(-e.data.diff)}`) : 'giá không đổi'}. ${e.note ?? ''}`
    case 'transfer': return `Chuyển nhượng từ ${e.from_value} sang ${e.to_value}${e.data?.feeVnd ? `, phí ${vnd(e.data.feeVnd)}` : ''}. ${e.note ?? ''}`
    case 'owner': return 'Đổi người phụ trách'
    case 'contract_generated': return `Tạo hợp đồng từ mẫu "${e.to_value}" (${e.note})`
    default: return e.note ?? e.kind
  }
}

export function TxnDrawer({ id, onClose, onChanged }: { id: string | null; onClose: () => void; onChanged?: () => void }) {
  const { me } = useAuth()
  const s = useLoad<Txn>(id ? `/re/transactions/${id}` : null)
  const [action, setAction] = useState<'pay' | 'refund' | 'cancel' | 'change' | 'transfer' | 'decide' | null>(null)
  if (!id) return null
  const t = s.data
  const hold = can(me, 'unit:hold')
  const approver = can(me, 'unit:approve')
  const refresh = () => { void s.reload(); onChanged?.() }
  const label = (k: string | null) => t?.milestones.find((m) => m.key === k)?.label ?? k ?? ''
  const active = t?.status === 'active'
  const menu = t ? [
    ...(can(me, 'payment:record') && t.status !== 'cancelled' ? [{ key: 'pay', label: 'Ghi thu tiền' }] : []),
    ...(can(me, 'payment:refund') && t.paid_vnd > t.forfeited_vnd ? [{ key: 'refund', label: 'Ghi hoàn tiền' }] : []),
    ...(hold && active && t.phase !== 'sold' && !t.cancel_request ? [{ key: 'change', label: 'Đổi căn' }] : []),
    ...(approver && t.status !== 'cancelled' ? [{ key: 'transfer', label: 'Chuyển nhượng' }] : []),
    ...(hold && active && t.phase !== 'sold' && !t.cancel_request ? [{ key: 'cancel', label: approver || t.phase === 'held' ? 'Huỷ giao dịch' : 'Đề nghị huỷ cọc', danger: true }] : []),
  ] : []
  return <Drawer open onClose={onClose} size={880} destroyOnHidden className="txn-drawer"
    title={t ? <Space wrap>Giao dịch {t.code}<Tag color={TXN_STATUS[t.status]?.[1]}>{TXN_STATUS[t.status]?.[0]}</Tag>
      <Tag color={PHASE_COLOR[t.phase]}>{t.milestone_label}</Tag>{t.cancel_request && <Tag color="red">Chờ duyệt huỷ</Tag>}</Space> : 'Giao dịch'}
    extra={t && menu.length ? <Dropdown menu={{ items: menu, onClick: ({ key }) => setAction(key as never) }}><Button className="txn-actions">Thao tác <DownOutlined /></Button></Dropdown> : null}>
    {s.error && <Alert type="error" showIcon title={s.error} />}
    {!t ? <Spin /> : <>
      {t.cancel_request && <Alert type="warning" showIcon style={{ marginBottom: 12 }} className="txn-cancel-request"
        title={`Đề nghị ${CANCEL_LABEL[t.cancel_request.outcome]?.toLowerCase()}${t.cancel_request.refundVnd ? ` ${vnd(t.cancel_request.refundVnd)}` : ''} lúc ${dt(t.cancel_request.requestedAt)}`}
        description={<>{t.cancel_request.reason}<div style={{ fontSize: 12 }}>Chính sách: {CANCEL_LABEL[t.cancel_request.policy] ?? '—'}</div></>}
        action={approver ? <Button type="primary" onClick={() => setAction('decide')} className="txn-decide-cancel">Duyệt</Button> : undefined} />}
      {t.status === 'cancelled' && <Alert type="info" showIcon style={{ marginBottom: 12 }} title={`Đã huỷ ${dt(t.cancelled_at)}: ${CANCEL_LABEL[t.cancel_outcome ?? ''] ?? ''}`} description={t.cancel_reason} />}
      <Descriptions size="small" column={2} bordered items={[
        { label: 'Căn', children: <>{t.sku} <span style={{ color: 'var(--muted)' }}>({[t.block_name && `block ${t.block_name}`, t.floor && `tầng ${t.floor}`].filter(Boolean).join(', ')})</span></> },
        { label: 'Dự án', children: <Link to={`/projects/${t.project_id}`}>{t.project_name}</Link> },
        { label: 'Khách mua', children: <Link to={`/contacts/${t.contact_id}`}>{t.contact_name}</Link> },
        { label: 'Phụ trách', children: t.owner_name ?? '—' },
        { label: 'Đồng sở hữu', span: 2, children: t.co_owners.length ? t.co_owners.map((o) => [o.name, o.relation, o.phone].filter(Boolean).join(', ')).join('; ') : '—' },
        { label: 'Giá niêm yết', children: vnd(t.price_vnd) }, { label: 'Chiết khấu', children: vnd(t.discount_vnd) },
        { label: 'Giá trị giao dịch', children: <b className="txn-total">{vnd(t.total_vnd)}</b> },
        { label: 'Phiếu tính giá', children: t.price_sheet ? <Link to={`/projects/price-sheets`}>{t.price_sheet.code}{t.price_sheet.plan ? ` · ${t.price_sheet.plan.name}` : ''}</Link> : 'Theo giá căn' },
        { label: 'Booking / cọc cần thu', children: `${vnd(t.booking_vnd)} / ${vnd(t.deposit_vnd)}` },
        { label: 'Đã thu', children: <><b className="txn-paid">{vnd(t.paid_vnd)}</b>{t.forfeited_vnd ? <span style={{ color: 'var(--muted)' }}> (mất cọc {vnd(t.forfeited_vnd)})</span> : null}</> },
        ...(t.booking_until ? [{ label: 'Hạn hoàn booking', children: <>{d(t.booking_until)} {t.phase === 'held' && <Tag color={t.policy.bookingRefundable ? 'green' : 'orange'}>{t.policy.bookingRefundable ? 'còn hạn hoàn 100%' : 'quá hạn hoàn'}</Tag>}</> }] : []),
        ...(t.hold && t.hold.status === 'active' ? [{ label: 'Giữ chỗ đến', children: dt(t.hold.expires_at) }] : []),
      ]} />
      <Steps size="small" style={{ margin: '20px 0 8px' }} className="txn-steps" current={t.milestones.findIndex((m) => m.state === 'current')}
        status={t.status === 'cancelled' ? 'error' : t.status === 'completed' ? 'finish' : 'process'}
        items={t.milestones.map((m) => ({ title: m.label, content: <span style={{ fontSize: 11 }}>{m.missingDocs.length && m.state !== 'todo' ? `thiếu ${m.missingDocs.length} giấy tờ` : ''}</span> }))} />
      <Tabs defaultActiveKey="next" items={[
        ...(active ? [{ key: 'next', label: 'Chuyển mốc', children: <AdvancePanel t={t} onDone={refresh} /> }] : []),
        { key: 'docs', label: 'Giấy tờ', children: <DocsPanel t={t} onDone={refresh} /> },
        { key: 'money', label: `Tiền (${t.payments.length})`, children: <PaymentsPanel t={t} onAction={(a) => setAction(a)} /> },
        { key: 'info', label: 'Thông tin thêm', children: <InfoPanel t={t} onDone={refresh} /> },
        { key: 'contract', label: 'Hợp đồng', children: <ContractPanel t={t} onDone={refresh} /> },
        { key: 'history', label: 'Lịch sử', children: <Timeline className="txn-history" items={t.events.map((e) => ({
          color: e.kind === 'cancel' ? 'red' : e.kind === 'override' ? 'orange' : e.kind === 'milestone' || e.kind === 'created' ? 'blue' : 'gray',
          content: <div className={`txn-event txn-event-${e.kind}`}><small style={{ color: 'var(--muted)' }}>{dt(e.created_at)} · {e.actor_name ?? ''}</small><div>{EVENT_TEXT(e, label)}</div></div>,
        }))} /> },
      ]} />
      <PayModal t={t} mode={action === 'pay' || action === 'refund' ? action : null} onClose={() => setAction(null)} onDone={refresh} />
      <CancelModal t={t} open={action === 'cancel'} approver={approver} onClose={() => setAction(null)} onDone={refresh} />
      <DecideCancelModal t={t} open={action === 'decide'} onClose={() => setAction(null)} onDone={refresh} />
      <ChangeUnitModal t={t} open={action === 'change'} onClose={() => setAction(null)} onDone={refresh} />
      <TransferModal t={t} open={action === 'transfer'} onClose={() => setAction(null)} onDone={refresh} />
    </>}
  </Drawer>
}

function FileLink({ f }: { f: DocFile }) {
  return <a onClick={() => void download(`/attachments/${f.attachment_id}/download`, {}, f.file_name)} className="txn-doc-file"><PaperClipOutlined /> {f.file_name}</a>
}

function DocUpload({ t, milestone, docKey, onDone, small }: { t: Txn; milestone: string; docKey: string; onDone: () => void; small?: boolean }) {
  const [busy, setBusy] = useState(false)
  return <Upload showUploadList={false} accept=".pdf,.png,.jpg,.jpeg,.webp,.doc,.docx"
    customRequest={async ({ file }) => {
      setBusy(true)
      const fd = new FormData()
      fd.append('file', file as Blob)
      fd.append('milestone', milestone)
      fd.append('docKey', docKey)
      try { await api.post(`/re/transactions/${t.id}/documents`, fd); message.success('Đã nộp giấy tờ'); onDone() } catch (e) { message.error(errorText(e)) } finally { setBusy(false) }
    }}>
    <Button size="small" icon={<UploadOutlined />} loading={busy} className={`txn-doc-upload txn-doc-upload-${docKey}`} type={small ? 'link' : 'default'}>Nộp tệp</Button>
  </Upload>
}

function DocChecklist({ t, m, onDone, canUpload }: { t: Txn; m: TxnMilestone; onDone: () => void; canUpload: boolean }) {
  const { me } = useAuth()
  const approver = can(me, 'unit:approve')
  const remove = async (docId: string) => { if (await call(api.delete(`/re/transactions/${t.id}/documents/${docId}`), 'Đã gỡ giấy tờ')) onDone() }
  const items = m.docs.some((x) => x.key === 'khac') ? m.docs : [...m.docs, { key: 'khac', label: 'Giấy tờ khác', required: false, files: [] }]
  return <div className={`txn-doc-list txn-doc-list-${m.key}`}>{items.map((doc) => (
    <div key={doc.key} style={{ display: 'flex', alignItems: 'flex-start', gap: 8, padding: '6px 0', borderBottom: '1px solid var(--ant-color-split, #f0f0f0)' }}>
      <Space orientation="vertical" size={2} style={{ width: '100%' }}>
        <Space>{doc.files.length ? <Tag color="green">Đã nộp</Tag> : doc.required ? <Tag color="red">Bắt buộc</Tag> : <Tag>Không bắt buộc</Tag>}<span>{doc.label}</span></Space>
        {doc.files.map((f) => <Space key={f.id} size={4}><FileLink f={f} /><small style={{ color: 'var(--muted)' }}>{f.uploaded_by_name} · {dt(f.created_at)}</small>
          {(approver || (f.uploaded_by === me?.userId && m.state === 'todo')) && <Popconfirm title="Gỡ tệp này?" okText="Gỡ" cancelText="Không" onConfirm={() => remove(f.id)}>
            <Button type="text" size="small" danger icon={<DeleteOutlined />} aria-label="Gỡ tệp" /></Popconfirm>}</Space>)}
      </Space>
      {canUpload && <DocUpload t={t} milestone={m.key} docKey={doc.key} onDone={onDone} small />}
    </div>
  ))}</div>
}

function AdvancePanel({ t, onDone }: { t: Txn; onDone: () => void }) {
  const { me } = useAuth()
  const approver = can(me, 'unit:approve')
  const hold = can(me, 'unit:hold')
  const later = t.milestones.filter((m) => m.state === 'todo')
  const [to, setTo] = useState<string | undefined>(later[0]?.key)
  const [override, setOverride] = useState(false)
  const [reason, setReason] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => { setTo(later[0]?.key); setOverride(false); setReason('') }, [t.milestone]) // eslint-disable-line react-hooks/exhaustive-deps
  const target = t.milestones.find((m) => m.key === to)
  if (!later.length) return <Empty description="Đã tới mốc cuối" />
  if (!target) return null
  const problems = [...target.missingDocs.map((x) => `Thiếu ${x}`), ...(target.moneyShort > 0 ? [`Chưa thu đủ ${target.money === 'booking' ? 'tiền booking' : 'tiền cọc'}: còn thiếu ${vnd(target.moneyShort)} (cần ${vnd(target.moneyNeed)})`] : [])]
  const go = async () => {
    setBusy(true)
    try {
      const r = await call(api.post(`/re/transactions/${t.id}/advance`, { to, override: override && problems.length > 0, overrideReason: reason || null, note: note || null }), `Đã chuyển sang ${target.label}`)
      if (r) { setNote(''); onDone() }
    } finally { setBusy(false) }
  }
  return <div className="txn-advance">
    <Space wrap style={{ marginBottom: 12 }}>
      <span>Chuyển tới mốc</span>
      <Select value={to} onChange={(v) => { setTo(v); setOverride(false) }} style={{ width: 220 }} className="txn-advance-target"
        options={later.map((m) => ({ value: m.key, label: `${m.index}. ${m.label}` }))} />
      <Tag color={PHASE_COLOR[target.phase]}>{target.phaseLabel}</Tag>
    </Space>
    {target.money && <Alert style={{ marginBottom: 8 }} type={target.moneyShort > 0 ? 'warning' : 'success'} showIcon
      title={`${target.money === 'booking' ? 'Tiền booking' : 'Tiền cọc'} cần thu ${vnd(target.moneyNeed)}; đã thu ${vnd(t.paid_vnd)}`} />}
    <Typography.Text strong>Giấy tờ của mốc "{target.label}"</Typography.Text>
    <DocChecklist t={t} m={target} onDone={onDone} canUpload={hold} />
    {problems.length > 0 && <Alert type="error" showIcon style={{ margin: '8px 0' }} className="txn-advance-problems" title="Chưa chuyển mốc được"
      description={<ul style={{ margin: 0, paddingLeft: 18 }}>{problems.map((p) => <li key={p}>{p}</li>)}</ul>} />}
    {problems.length > 0 && approver && <div style={{ marginBottom: 8 }}>
      <Checkbox checked={override} onChange={(e) => setOverride(e.target.checked)} className="txn-override">Cho qua (quản lý chịu trách nhiệm, ghi lý do)</Checkbox>
      {override && <Input.TextArea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Lý do cho qua, ví dụ: HĐ cọc chờ CĐT ký, bổ sung trong 3 ngày" style={{ marginTop: 6 }} maxLength={500} className="txn-override-reason" />}
    </div>}
    <Input.TextArea rows={1} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Ghi chú (không bắt buộc)" style={{ marginBottom: 8 }} maxLength={1000} />
    <Button type="primary" onClick={go} loading={busy} disabled={!hold || (problems.length > 0 && !(override && reason.trim().length >= 3))} className="txn-advance-go">
      Chuyển sang {target.label}
    </Button>
  </div>
}

function DocsPanel({ t, onDone }: { t: Txn; onDone: () => void }) {
  const { me } = useAuth()
  return <div className="txn-docs">
    {t.milestones.map((m) => <div key={m.key} style={{ marginBottom: 12 }}>
      <Space><Typography.Text strong>{m.index}. {m.label}</Typography.Text>{m.state === 'current' && <Tag color="blue">Hiện tại</Tag>}{m.state === 'done' && <Tag>Đã qua</Tag>}
        {m.missingDocs.length > 0 && m.state !== 'todo' && <Tag color="orange">Thiếu: {m.missingDocs.join(', ')}</Tag>}</Space>
      <DocChecklist t={t} m={m} onDone={onDone} canUpload={can(me, 'unit:hold') && t.status !== 'cancelled'} />
    </div>)}
  </div>
}

function PaymentsPanel({ t, onAction }: { t: Txn; onAction: (a: 'pay' | 'refund') => void }) {
  const { me } = useAuth()
  return <>
    <Space style={{ marginBottom: 8 }}>
      {can(me, 'payment:record') && t.status !== 'cancelled' && <Button type="primary" onClick={() => onAction('pay')} className="txn-pay">Ghi thu tiền</Button>}
      {can(me, 'payment:refund') && t.paid_vnd > t.forfeited_vnd && <Button onClick={() => onAction('refund')} className="txn-refund">Ghi hoàn tiền</Button>}
      <Typography.Text type="secondary">Đã thu {vnd(t.paid_vnd)} / {vnd(t.total_vnd)} · còn {vnd(t.remaining_vnd)}</Typography.Text>
    </Space>
    <Table<Payment> size="small" rowKey="id" dataSource={t.payments} pagination={false} className="txn-payments"
      columns={[
        { title: 'Ngày', dataIndex: 'paid_at', width: 100, render: d },
        { title: 'Loại', width: 150, render: (_, x) => (x.kind === 'refund' ? <Tag color="orange">Hoàn tiền</Tag> : x.kind === 'forfeit' ? <Tag color="red">Mất cọc (giữ lại)</Tag> : PURPOSE[x.purpose] ?? x.purpose) },
        { title: 'Số tiền', dataIndex: 'amount_vnd', width: 150, align: 'right', render: (v, x) => (x.kind === 'refund' ? `-${vnd(v)}` : vnd(v)) },
        { title: 'Hình thức', dataIndex: 'method', width: 110, render: (v) => METHOD[v] ?? v },
        { title: 'Ghi chú', render: (_, x) => [x.reference, x.note].filter(Boolean).join(' · ') || '—' },
        { title: 'Người ghi', dataIndex: 'recorded_by_name', width: 130 },
      ]} />
  </>
}

function InfoPanel({ t, onDone }: { t: Txn; onDone: () => void }) {
  const { me } = useAuth()
  const approver = can(me, 'unit:approve')
  const [edit, setEdit] = useState(false)
  const [form] = Form.useForm()
  const [busy, setBusy] = useState(false)
  const save = async () => {
    let v: any
    try { v = await form.validateFields() } catch { return }
    setBusy(true)
    try {
      const body: any = { note: v.note || null, coOwners: (v.coOwners ?? []).filter((o: any) => o?.name).map((o: any) => ({ name: o.name, relation: o.relation || null, phone: o.phone || null, idNumber: o.idNumber || null })) }
      if (approver) { body.bookingVnd = v.bookingVnd ?? 0; body.depositVnd = v.depositVnd ?? 0 }
      if (await call(api.patch(`/re/transactions/${t.id}`, body), 'Đã lưu')) { setEdit(false); onDone() }
    } finally { setBusy(false) }
  }
  return <>
    {can(me, 'unit:hold') && t.status !== 'cancelled' && <Button size="small" onClick={() => setEdit(true)} style={{ marginBottom: 8 }} className="txn-edit">Sửa đồng sở hữu, ghi chú{approver ? ', số tiền booking và cọc' : ''}</Button>}
    {t.note && <Alert type="info" title={t.note} style={{ marginBottom: 8 }} />}
    <CustomFieldsCard entity="transaction" recordId={t.id} values={t.custom} canWrite={can(me, 'unit:hold') && t.status !== 'cancelled'} title="Trường của giao dịch" onSaved={onDone} />
    <Modal open={edit} title="Sửa giao dịch" onCancel={() => setEdit(false)} onOk={save} confirmLoading={busy} okText="Lưu" cancelText="Huỷ" destroyOnHidden width={620}>
      <Form form={form} layout="vertical" preserve={false} initialValues={{ note: t.note ?? '', coOwners: t.co_owners, bookingVnd: t.booking_vnd, depositVnd: t.deposit_vnd }}>
        <Typography.Text strong>Người đồng sở hữu</Typography.Text>
        <Form.List name="coOwners">{(fields, { add, remove }) => <>
          {fields.map((f) => <Space.Compact key={f.key} block style={{ marginTop: 6 }}>
            <Form.Item name={[f.name, 'name']} noStyle rules={[{ required: true, message: 'Nhập tên' }]}><Input placeholder="Họ tên" style={{ width: '32%' }} /></Form.Item>
            <Form.Item name={[f.name, 'relation']} noStyle><Input placeholder="Quan hệ" style={{ width: '18%' }} /></Form.Item>
            <Form.Item name={[f.name, 'phone']} noStyle><Input placeholder="SĐT" style={{ width: '20%' }} /></Form.Item>
            <Form.Item name={[f.name, 'idNumber']} noStyle><Input placeholder="CCCD" style={{ width: '22%' }} /></Form.Item>
            <Button icon={<DeleteOutlined />} onClick={() => remove(f.name)} aria-label="Bỏ" />
          </Space.Compact>)}
          <Button type="dashed" size="small" icon={<PlusOutlined />} onClick={() => add({})} style={{ margin: '6px 0 12px' }} disabled={fields.length >= 5}>Thêm người</Button>
        </>}</Form.List>
        {approver && <Space.Compact block>
          <Form.Item name="bookingVnd" label="Tiền booking cần thu (₫)" style={{ width: '50%' }}><InputNumber min={0} style={{ width: '100%' }} {...numInputProps(0)} /></Form.Item>
          <Form.Item name="depositVnd" label="Tiền cọc cần thu (₫)" style={{ width: '50%' }}><InputNumber min={0} style={{ width: '100%' }} {...numInputProps(0)} /></Form.Item>
        </Space.Compact>}
        <Form.Item name="note" label="Ghi chú"><Input.TextArea rows={3} maxLength={1000} /></Form.Item>
      </Form>
    </Modal>
  </>
}

function ContractPanel({ t, onDone }: { t: Txn; onDone: () => void }) {
  const { me } = useAuth()
  const tpl = useLoad<{ templates: { id: string; name: string; project_id: string | null; milestone: string | null; active: boolean }[] }>('/re/contract-templates', { projectId: t.project_id })
  const [templateId, setTemplateId] = useState<string>()
  const [busy, setBusy] = useState<'docx' | 'pdf' | null>(null)
  const list = (tpl.data?.templates ?? []).filter((x) => x.active)
  useEffect(() => { if (!templateId && list.length) setTemplateId((list.find((x) => x.milestone === t.milestone) ?? list[0])!.id) }, [list.length]) // eslint-disable-line react-hooks/exhaustive-deps
  const gen = async (format: 'docx' | 'pdf') => {
    setBusy(format)
    try {
      const r = await api.post(`/re/transactions/${t.id}/contract`, { templateId, format }, { responseType: 'blob' })
      saveBlob(r.data, fileNameOf(r.headers['content-disposition'], `hop-dong-${t.code}.${format}`))
      message.success('Đã tạo hợp đồng và lưu vào tệp của giao dịch')
      onDone()
    } catch (e) { message.error(await blobError(e)) } finally { setBusy(null) }
  }
  if (!list.length) return <Empty description={<>Chưa có mẫu hợp đồng. {can(me, 'product:manage') ? <>Tải mẫu Word ở <Link to={`/projects/${t.project_id}?tab=txn`}>dự án, tab Giao dịch và hợp đồng</Link>.</> : 'Nhờ quản lý tải mẫu Word.'}</>} />
  const generated = t.events.filter((e) => e.kind === 'contract_generated')
  return <div className="txn-contract">
    <Space wrap style={{ marginBottom: 12 }}>
      <Select value={templateId} onChange={setTemplateId} style={{ width: 300 }} options={list.map((x) => ({ value: x.id, label: x.name }))} className="txn-contract-template" />
      <Button icon={<FileWordOutlined />} loading={busy === 'docx'} disabled={!can(me, 'unit:hold') || t.status === 'cancelled'} onClick={() => gen('docx')} className="txn-contract-docx">Xuất Word</Button>
      <Tooltip title="Bản in nhanh định dạng cơ bản; cần đúng định dạng thì xuất Word rồi in từ Word">
        <Button icon={<FilePdfOutlined />} loading={busy === 'pdf'} disabled={!can(me, 'unit:hold') || t.status === 'cancelled'} onClick={() => gen('pdf')} className="txn-contract-pdf">Xuất PDF</Button>
      </Tooltip>
    </Space>
    <Typography.Paragraph type="secondary">Số liệu (giá, chiết khấu, tiền cọc, lịch đợt) lấy từ giao dịch và phiếu tính giá trong hệ thống. Bản đã ký nộp ở tab Giấy tờ của mốc tương ứng.</Typography.Paragraph>
    {generated.length > 0 && <div className="txn-contracts-generated"><Typography.Text strong>Đã tạo</Typography.Text>{generated.map((e) => <div key={e.id} style={{ padding: '4px 0' }}>
      <a onClick={() => void download(`/attachments/${e.data.attachmentId}/download`, {}, e.note ?? 'hop-dong')}><PaperClipOutlined /> {e.note}</a><small style={{ color: 'var(--muted)', marginLeft: 8 }}>{e.actor_name} · {dt(e.created_at)}</small>
    </div>)}</div>}
  </div>
}

function PayModal({ t, mode, onClose, onDone }: { t: Txn; mode: 'pay' | 'refund' | null; onClose: () => void; onDone: () => void }) {
  const [form] = Form.useForm()
  const [busy, setBusy] = useState(false)
  const next = t.milestones.find((m) => m.state === 'todo' && m.money)
  useEffect(() => {
    if (!mode) return
    if (mode === 'pay') form.setFieldsValue({ purpose: next?.money ?? 'installment', amountVnd: next?.moneyShort || undefined, method: 'transfer', paidAt: dayjs(), reference: '', note: '' })
    else form.setFieldsValue({ amountVnd: undefined, method: 'transfer', paidAt: dayjs(), note: '' })
  }, [mode]) // eslint-disable-line react-hooks/exhaustive-deps
  const submit = async () => {
    let v: any
    try { v = await form.validateFields() } catch { return }
    setBusy(true)
    try {
      const body = { ...v, paidAt: v.paidAt ? dayjs(v.paidAt).format('YYYY-MM-DD') : undefined, reference: v.reference || null, note: mode === 'refund' ? v.note : v.note || null }
      if (await call(api.post(`/re/transactions/${t.id}/${mode === 'pay' ? 'payments' : 'refunds'}`, body), mode === 'pay' ? 'Đã ghi thu' : 'Đã ghi hoàn')) { onClose(); onDone() }
    } finally { setBusy(false) }
  }
  return <Modal open={!!mode} title={mode === 'pay' ? 'Ghi thu tiền' : 'Ghi hoàn tiền cho khách'} onCancel={onClose} onOk={submit} confirmLoading={busy} okText="Lưu" cancelText="Huỷ" destroyOnHidden className="txn-pay-modal" forceRender>
    <Form form={form} layout="vertical">
      {mode === 'pay' && <Form.Item name="purpose" label="Khoản thu"><Select options={Object.entries(PURPOSE).map(([value, label]) => ({ value, label }))} /></Form.Item>}
      <Form.Item name="amountVnd" label="Số tiền (₫)" rules={[{ required: true, message: 'Nhập số tiền' }]}><InputNumber min={1} style={{ width: '100%' }} {...numInputProps(0)} className="txn-pay-amount" /></Form.Item>
      <Space.Compact block>
        <Form.Item name="method" label="Hình thức" style={{ width: '50%' }}><Select options={Object.entries(METHOD).map(([value, label]) => ({ value, label }))} /></Form.Item>
        <Form.Item name="paidAt" label="Ngày" style={{ width: '50%' }}><DatePickerLite /></Form.Item>
      </Space.Compact>
      {mode === 'pay' && <Form.Item name="reference" label="Số phiếu thu, mã giao dịch ngân hàng"><Input maxLength={100} /></Form.Item>}
      <Form.Item name="note" label={mode === 'refund' ? 'Lý do hoàn' : 'Ghi chú'} rules={mode === 'refund' ? [{ required: true, min: 3, message: 'Ghi lý do hoàn' }] : []}><Input.TextArea rows={2} maxLength={500} /></Form.Item>
    </Form>
  </Modal>
}

/** Ô ngày định dạng Việt Nam */
function DatePickerLite(props: any) {
  return <DatePicker format="DD/MM/YYYY" style={{ width: '100%' }} {...props} />
}

function CancelModal({ t, open, approver, onClose, onDone }: { t: Txn; open: boolean; approver: boolean; onClose: () => void; onDone: () => void }) {
  const paid = t.paid_vnd
  const policy = paid === 0 ? 'release' : t.phase === 'held' ? (t.policy.bookingRefundable ? 'refund' : 'forfeit') : 'forfeit'
  const [outcome, setOutcome] = useState<string>(policy)
  const [refund, setRefund] = useState<number | null>(paid)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => { if (open) { setOutcome(policy); setRefund(paid); setReason('') } }, [open]) // eslint-disable-line react-hooks/exhaustive-deps
  const needsApproval = t.phase !== 'held' || outcome !== policy || (outcome === 'refund' && (refund ?? 0) !== paid)
  const submit = async () => {
    setBusy(true)
    try {
      const r = await call(api.post(`/re/transactions/${t.id}/cancel`, { outcome, refundVnd: outcome === 'refund' ? refund : null, reason }))
      if (r) { message.success(r.status === 'cancelled' ? 'Đã huỷ giao dịch' : 'Đã gửi đề nghị huỷ cho quản lý duyệt'); onClose(); onDone() }
    } finally { setBusy(false) }
  }
  return <Modal open={open} title={approver || !needsApproval ? 'Huỷ giao dịch' : 'Đề nghị huỷ (chờ quản lý duyệt)'} onCancel={onClose} onOk={submit} confirmLoading={busy}
    okText={approver || !needsApproval ? 'Huỷ giao dịch' : 'Gửi đề nghị'} okButtonProps={{ danger: true, disabled: reason.trim().length < 3 }} cancelText="Không" destroyOnHidden className="txn-cancel-modal">
    <Alert type="info" showIcon style={{ marginBottom: 12 }} title={`Theo chính sách: ${CANCEL_LABEL[policy]}`}
      description={paid === 0 ? 'Khách chưa đóng tiền: trả căn về giỏ hàng ngay.' : t.phase === 'held'
        ? `Booking hoàn 100% nếu khách không cọc trong ${t.policy.bookingRefundDays} ngày (hạn ${d(t.booking_until)}). ${t.policy.bookingRefundable ? 'Còn hạn hoàn.' : 'Đã quá hạn hoàn.'}`
        : 'Đã đặt cọc: mặc định mất cọc. Hoàn cọc hoặc khác chính sách cần quản lý duyệt.'} />
    <Radio.Group value={outcome} onChange={(e) => setOutcome(e.target.value)} style={{ marginBottom: 12 }} className="txn-cancel-outcome"
      options={[{ value: 'release', label: 'Trả căn (chưa thu tiền)', disabled: paid > 0 }, { value: 'refund', label: 'Hoàn tiền cho khách', disabled: paid === 0 }, { value: 'forfeit', label: 'Mất cọc', disabled: paid === 0 }]} />
    {outcome === 'refund' && <div style={{ marginBottom: 12 }}>Số tiền hoàn (tối đa {vnd(paid)}): <InputNumber min={1} max={paid} value={refund} onChange={setRefund} style={{ width: 200 }} {...numInputProps(0)} className="txn-cancel-refund" /></div>}
    {needsApproval && !approver && <Alert type="warning" showIcon style={{ marginBottom: 12 }} title="Lựa chọn này cần quản lý duyệt; giao dịch giữ nguyên tới khi được duyệt." />}
    <Input.TextArea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Lý do huỷ" maxLength={500} className="txn-cancel-reason" />
  </Modal>
}

function DecideCancelModal({ t, open, onClose, onDone }: { t: Txn; open: boolean; onClose: () => void; onDone: () => void }) {
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const go = async (approve: boolean) => {
    setBusy(true)
    try { if (await call(api.post(`/re/transactions/${t.id}/cancel/decide`, { approve, note: note || null }), approve ? 'Đã duyệt huỷ' : 'Đã từ chối đề nghị')) { onClose(); onDone() } } finally { setBusy(false) }
  }
  const r = t.cancel_request
  return <Modal open={open && !!r} title="Duyệt đề nghị huỷ" onCancel={onClose} destroyOnHidden className="txn-decide-modal"
    footer={<Space><Button onClick={onClose}>Đóng</Button><Button danger loading={busy} disabled={!note.trim()} onClick={() => go(false)}>Từ chối</Button><Button type="primary" loading={busy} onClick={() => go(true)} className="txn-approve-cancel">Duyệt huỷ</Button></Space>}>
    {r && <Descriptions size="small" column={1} bordered style={{ marginBottom: 12 }} items={[
      { label: 'Đề nghị', children: `${CANCEL_LABEL[r.outcome]}${r.refundVnd ? ` ${vnd(r.refundVnd)}` : ''}` },
      { label: 'Theo chính sách', children: CANCEL_LABEL[r.policy] ?? '—' },
      { label: 'Khách đã đóng', children: vnd(t.paid_vnd) },
      { label: 'Lý do', children: r.reason },
    ]} />}
    <Input.TextArea rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Ghi chú (bắt buộc khi từ chối)" maxLength={500} />
  </Modal>
}

function ChangeUnitModal({ t, open, onClose, onDone }: { t: Txn; open: boolean; onClose: () => void; onDone: () => void }) {
  const { me } = useAuth()
  const [projectId, setProjectId] = useState(t.project_id)
  const [productId, setProductId] = useState<string>()
  const [sheetId, setSheetId] = useState<string>()
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const projects = useLoad<{ id: string; name: string }[]>(open ? '/re/projects' : null, { status: 'all' })
  const board = useLoad<any>(open ? `/re/projects/${projectId}/board` : null)
  const sheets = useLoad<Sheet[]>(open && productId ? '/re/price-sheets' : null, { productId, contactId: t.contact_id })
  const units = Object.values<any>(board.data?.units ?? {}).filter((u) => u.id !== t.product_id && ((u.phase === 'open' && u.status.sellable) || (u.phase === 'held' && u.hold?.heldBy === me?.userId)))
    .sort((a, b) => a.sku.localeCompare(b.sku, 'vi', { numeric: true }))
  const pick = units.find((u) => u.id === productId)
  const sheet = (sheets.data ?? []).find((s) => s.id === sheetId)
  const newTotal = sheet ? sheet.net_vnd : pick?.price_vnd
  const go = async () => {
    setBusy(true)
    try { if (await call(api.post(`/re/transactions/${t.id}/change-unit`, { productId, priceSheetId: sheetId ?? null, reason }), 'Đã đổi căn')) { onClose(); onDone() } } finally { setBusy(false) }
  }
  return <Modal open={open} title="Đổi căn" onCancel={onClose} onOk={go} confirmLoading={busy} okText="Đổi căn" cancelText="Huỷ" okButtonProps={{ disabled: !productId || reason.trim().length < 3 }} destroyOnHidden width={600} className="txn-change-modal">
    <Alert type="info" showIcon style={{ marginBottom: 12 }} title={`Giữ ${vnd(t.paid_vnd)} khách đã đóng; căn ${t.sku} trả về giỏ hàng.`} />
    <Space.Compact block style={{ marginBottom: 8 }}>
      <Select value={projectId} onChange={(v) => { setProjectId(v); setProductId(undefined) }} style={{ width: '40%' }} options={(projects.data ?? []).map((p) => ({ value: p.id, label: p.name }))} />
      <Select value={productId} onChange={(v) => { setProductId(v); setSheetId(undefined) }} style={{ width: '60%' }} showSearch optionFilterProp="label" placeholder="Căn mới" className="txn-change-unit"
        options={units.map((u) => ({ value: u.id, label: `${u.sku} · ${vnd(u.price_vnd)}` }))} />
    </Space.Compact>
    {productId && <Select allowClear value={sheetId} onChange={setSheetId} style={{ width: '100%', marginBottom: 8 }} placeholder="Phiếu tính giá căn mới (không chọn thì theo giá căn)"
      options={(sheets.data ?? []).filter((s) => s.status === 'ready' || s.status === 'approved').map((s) => ({ value: s.id, label: `${s.code} · ${vnd(s.net_vnd)}` }))} />}
    {newTotal !== undefined && <Alert style={{ marginBottom: 8 }} type={newTotal > t.total_vnd ? 'warning' : 'success'} showIcon className="txn-change-diff"
      title={`Giá trị mới ${vnd(newTotal)}: ${newTotal === t.total_vnd ? 'không đổi' : newTotal > t.total_vnd ? `khách đóng thêm ${vnd(newTotal - t.total_vnd)}` : `giảm ${vnd(t.total_vnd - newTotal)}`}`} />}
    <Input.TextArea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Lý do đổi căn" maxLength={500} className="txn-change-reason" />
  </Modal>
}

function TransferModal({ t, open, onClose, onDone }: { t: Txn; open: boolean; onClose: () => void; onDone: () => void }) {
  const [contactId, setContactId] = useState<string>()
  const [fee, setFee] = useState<number | null>(0)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const go = async () => {
    setBusy(true)
    try { if (await call(api.post(`/re/transactions/${t.id}/transfer`, { contactId, feeVnd: fee ?? 0, note }), 'Đã chuyển nhượng')) { onClose(); onDone() } } finally { setBusy(false) }
  }
  return <Modal open={open} title="Chuyển nhượng giao dịch" onCancel={onClose} onOk={go} confirmLoading={busy} okText="Chuyển nhượng" cancelText="Huỷ" okButtonProps={{ disabled: !contactId || note.trim().length < 3 }} destroyOnHidden className="txn-transfer-modal">
    <Alert type="info" showIcon style={{ marginBottom: 12 }} title={`Người mua hiện tại: ${t.contact_name}. Tiền đã đóng ${vnd(t.paid_vnd)}, giấy tờ và lịch sử giữ nguyên.`} />
    <ContactSelect value={contactId} onChange={(v: any) => setContactId(v ?? undefined)} placeholder="Người nhận chuyển nhượng" style={{ width: '100%', marginBottom: 8 }} />
    <div style={{ marginBottom: 8 }}>Phí chuyển nhượng (₫): <InputNumber min={0} value={fee} onChange={setFee} style={{ width: 200 }} {...numInputProps(0)} /></div>
    <Input.TextArea rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Nội dung chuyển nhượng, số văn bản" maxLength={1000} className="txn-transfer-note" />
  </Modal>
}

// ---------- Ráp căn ----------

export type QueueRow = {
  id: string; product_id: string; product_name: string; sku: string; project_id: string | null; project_name: string | null; contact_id: string | null; contact_name: string | null
  requested_by: string | null; requested_by_name: string | null; position: number; status: 'waiting' | 'offered' | 'claimed' | 'cancelled' | 'expired'; offered_at: string | null
  offer_expires_at: string | null; note: string | null; rank: number | null; created_at: string
}

/** Hàng chờ của một căn (xem nhanh ở bảng hàng): vào hàng chờ, rời, xác nhận khi tới lượt, quản lý sắp lại. */
export function UnitQueuePanel({ productId, busy, onChanged }: { productId: string; busy: boolean; onChanged: () => void }) {
  const { me } = useAuth()
  const q = useLoad<QueueRow[]>('/re/unit-queue', { productId })
  const [join, setJoin] = useState(false)
  const [contactId, setContactId] = useState<string>()
  const [note, setNote] = useState('')
  const rows = q.data ?? []
  const refresh = () => { void q.reload(); onChanged() }
  if (!busy && !rows.length) return null
  return <div className="unit-queue" style={{ marginTop: 16 }}>
    <Space style={{ marginBottom: 6 }}><Typography.Text strong>Hàng chờ ráp căn</Typography.Text>{rows.length > 0 && <Tag>{rows.length} người</Tag>}
      {busy && can(me, 'unit:hold') && <Button size="small" onClick={() => setJoin(true)} className="queue-join">Vào hàng chờ</Button>}</Space>
    <QueueList rows={rows} onChanged={refresh} />
    <Modal open={join} title="Vào hàng chờ ráp căn" onCancel={() => setJoin(false)} okText="Vào hàng chờ" cancelText="Huỷ" destroyOnHidden okButtonProps={{ disabled: !contactId }}
      onOk={async () => { if (await call(api.post('/re/unit-queue', { productId, contactId, note: note || undefined }), 'Đã vào hàng chờ')) { setJoin(false); setContactId(undefined); setNote(''); refresh() } }}>
      <Alert type="info" showIcon style={{ marginBottom: 12 }} title="Khi căn được trả, người đầu hàng được báo và có thời gian giới hạn (mặc định 2 giờ) để xác nhận giữ chỗ; quá hạn chuyển người kế tiếp." />
      <ContactSelect value={contactId} onChange={(v: any) => setContactId(v ?? undefined)} placeholder="Khách muốn căn này" style={{ width: '100%', marginBottom: 8 }} />
      <Input.TextArea rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Ghi chú (không bắt buộc)" maxLength={500} />
    </Modal>
  </div>
}

export function QueueList({ rows, onChanged, showUnit }: { rows: QueueRow[]; onChanged: () => void; showUnit?: boolean }) {
  const { me } = useAuth()
  const approver = can(me, 'unit:approve')
  const [creating, setCreating] = useState<QueueRow | null>(null)
  const [openTxn, setOpenTxn] = useState<string | null>(null)
  const move = async (r: QueueRow, dir: -1 | 1) => {
    const same = rows.filter((x) => x.product_id === r.product_id && x.status === 'waiting').sort((a, b) => a.position - b.position)
    const i = same.findIndex((x) => x.id === r.id)
    const j = i + dir
    if (j < 0 || j >= same.length) return
    const ids = same.map((x) => x.id);
    [ids[i], ids[j]] = [ids[j]!, ids[i]!]
    if (await call(api.put(`/re/products/${r.product_id}/queue-order`, { ids }), 'Đã sắp lại hàng chờ')) onChanged()
  }
  const leave = async (r: QueueRow) => { if (await call(api.post(`/re/unit-queue/${r.id}/cancel`, {}), r.requested_by === me?.userId ? 'Đã rời hàng chờ' : 'Đã bỏ khỏi hàng chờ')) onChanged() }
  return <>
    <Table<QueueRow> size="small" rowKey="id" dataSource={rows} pagination={false} className="queue-table"
      locale={{ emptyText: 'Không có ai đang chờ' }}
      columns={[
        ...(showUnit ? [{ title: 'Căn', dataIndex: 'sku', width: 140, render: (v: string, r: QueueRow) => <>{v}<div style={{ fontSize: 12, color: 'var(--muted)' }}>{r.project_name}</div></> }] : []),
        { title: 'Thứ tự', dataIndex: 'rank', width: 70, render: (v) => v ?? '—' },
        { title: 'Khách', dataIndex: 'contact_name', render: (v) => v ?? <Typography.Text type="secondary">(khách của sale khác)</Typography.Text> },
        { title: 'Sale', dataIndex: 'requested_by_name', width: 140 },
        { title: 'Trạng thái', width: 190, render: (_, r) => (r.status === 'offered' ? <Tag color="green" className="queue-offered">Tới lượt, xác nhận trước {dt(r.offer_expires_at)}</Tag> : <Tag>Đang chờ</Tag>) },
        { title: '', width: 220, render: (_, r) => <Space size={4}>
          {r.status === 'offered' && r.requested_by === me?.userId && <Button size="small" type="primary" onClick={() => setCreating(r)} className="queue-claim">Xác nhận</Button>}
          {approver && r.status === 'waiting' && <><Button size="small" icon={<ArrowUpOutlined />} onClick={() => move(r, -1)} aria-label="Lên" className="queue-up" />
            <Button size="small" icon={<ArrowDownOutlined />} onClick={() => move(r, 1)} aria-label="Xuống" /></>}
          {(approver || r.requested_by === me?.userId) && <Popconfirm title={r.requested_by === me?.userId ? 'Rời hàng chờ?' : 'Bỏ người này khỏi hàng chờ?'} okText="Đồng ý" cancelText="Không" onConfirm={() => leave(r)}>
            <Button size="small" danger className="queue-leave">{r.requested_by === me?.userId ? 'Rời' : 'Bỏ'}</Button></Popconfirm>}
        </Space> },
      ]} />
    {creating && <CreateTxnModal open unit={{ id: creating.product_id, sku: creating.sku, projectId: creating.project_id! }} contactId={creating.contact_id}
      onClose={() => setCreating(null)} onCreated={(id) => { setCreating(null); setOpenTxn(id); onChanged() }} />}
    <TxnDrawer id={openTxn} onClose={() => setOpenTxn(null)} onChanged={onChanged} />
  </>
}

/** Ở xem nhanh căn: giao dịch đang chạy của căn (nếu trong phạm vi thấy) hoặc nút tạo giao dịch. */
export function UnitTxnPanel({ unit, projectId, onChanged }: { unit: { id: string; sku: string; phase: string; status: { sellable: boolean }; hold: { heldBy: string | null } | null }; projectId: string; onChanged: () => void }) {
  const { me } = useAuth()
  const list = useLoad<TxnRow[]>('/re/transactions', { productId: unit.id, status: 'active' })
  const [create, setCreate] = useState(false)
  const [open, setOpen] = useState<string | null>(null)
  const cur = list.data?.[0]
  const canCreate = can(me, 'unit:hold') && !cur && ((unit.phase === 'open' && unit.status.sellable) || (unit.phase === 'held' && (unit.hold?.heldBy === me?.userId || me?.role === 'owner' || me?.role === 'manager')))
  const busy = !!cur || unit.phase === 'held' || unit.phase === 'deposited'
  return <div className="unit-txn" style={{ marginTop: 16 }}>
    <Space style={{ marginBottom: 6 }}><Typography.Text strong>Giao dịch</Typography.Text>
      {canCreate && <Button size="small" type="primary" onClick={() => setCreate(true)} className="unit-create-txn">Tạo giao dịch</Button>}</Space>
    {cur ? <div className="unit-txn-current"><a onClick={() => setOpen(cur.id)}>{cur.code}</a> · {cur.contact_name} · <Tag color={PHASE_COLOR[cur.phase]}>{cur.milestone_label}</Tag> · {cur.owner_name ?? ''}</div>
      : <Typography.Text type="secondary">{unit.phase === 'deposited' || unit.phase === 'sold' ? 'Căn đã có giao dịch (ngoài phạm vi bạn thấy) hoặc đơn hàng cũ' : 'Chưa có giao dịch'}</Typography.Text>}
    {(unit.phase !== 'open' || !!cur) && <UnitQueuePanel productId={unit.id} busy={busy && unit.phase !== 'sold'} onChanged={() => { void list.reload(); onChanged() }} />}
    {create && <CreateTxnModal open unit={{ id: unit.id, sku: unit.sku, projectId }} onClose={() => setCreate(false)} onCreated={(id) => { setOpen(id); void list.reload(); onChanged() }} />}
    <TxnDrawer id={open} onClose={() => setOpen(null)} onChanged={() => { void list.reload(); onChanged() }} />
  </div>
}
