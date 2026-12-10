import { useState } from 'react'
import { Alert, Button, Descriptions, Drawer, Input, Modal, Segmented, Space, Table, Tag } from 'antd'
import { CheckOutlined, CloseOutlined, FilePdfOutlined, SendOutlined, SettingOutlined } from '@ant-design/icons'
import { Link, useSearchParams } from 'react-router-dom'
import { api, call } from '../../api'
import { can, useAuth } from '../../auth'
import { PageTitle } from '../../components/common'
import { d, dt, num, vnd } from '../../format'
import { ContactSelect } from '../../templates'
import { useLoad } from '../../useLoad'
import { CalcView, openSheetPdf, PricingSettingsModal, SHEET_STATUS, type Sheet, type SheetStatus } from './pricing'

/** BĐS 3: phiếu tính giá: hàng chờ duyệt chiết khấu (quản lý, chủ), in PDF, gửi khách. */
export default function PriceSheets() {
  const { me } = useAuth()
  const [params, setParams] = useSearchParams()
  const status = (params.get('status') ?? 'all') as SheetStatus | 'all'
  const list = useLoad<Sheet[]>('/re/price-sheets', { status })
  const pending = useLoad<Sheet[]>('/re/price-sheets', { status: 'pending' })
  const [open, setOpen] = useState<string | null>(null)
  const [settings, setSettings] = useState(false)
  const reload = () => { void list.reload(); void pending.reload() }
  return <>
    <PageTitle title="Phiếu tính giá" sub="Giá sau chiết khấu, lịch đợt và khoản vay theo chính sách dự án. Chiết khấu thêm vượt ngưỡng chờ quản lý hoặc chủ duyệt."
      extra={<>
        <Link to="/projects"><Button>Dự án</Button></Link>
        {can(me, 'settings:manage') && <Button icon={<SettingOutlined />} onClick={() => setSettings(true)} className="open-pricing-settings">Ngưỡng duyệt</Button>}
      </>} />
    <Segmented style={{ marginBottom: 12 }} value={status} onChange={(v) => setParams(v === 'all' ? {} : { status: String(v) })} className="sheet-status-filter"
      options={[{ value: 'all', label: 'Tất cả' }, { value: 'pending', label: `Chờ duyệt${pending.data?.length ? ` (${pending.data.length})` : ''}` }, { value: 'ready', label: 'Dùng được' },
        { value: 'approved', label: 'Đã duyệt' }, { value: 'rejected', label: 'Bị từ chối' }, { value: 'expired', label: 'Hết hạn' }, { value: 'cancelled', label: 'Đã huỷ' }]} />
    <Table<Sheet> rowKey="id" loading={list.loading} dataSource={list.data ?? []} className="price-sheets-table" scroll={{ x: 1100 }}
      onRow={(r) => ({ onClick: () => setOpen(r.id), style: { cursor: 'pointer' } })}
      locale={{ emptyText: 'Chưa có phiếu. Mở bảng hàng của dự án, bấm một căn rồi "Tính giá".' }}
      columns={[
        { title: 'Số phiếu', dataIndex: 'code', width: 150 },
        { title: 'Căn', dataIndex: 'sku', width: 120, render: (v, r) => <>{v}<div style={{ fontSize: 12, color: 'var(--muted)' }}>{r.project_name}</div></> },
        { title: 'Khách', dataIndex: 'contact_name', render: (v) => v ?? '—' },
        { title: 'Giá sau CK', dataIndex: 'net_vnd', width: 160, align: 'right', render: vnd },
        { title: 'Chiết khấu', dataIndex: 'discount_pct', width: 100, align: 'right', render: (v) => `${num(v, 2)}%` },
        { title: 'Trạng thái', dataIndex: 'status', width: 150, render: (v: SheetStatus, r) => <><Tag color={SHEET_STATUS[v][1]}>{SHEET_STATUS[v][0]}</Tag>{r.status === 'pending' && r.approval_level === 'owner' && <Tag>Chủ duyệt</Tag>}</> },
        { title: 'Người lập', dataIndex: 'created_by_name', width: 150 },
        { title: 'Lập lúc', dataIndex: 'created_at', width: 140, render: dt },
        { title: 'Hiệu lực', dataIndex: 'valid_until', width: 110, render: d },
      ]} />
    <SheetDrawer id={open} onClose={() => setOpen(null)} onChanged={reload} />
    <PricingSettingsModal open={settings} onClose={() => setSettings(false)} />
  </>
}

