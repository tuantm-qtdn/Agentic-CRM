import { useEffect, useState } from 'react'
import { Alert, Button, Drawer, Form, Input, InputNumber, Modal, Popconfirm, Segmented, Space, Table, Tag, Typography } from 'antd'
import { api, call } from '../../api'
import { useAuth } from '../../auth'
import { dt, numInputProps } from '../../format'
import { useCommerceFlags } from '../../quantity'
import { ContactSelect } from '../../templates/ContactSelect'
import { useLoad } from '../../useLoad'
import { textOn } from '../projects/shared'

/** Gói bất động sản (Q2): trạng thái căn và giữ chỗ có hạn. */
export type UnitState = { state: 'available' | 'held' | 'deposited' | 'sold'; label: string; phase?: string; status?: { key: string; label: string; color: string; sellable: boolean; manual: boolean }; hold?: { id: string; contactName: string | null; heldBy: string | null; heldByName: string | null; expiresAt: string } }

const COLOR: Record<UnitState['state'], string> = { available: 'green', held: 'orange', deposited: 'blue', sold: 'default' }

export function UnitStateTag({ s }: { s?: UnitState }) {
  if (!s) return null
  // K2: không thấy khách thì hiện ai đang giữ ("Trần Bảo Châu đang giữ đến ..."), không lộ khách của sale khác
  const text = s.hold && !s.hold.contactName && s.hold.heldByName ? `${s.hold.heldByName} đang giữ đến ${dt(s.hold.expiresAt)}` : `${s.label}${s.hold ? ` đến ${dt(s.hold.expiresAt)}` : ''}`
  // BĐS 2: màu theo trạng thái cấu hình (Chưa mở bán, Booking, CĐT khoá...)
  if (s.status) return <Tag className={`unit-state unit-state-${s.state} unit-status-${s.status.key}`} style={{ background: s.status.color, borderColor: s.status.color, color: textOn(s.status.color) }}>{text}</Tag>
  return <Tag color={COLOR[s.state]} className={`unit-state unit-state-${s.state}`}>{text}</Tag>
}

/** Trạng thái căn cho các sản phẩm đang hiển thị; chỉ tải khi cửa hàng bật giữ chỗ. */
export function useUnitStates(ids: string[]) {
  const { unitHold } = useCommerceFlags()
  const on = !!unitHold?.enabled
  const key = ids.join(',')
  const [states, setStates] = useState<Record<string, UnitState>>({})
  const [tick, setTick] = useState(0)
  useEffect(() => {
    if (!on || !key) { setStates({}); return }
    let live = true
    void api.get<Record<string, UnitState>>('/unit-holds/states', { params: { productIds: key } }).then((r) => { if (live) setStates(r.data) }).catch(() => undefined)
    return () => { live = false }
  }, [on, key, tick])
  return { enabled: on, states, reload: () => setTick((t) => t + 1) }
}

