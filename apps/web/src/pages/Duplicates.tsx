import { useState } from 'react'
import { Alert, Button, Modal, Radio, Segmented, Space, Table, Tag } from 'antd'
import { MergeCellsOutlined, ScanOutlined } from '@ant-design/icons'
import { Link } from 'react-router-dom'
import { api, call } from '../api'
import { DUP_REASON, GENDER_LABEL, SOURCE_LABEL } from '../data/contacts'
import { d, dt, num } from '../format'
import { ListPage, useServerList, type ListColumn } from '../templates'

type Side = {
  id: string; full_name: string; phone: string | null; email: string | null; address: string | null; birthday: string | null; gender: string | null
  source: string | null; company_id: string | null; company_name: string | null; owner_id: string | null; owner_name: string | null; branch_id: string | null
  tags: string[]; created_at: string; order_count: number; conversation_count: number
}
type Pair = { id: string; reason: string; score: string; status: string; created_at: string; resolved_at: string | null; a: Side; b: Side }

/** Trường chọn được khi gộp, và cách hiện giá trị. */
const FIELDS: { key: keyof Side; label: string; show?: (s: Side) => string }[] = [
  { key: 'full_name', label: 'Họ tên' },
  { key: 'phone', label: 'Số điện thoại' },
  { key: 'email', label: 'Email' },
  { key: 'address', label: 'Địa chỉ' },
  { key: 'birthday', label: 'Ngày sinh', show: (s) => (s.birthday ? d(s.birthday) : '') },
  { key: 'gender', label: 'Giới tính', show: (s) => (s.gender ? GENDER_LABEL[s.gender] ?? s.gender : '') },
  { key: 'source', label: 'Nguồn', show: (s) => (s.source ? SOURCE_LABEL[s.source] ?? s.source : '') },
  { key: 'company_id', label: 'Công ty', show: (s) => s.company_name ?? '' },
  { key: 'owner_id', label: 'Phụ trách', show: (s) => s.owner_name ?? '' },
]
const val = (f: (typeof FIELDS)[number], s: Side) => (f.show ? f.show(s) : (s[f.key] as string | null) ?? '')

/** Gộp hồ sơ trùng (M2-05): danh sách cặp nghi trùng, so sánh hai cột, chọn giá trị từng trường. */
export default function Duplicates() {
  const list = useServerList<Pair>('/duplicates', { filters: ['status'] })
  const status = list.params.status ?? 'pending'
  const [pair, setPair] = useState<Pair | null>(null)
  const [scanning, setScanning] = useState(false)
  const scan = async () => {
    setScanning(true)
    const r = await call(api.post('/duplicates/scan'))
    setScanning(false)
    if (r) { Modal.info({ title: 'Đã quét xong', content: `Tìm thấy ${num(r.found)} cặp mới${r.merged ? `, tự gộp ${num(r.merged)} cặp trùng chắc chắn` : ''}.` }); void list.reload() }
  }
  const dismiss = (p: Pair) => call(api.post(`/duplicates/${p.id}/dismiss`), 'Đã đánh dấu không trùng').then(() => list.reload())
  const person = (s: Side) => <div><Link to={`/contacts/${s.id}`}>{s.full_name}</Link><div style={{ color: 'var(--muted)', fontSize: 12 }}>{[s.phone, s.email].filter(Boolean).join(' · ') || '—'}</div></div>
  const columns: ListColumn<Pair>[] = [
    { key: 'a', title: 'Hồ sơ 1', render: (_, p) => person(p.a) },
    { key: 'b', title: 'Hồ sơ 2', render: (_, p) => person(p.b) },
    { key: 'reason', title: 'Lý do', dataIndex: 'reason', width: 220, render: (v, p) => <Tag color={v === 'name' ? 'warning' : 'processing'}>{DUP_REASON[v] ?? v}{v === 'name' ? ` (${Math.round(Number(p.score) * 100)}%)` : ''}</Tag> },
    { key: 'created_at', title: 'Phát hiện', dataIndex: 'created_at', width: 150, sortable: true, render: dt },
    ...(status === 'pending' ? [{ key: 'act', title: '', width: 230, render: (_: unknown, p: Pair) => <Space>
      <Button size="small" type="primary" icon={<MergeCellsOutlined />} onClick={() => setPair(p)}>So sánh và gộp</Button>
      <Button size="small" onClick={() => dismiss(p)}>Không trùng</Button>
    </Space> }] : [{ key: 'resolved_at', title: 'Xử lý lúc', dataIndex: 'resolved_at', width: 150, render: dt }]),
  ]
  return (
    <>
      <ListPage title="Gộp hồ sơ trùng" sub="Hệ thống quét lúc 2 giờ sáng mỗi ngày: cùng SĐT hoặc email là trùng chắc chắn, tên gần giống trong cùng công ty là nghi trùng"
        gridKey="duplicates" list={list} columns={columns} searchPlaceholder="Tìm tên, SĐT, email"
        filters={<Segmented value={status} onChange={(v) => list.set({ status: v === 'pending' ? undefined : String(v) })}
          options={[{ value: 'pending', label: 'Chờ xử lý' }, { value: 'merged', label: 'Đã gộp' }, { value: 'dismissed', label: 'Không trùng' }]} />}
        actions={<Button icon={<ScanOutlined />} loading={scanning} onClick={scan}>Quét ngay</Button>} />
      {pair && <MergeModal pair={pair} onClose={(done) => { setPair(null); if (done) void list.reload() }} />}
    </>
  )
}

