import { useEffect, useState } from 'react'
import { Alert, Button, ColorPicker, Input, Modal, Select, Switch, Table, Tooltip } from 'antd'
import { ArrowDownOutlined, ArrowUpOutlined, DeleteOutlined, PlusOutlined } from '@ant-design/icons'
import { api, call } from '../../api'
import { PHASE_LABEL, StatusTag, useUnitStatuses, type UnitPhase, type UnitStatus } from './shared'

const SYSTEM_PHASE: Record<string, UnitPhase> = { available: 'open', held: 'held', deposited: 'deposited', contract: 'sold' }

/** Bỏ dấu, viết thường, gạch dưới: mã trạng thái từ tên */
const slug = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/gi, 'd').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').replace(/^(\d)/, 's_$1').slice(0, 30) || 'trang_thai'

/** Cấu hình trạng thái căn: tên, màu, pha dùng được, bán được hay không. Trạng thái mặc định của từng pha không xoá được. */
export function UnitStatusesModal({ open, onClose, onSaved }: { open: boolean; onClose: () => void; onSaved?: () => void }) {
  const st = useUnitStatuses()
  const [rows, setRows] = useState<(UnitStatus & { _uid: number })[]>([])
  const [busy, setBusy] = useState(false)
  useEffect(() => { if (open && st.data) setRows(st.data.map((s, i) => ({ ...s, _uid: i }))) }, [open, st.data])
  const set = (i: number, patch: Partial<UnitStatus>) => setRows((r) => r.map((x, j) => (j === i ? { ...x, ...patch } : x)))
  const move = (i: number, d: number) => setRows((r) => { const n = [...r]; const [x] = n.splice(i, 1); n.splice(i + d, 0, x!); return n })
  const save = async () => {
    setBusy(true)
    try {
      const body = rows.map(({ system: _s, _uid: _u, ...x }) => x)
      if (await call(api.put('/re/unit-statuses', body), 'Đã lưu trạng thái căn')) { void st.reload(); onSaved?.(); onClose() }
    } finally { setBusy(false) }
  }
  const add = () => {
    let key = 'trang_thai_moi'; let i = 2
    while (rows.some((r) => r.key === key)) key = `trang_thai_moi_${i++}`
    setRows((r) => [...r, { key, label: 'Trạng thái mới', color: '#2f54eb', phases: ['open'], sellable: false, _uid: Date.now() }])
  }
  return (
    <Modal open={open} onCancel={onClose} onOk={save} okText="Lưu" cancelText="Hủy" confirmLoading={busy} width={920} title="Trạng thái căn" destroyOnHidden className="unit-statuses-modal">
      <Alert type="info" showIcon style={{ marginBottom: 12 }} title="Mỗi căn có pha tự động theo giữ chỗ và đơn: còn trong giỏ, đang giữ chỗ, đã cọc, đã bán. Trạng thái đặt tay chỉ hiện khi căn đúng pha đó, ví dụ Booking chỉ dùng khi căn đang giữ chỗ. Trạng thái không bán được (Chưa mở bán, Chủ đầu tư khoá) chặn giữ chỗ và lên đơn." />
      <Table<UnitStatus & { _uid: number }> size="small" rowKey="_uid" pagination={false} dataSource={rows}
        columns={[
          { title: 'Xem trước', width: 140, render: (_, r) => <StatusTag s={r} /> },
          { title: 'Tên', render: (_, r, i) => <Input value={r.label} maxLength={40} onChange={(e) => set(i, { label: e.target.value, ...(!r.system && !st.data?.some((s) => s.key === r.key) ? { key: slug(e.target.value) } : {}) })} /> },
          { title: 'Màu', width: 70, render: (_, r, i) => <ColorPicker value={r.color} disabledAlpha onChangeComplete={(c) => set(i, { color: c.toHexString() })} /> },
          { title: 'Dùng ở pha', width: 290, render: (_, r, i) => <Select mode="multiple" style={{ width: '100%' }} value={r.phases}
            options={(Object.keys(PHASE_LABEL) as UnitPhase[]).map((p) => ({ value: p, label: PHASE_LABEL[p], disabled: SYSTEM_PHASE[r.key] === p }))}
            onChange={(phases) => set(i, { phases })} /> },
          { title: <Tooltip title="Chỉ áp dụng khi căn còn trong giỏ: tắt thì không giữ chỗ, không lên đơn được">Bán được</Tooltip>, width: 90, align: 'center',
            render: (_, r, i) => r.phases.includes('open') ? <Switch size="small" checked={r.sellable} disabled={r.key === 'available'} onChange={(sellable) => set(i, { sellable })} /> : '—' },
          { width: 110, render: (_, r, i) => <>
            <Button size="small" type="text" icon={<ArrowUpOutlined />} disabled={i === 0} onClick={() => move(i, -1)} />
            <Button size="small" type="text" icon={<ArrowDownOutlined />} disabled={i === rows.length - 1} onClick={() => move(i, 1)} />
            {!r.system && <Button size="small" type="text" danger icon={<DeleteOutlined />} onClick={() => setRows((x) => x.filter((_, j) => j !== i))} />}
          </> },
        ]} />
      <Button icon={<PlusOutlined />} style={{ marginTop: 12 }} onClick={add}>Thêm trạng thái</Button>
    </Modal>
  )
}