function SheetDrawer({ id, onClose, onChanged }: { id: string | null; onClose: () => void; onChanged: () => void }) {
  const { me } = useAuth()
  const s = useLoad<Sheet>(id ? `/re/price-sheets/${id}` : null)
  const [reject, setReject] = useState(false)
  const [note, setNote] = useState('')
  const [sendOpen, setSendOpen] = useState(false)
  const [contactId, setContactId] = useState<string | null>(null)
  const [text, setText] = useState<string | null>(null)
  if (!id) return null
  const x = s.data
  const canDecide = !!x && x.status === 'pending' && (me?.role === 'owner' || (me?.role === 'manager' && x.approval_level === 'manager' && x.created_by !== me?.userId))
  const usable = !!x && (x.status === 'ready' || x.status === 'approved')
  const decide = async (approve: boolean) => {
    if (await call(api.post(`/re/price-sheets/${id}/decide`, { approve, note: note || null }), approve ? 'Đã duyệt' : 'Đã từ chối')) { setReject(false); setNote(''); void s.reload(); onChanged() }
  }
  const send = async () => {
    const r = await call<{ text: string }>(api.post(`/re/price-sheets/${id}/send`, { contactId: contactId ?? x?.contact_id ?? null }), (contactId ?? x?.contact_id) ? 'Đã lưu PDF vào hồ sơ khách' : undefined)
    if (r) { setText(r.text); try { await navigator.clipboard.writeText(r.text) } catch { /* tự chép */ } void s.reload(); onChanged() }
  }
  return <Drawer open onClose={() => { setText(null); onClose() }} size={760} destroyOnHidden className="sheet-drawer" loading={s.loading}
    title={x ? <Space>Phiếu {x.code}<Tag color={SHEET_STATUS[x.status][1]}>{SHEET_STATUS[x.status][0]}</Tag></Space> : 'Phiếu tính giá'}
    extra={x && <Space>
      {usable && <Button icon={<FilePdfOutlined />} onClick={() => void openSheetPdf(x.id)}>PDF</Button>}
      {usable && <Button icon={<SendOutlined />} onClick={() => { setContactId(x.contact_id); setSendOpen(true) }} className="sheet-send">Gửi khách</Button>}
      {x.status !== 'cancelled' && <Button danger onClick={async () => { if (await call(api.post(`/re/price-sheets/${x.id}/cancel`), 'Đã huỷ phiếu')) { void s.reload(); onChanged() } }}>Huỷ phiếu</Button>}
    </Space>}>
    {x && <>
      {x.status === 'pending' && <Alert type="warning" showIcon style={{ marginBottom: 12 }} title={`Chờ ${x.approval_level === 'owner' ? 'chủ' : 'quản lý'} duyệt`}
        description={<>{x.approval_reason}{x.extra_reason && <div>Lý do của sale: {x.extra_reason}</div>}</>}
        action={canDecide && <Space orientation="vertical">
          <Button type="primary" icon={<CheckOutlined />} onClick={() => decide(true)} className="sheet-approve">Duyệt</Button>
          <Button danger icon={<CloseOutlined />} onClick={() => setReject(true)} className="sheet-reject">Từ chối</Button>
        </Space>} />}
      {(x.status === 'approved' || x.status === 'rejected') && <Alert type={x.status === 'approved' ? 'success' : 'error'} showIcon style={{ marginBottom: 12 }}
        title={`${x.status === 'approved' ? 'Đã duyệt' : 'Bị từ chối'} bởi ${x.decided_by_name ?? '—'} lúc ${dt(x.decided_at)}`} description={x.decision_note ?? undefined} />}
      {text && <pre className="sheet-text" style={{ whiteSpace: 'pre-wrap', background: 'var(--ant-color-fill-tertiary)', padding: 12, borderRadius: 8, fontFamily: 'inherit' }}>{text}</pre>}
      <Descriptions column={2} size="small" bordered style={{ marginBottom: 12 }} items={[
        { label: 'Căn', children: `${x.snapshot.unit.sku}${x.snapshot.unit.block ? ` · Block ${x.snapshot.unit.block}` : ''}${x.snapshot.unit.floor ? ` · Tầng ${x.snapshot.unit.floor}` : ''}` },
        { label: 'Dự án', children: x.project_name },
        { label: 'Khách', children: x.contact_name ?? '—' },
        { label: 'Người lập', children: x.created_by_name ?? '—' },
        { label: 'Phương án', children: x.snapshot.plan?.name ?? '—' },
        { label: 'Ngày cọc dự kiến', children: d(x.snapshot.depositDate) },
        { label: 'Hiệu lực đến', children: d(x.valid_until) },
        { label: 'Đã gửi khách', children: x.sent_at ? dt(x.sent_at) : 'Chưa' },
      ]} />
      <CalcView calc={x.snapshot.calc} areaNet={x.snapshot.unit.areaNet} />
    </>}
    <Modal open={reject} title="Từ chối chiết khấu" onCancel={() => setReject(false)} onOk={() => decide(false)} okText="Từ chối" okButtonProps={{ danger: true, disabled: !note.trim() }} cancelText="Hủy">
      <Input.TextArea value={note} onChange={(e) => setNote(e.target.value)} rows={3} maxLength={500} placeholder="Lý do cho sale (bắt buộc)" className="sheet-reject-note" />
    </Modal>
    <Modal open={sendOpen} title="Gửi phiếu cho khách" onCancel={() => setSendOpen(false)} onOk={async () => { await send(); setSendOpen(false) }} okText="Soạn tin và chép" cancelText="Hủy">
      <ContactSelect value={contactId ?? undefined} onChange={(v: any) => setContactId(v ?? null)} allowClear placeholder="Khách nhận: lưu PDF vào hồ sơ và ghi lịch sử" style={{ width: '100%' }} />
    </Modal>
  </Drawer>
}