/** So sánh hai hồ sơ, chọn hồ sơ giữ lại và giá trị từng trường bị khác nhau. */
function MergeModal({ pair, onClose }: { pair: Pair; onClose: (done: boolean) => void }) {
  // Mặc định giữ hồ sơ có nhiều đơn hơn, bằng nhau thì hồ sơ tạo trước
  const older = new Date(pair.a.created_at) <= new Date(pair.b.created_at) ? 'a' : 'b'
  const [keep, setKeep] = useState<'a' | 'b'>(pair.a.order_count !== pair.b.order_count ? (pair.a.order_count > pair.b.order_count ? 'a' : 'b') : older)
  // Trường nào lấy theo hồ sơ nào; trống thì luôn lấy bên có giá trị
  const [pick, setPick] = useState<Record<string, 'a' | 'b'>>({})
  const [busy, setBusy] = useState(false)
  const other = keep === 'a' ? 'b' : 'a'
  const chosen = (k: string) => pick[k] ?? keep
  const submit = async () => {
    setBusy(true)
    const takeFromMerged = FIELDS.filter((f) => chosen(f.key) === other && val(f, pair[other]) !== '' && val(f, pair[other]) !== val(f, pair[keep])).map((f) => f.key)
    const r = await call(api.post('/merges', { keepId: pair[keep].id, mergeId: pair[other].id, takeFromMerged }), 'Đã gộp hồ sơ, hoàn tác được trong 7 ngày')
    setBusy(false)
    if (r) onClose(true)
  }
  const rows = [
    ...FIELDS.map((f) => ({ key: f.key, label: f.label, a: val(f, pair.a), b: val(f, pair.b), pickable: true })),
    { key: 'tags', label: 'Nhãn', a: pair.a.tags.join(', '), b: pair.b.tags.join(', '), pickable: false },
    { key: 'orders', label: 'Số đơn', a: num(pair.a.order_count), b: num(pair.b.order_count), pickable: false },
    { key: 'conv', label: 'Hội thoại', a: num(pair.a.conversation_count), b: num(pair.b.conversation_count), pickable: false },
    { key: 'created', label: 'Ngày tạo', a: dt(pair.a.created_at), b: dt(pair.b.created_at), pickable: false },
  ]
  const cell = (side: 'a' | 'b') => (v: string, r: any) => {
    if (!r.pickable || r.a === r.b || !r.a || !r.b) return <span style={{ opacity: v ? 1 : 0.5 }}>{v || '—'}</span>
    return <Radio checked={chosen(r.key) === side} onChange={() => setPick({ ...pick, [r.key]: side })}>{v}</Radio>
  }
  return (
    <Modal open width={820} title="So sánh và gộp hồ sơ" okText="Gộp hồ sơ" cancelText="Hủy" onOk={submit} okButtonProps={{ loading: busy }} onCancel={() => onClose(false)}>
      <Alert type="info" showIcon style={{ marginBottom: 12 }}
        title="Đơn, hội thoại, lead, cơ hội, việc, tệp và đồng ý của hồ sơ kia chuyển hết sang hồ sơ giữ lại. Nếu một trong hai đã từ chối nhận tin ở kênh nào thì hồ sơ sau gộp cũng từ chối." />
      <Table size="small" rowKey="key" pagination={false} dataSource={rows}
        columns={[
          { title: 'Trường', dataIndex: 'label', width: 130 },
          { title: <Radio checked={keep === 'a'} onChange={() => { setKeep('a'); setPick({}) }}>Giữ hồ sơ 1</Radio>, dataIndex: 'a', render: cell('a') },
          { title: <Radio checked={keep === 'b'} onChange={() => { setKeep('b'); setPick({}) }}>Giữ hồ sơ 2</Radio>, dataIndex: 'b', render: cell('b') },
        ]} />
    </Modal>
  )
}