/** Ô giữ chỗ trong chi tiết căn: trạng thái, giữ cho khách, gia hạn, trả căn. */
export function UnitHoldPanel({ productId, onChanged }: { productId: string; onChanged?: () => void }) {
  const { me } = useAuth()
  const { unitHold } = useCommerceFlags()
  const { states, reload } = useUnitStates([productId])
  const s = states[productId]
  const [mode, setMode] = useState<'hold' | 'extend' | null>(null)
  const [busy, setBusy] = useState(false)
  const [form] = Form.useForm()
  if (!unitHold?.enabled || !s) return null
  const done = () => { setMode(null); reload(); onChanged?.() }
  const mine = !!s.hold && s.hold.heldBy === me?.userId
  const boss = me?.role === 'owner' || me?.role === 'manager'
  const submit = async () => {
    let v: any
    try { v = await form.validateFields() } catch { return }
    setBusy(true)
    try {
      const ok = mode === 'hold'
        ? await call(api.post('/unit-holds', { productId, contactId: v.contactId, hours: v.hours, note: v.note || undefined }), 'Đã giữ chỗ')
        : await call(api.post(`/unit-holds/${s.hold!.id}/extend`, { hours: v.hours }), 'Đã gia hạn')
      if (ok !== undefined) done()
    } finally { setBusy(false) }
  }
  return (
    <div className="unit-hold-panel" style={{ marginTop: 12 }}>
      <Space wrap>
        <span>Trạng thái căn:</span><UnitStateTag s={s} />
        {s.hold?.contactName && <Typography.Text type="secondary">Khách {s.hold.contactName}{s.hold.heldByName ? `, ${s.hold.heldByName} giữ` : ''}</Typography.Text>}
      </Space>
      <Space style={{ marginTop: 8, display: 'flex' }}>
        {s.state === 'available' && s.status?.sellable !== false && <Button type="primary" className="hold-unit" onClick={() => { form.setFieldsValue({ hours: unitHold.defaultHoldHours, contactId: undefined, note: '' }); setMode('hold') }}>Giữ chỗ cho khách</Button>}
        {s.hold && (mine || boss) && <>
          <Button className="extend-hold" onClick={() => { form.setFieldsValue({ hours: 24 }); setMode('extend') }}>Gia hạn</Button>
          <Popconfirm title="Trả căn về giỏ hàng?" okText="Trả căn" cancelText="Không" onConfirm={async () => { if (await call(api.post(`/unit-holds/${s.hold!.id}/release`, {}), 'Đã trả căn') !== undefined) done() }}>
            <Button danger className="release-hold">Trả căn</Button>
          </Popconfirm>
        </>}
      </Space>
      <Modal open={!!mode} title={mode === 'hold' ? 'Giữ chỗ căn cho khách' : 'Gia hạn giữ chỗ'} okText={mode === 'hold' ? 'Giữ chỗ' : 'Gia hạn'} cancelText="Hủy"
        onCancel={() => setMode(null)} onOk={submit} confirmLoading={busy} forceRender>
        {mode === 'hold' && <Alert type="info" showIcon style={{ marginBottom: 12 }}
          title={`Hết hạn mà khách chưa cọc thì ${unitHold.autoReleaseOnExpire ? 'căn tự trả về giỏ hàng' : 'hệ thống nhắc, căn vẫn giữ đến khi trả'}. Mỗi nhân viên giữ tối đa ${unitHold.maxHoldsPerSales} căn.`} />}
        <Form form={form} layout="vertical">
          {mode === 'hold' && <Form.Item name="contactId" label="Khách hàng" rules={[{ required: true, message: 'Chọn khách' }]}><ContactSelect placeholder="Tìm tên hoặc SĐT" /></Form.Item>}
          <Form.Item name="hours" label={mode === 'hold' ? 'Giữ trong (giờ)' : 'Thêm (giờ)'} rules={[{ required: true, message: 'Nhập số giờ' }]}>
            <InputNumber min={1} max={720} style={{ width: 160 }} {...numInputProps(0)} />
          </Form.Item>
          {mode === 'hold' && <Form.Item name="note" label="Ghi chú"><Input maxLength={500} /></Form.Item>}
        </Form>
      </Modal>
    </div>
  )
}

/** Danh sách giữ chỗ đang hiệu lực, sắp hết hạn lên trước. */
export function HoldsDrawer({ open, onClose, onChanged }: { open: boolean; onClose: () => void; onChanged?: () => void }) {
  const { me } = useAuth()
  const [mine, setMine] = useState<'all' | 'mine'>('all')
  const holds = useLoad<any[]>(open ? '/unit-holds' : null, mine === 'mine' ? { mine: 'true' } : undefined)
  const boss = me?.role === 'owner' || me?.role === 'manager'
  const act = async (p: Promise<any>, ok: string) => { if (await call(p, ok) !== undefined) { void holds.reload(); onChanged?.() } }
  return (
    <Drawer open={open} onClose={onClose} size={760} title="Căn đang giữ chỗ" className="holds-drawer" destroyOnHidden
      extra={<Segmented value={mine} onChange={(v) => setMine(v as never)} options={[{ value: 'all', label: 'Tất cả' }, { value: 'mine', label: 'Của tôi' }]} />}>
      <Table size="small" rowKey="id" pagination={false} loading={holds.loading} dataSource={holds.data} locale={{ emptyText: 'Không có căn nào đang giữ chỗ' }}
        columns={[
          { title: 'Căn', dataIndex: 'product_name', render: (v, r) => <>{v}<div style={{ fontSize: 12, color: 'var(--muted)' }}>{r.sku}</div></> },
          { title: 'Khách', dataIndex: 'contact_name', render: (v) => v ?? <span style={{ color: 'var(--muted)' }}>Khách của người giữ</span> },
          { title: 'Người giữ', dataIndex: 'held_by_name', width: 130 },
          { title: 'Hết hạn', dataIndex: 'expires_at', width: 140, render: (v) => {
            const left = new Date(v).getTime() - Date.now()
            return <span style={{ color: left < 4 * 3_600_000 ? 'var(--ant-color-error, #d4380d)' : undefined }}>{dt(v)}</span>
          } },
          { width: 170, render: (_, r) => (boss || r.held_by === me?.userId) && <Space size={4}>
            <Button size="small" onClick={() => act(api.post(`/unit-holds/${r.id}/extend`, { hours: 24 }), 'Đã gia hạn thêm 24 giờ')}>+24 giờ</Button>
            <Popconfirm title="Trả căn về giỏ hàng?" okText="Trả căn" cancelText="Không" onConfirm={() => act(api.post(`/unit-holds/${r.id}/release`, {}), 'Đã trả căn')}>
              <Button size="small" danger>Trả căn</Button>
            </Popconfirm>
          </Space> },
        ]} />
    </Drawer>
  )
}
