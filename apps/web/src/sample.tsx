import { useEffect, useState } from 'react'
import { Alert, Button, Card, Descriptions, Modal, Popconfirm, Space, Typography } from 'antd'
import { api, call } from './api'
import { useAuth } from './auth'
import { d } from './format'

export type SampleStatus = {
  active: { id: string; industry: string; createdAt: string; counts: Record<string, number> } | null
  realContacts: number; maxRealContacts: number; canLoad: boolean; reason: string | null
}
type Preview = { batchId: string; total: number; items: { table: string; label: string; count: number }[] }

const COUNT_LABEL: Record<string, string> = {
  contacts: 'Khách hàng', leads: 'Lead', deals: 'Cơ hội', orders: 'Đơn hàng', quotes: 'Báo giá', conversations: 'Hội thoại', products: 'Sản phẩm',
  tasks: 'Công việc', appointments: 'Lịch hẹn', users: 'Nhân viên mẫu', branches: 'Chi nhánh mẫu',
}

/** Trạng thái dữ liệu mẫu, tải lại khi có sự kiện "sample-changed" (nạp hoặc xóa ở trang khác). */
export function useSampleStatus() {
  const [s, setS] = useState<SampleStatus | null>(null)
  useEffect(() => {
    const load = () => { api.get('/settings/sample').then((r) => setS(r.data)).catch(() => {}) }
    load()
    window.addEventListener('sample-changed', load)
    return () => window.removeEventListener('sample-changed', load)
  }, [])
  return s
}

/** Nút xóa dữ liệu mẫu: đếm trước số bản ghi mỗi loại sẽ xóa, xác nhận rồi xóa (S03). */
export function ClearSampleButton({ label = 'Xóa dữ liệu mẫu', type = 'default' as 'default' | 'primary' }) {
  const [preview, setPreview] = useState<Preview | null>(null)
  const [busy, setBusy] = useState(false)
  const open = async () => { const p = await call(api.get('/settings/sample/clear-preview')); if (p) setPreview(p) }
  const clear = async () => {
    if (!preview) return
    setBusy(true)
    const r = await call(api.post('/settings/sample/clear', { total: preview.total }), 'Đã xóa dữ liệu mẫu, cửa hàng sẵn sàng dùng thật')
    setBusy(false)
    if (r) { setPreview(null); window.dispatchEvent(new Event('sample-changed')); window.location.reload() }
  }
  return <>
    <Button type={type} danger={type === 'default'} onClick={open} className="clear-sample">{label}</Button>
    <Modal open={!!preview} title="Xóa dữ liệu mẫu?" okText={`Xóa ${preview?.total ?? 0} bản ghi`} okButtonProps={{ danger: true, loading: busy }} cancelText="Hủy"
      onOk={clear} onCancel={() => setPreview(null)} destroyOnHidden>
      <Typography.Paragraph>Xóa toàn bộ dữ liệu mẫu và mọi thứ gắn với nó, kể cả đơn, ghi chú anh/chị đã tạo trên khách mẫu. Không hoàn tác được.
        Cấu hình (pipeline, trường thông tin, mẫu trả lời...) giữ nguyên.</Typography.Paragraph>
      <div className="clear-preview">
        {preview?.items.map((i) => <div key={i.table} style={{ display: 'flex', justifyContent: 'space-between', padding: '3px 0', borderBottom: '1px solid var(--line2)' }}><span>{i.label}</span><b>{i.count}</b></div>)}
      </div>
    </Modal>
  </>
}

/** Dải báo trên đầu mọi trang khi cửa hàng còn dữ liệu mẫu (S01). */
export function SampleBanner() {
  const { me } = useAuth()
  const s = useSampleStatus()
  if (!s?.active) return null
  return <Alert type="warning" showIcon className="sample-banner" style={{ marginBottom: 12 }}
    title="Cửa hàng đang có dữ liệu mẫu để dùng thử. Tin nhắn và thanh toán của khách mẫu không gửi ra ngoài."
    action={me?.role === 'owner' ? <ClearSampleButton label="Xóa và bắt đầu dùng thật" type="primary" /> : undefined} />
}

/** Cài đặt › Dữ liệu mẫu: số bản ghi theo loại, nạp hoặc xóa (chỉ chủ cửa hàng, S04, S06). */
export function SampleCard() {
  const { me } = useAuth()
  const s = useSampleStatus()
  const [busy, setBusy] = useState(false)
  if (!s) return null
  const owner = me?.role === 'owner'
  const load = async () => {
    setBusy(true)
    const r = await call(api.post('/settings/sample/load'), 'Đã nạp dữ liệu mẫu')
    setBusy(false)
    if (r) { window.dispatchEvent(new Event('sample-changed')); window.location.reload() }
  }
  return (
    <Card size="small" title="Dữ liệu mẫu" style={{ marginBottom: 16 }} className="sample-card">
      {s.active ? <>
        <Descriptions size="small" column={{ xs: 2, md: 4 }} style={{ marginBottom: 8 }} items={[
          { key: 'at', label: 'Nạp ngày', children: d(s.active.createdAt) },
          ...Object.entries(s.active.counts).filter(([k]) => COUNT_LABEL[k]).map(([k, n]) => ({ key: k, label: COUNT_LABEL[k], children: n })),
        ]} />
        {owner && <ClearSampleButton />}
      </> : <Space orientation="vertical">
        <Typography.Text type="secondary">Nạp một bộ khách, đơn, hội thoại, lịch hẹn giả theo ngành để dùng thử. Mọi bản ghi mang nhãn "Mẫu" và xóa sạch được bằng một nút.</Typography.Text>
        {s.canLoad
          ? owner && <Popconfirm title="Nạp dữ liệu mẫu theo ngành?" okText="Nạp" cancelText="Hủy" onConfirm={load}><Button loading={busy} className="load-sample">Nạp dữ liệu mẫu</Button></Popconfirm>
          : <Typography.Text type="secondary">{s.reason}</Typography.Text>}
      </Space>}
    </Card>
  )
}
