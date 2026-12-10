import { useState } from 'react'
import { Button, Checkbox, Input, Segmented, Select, Space, Tabs } from 'antd'
import { PlusOutlined } from '@ant-design/icons'
import { Link, useSearchParams } from 'react-router-dom'
import { can, useAuth } from '../../auth'
import { PageTitle } from '../../components/common'
import { useLoad } from '../../useLoad'
import { CreateTxnModal, QueueList, TxnDrawer, TxnTable, type QueueRow, type TxnRow } from './txn'

/** BĐS 4: danh sách giao dịch căn (thay đơn hàng cho bất động sản) và hàng chờ ráp căn. */
export default function Transactions() {
  const { me } = useAuth()
  const [params, setParams] = useSearchParams()
  const tab = params.get('tab') === 'queue' ? 'queue' : 'txn'
  const status = params.get('status') ?? 'active'
  const projectId = params.get('projectId') ?? undefined
  const milestone = params.get('milestone') ?? undefined
  const mine = params.get('mine') === 'true'
  const [q, setQ] = useState(params.get('q') ?? '')
  const open = params.get('open')
  const set = (patch: Record<string, string | undefined | null>) => {
    const next = new URLSearchParams(params)
    for (const [k, v] of Object.entries(patch)) { if (v) next.set(k, v); else next.delete(k) }
    setParams(next, { replace: true })
  }
  const projects = useLoad<{ id: string; name: string }[]>('/re/projects', { status: 'all' })
  const milestones = useLoad<{ key: string; label: string }[]>('/re/transactions/milestones')
  const list = useLoad<TxnRow[]>(tab === 'txn' ? '/re/transactions' : null, { status, projectId, milestone, mine: mine ? 'true' : undefined, q: params.get('q') || undefined })
  const pending = useLoad<TxnRow[]>(can(me, 'unit:approve') ? '/re/transactions' : null, { status: 'cancel_pending' })
  const queue = useLoad<QueueRow[]>(tab === 'queue' ? '/re/unit-queue' : null, { status: 'open', mine: mine ? 'true' : undefined })
  const [creating, setCreating] = useState(false)
  const reload = () => { void list.reload(); void pending.reload(); void queue.reload() }
  return <>
    <PageTitle title="Giao dịch căn" sub="Theo dõi từng căn từ giữ chỗ, booking, cọc, ký HĐMB tới bàn giao và ra sổ: giấy tờ theo mốc, tiền đã thu, huỷ, đổi căn, chuyển nhượng, hợp đồng mẫu."
      extra={<>
        <Link to="/projects/price-sheets"><Button>Phiếu tính giá</Button></Link>
        <Link to="/projects"><Button>Dự án</Button></Link>
        {can(me, 'unit:hold') && <Button type="primary" icon={<PlusOutlined />} onClick={() => setCreating(true)} className="open-create-txn">Tạo giao dịch</Button>}
      </>} />
    <Tabs activeKey={tab} onChange={(k) => set({ tab: k === 'queue' ? 'queue' : null })} items={[
      { key: 'txn', label: 'Giao dịch', children: <>
        <Space wrap style={{ marginBottom: 12 }}>
          <Segmented value={status} onChange={(v) => set({ status: v === 'active' ? null : String(v) })} className="txn-status-filter"
            options={[{ value: 'active', label: 'Đang chạy' }, ...(can(me, 'unit:approve') ? [{ value: 'cancel_pending', label: `Chờ duyệt huỷ${pending.data?.length ? ` (${pending.data.length})` : ''}` }] : []),
              { value: 'completed', label: 'Hoàn tất' }, { value: 'cancelled', label: 'Đã huỷ' }, { value: 'all', label: 'Tất cả' }]} />
          <Select allowClear placeholder="Dự án" style={{ width: 200 }} value={projectId} onChange={(v) => set({ projectId: v })}
            options={(projects.data ?? []).map((p) => ({ value: p.id, label: p.name }))} />
          <Select allowClear placeholder="Mốc" style={{ width: 170 }} value={milestone} onChange={(v) => set({ milestone: v })} className="txn-milestone-filter"
            options={(milestones.data ?? []).map((m) => ({ value: m.key, label: m.label }))} />
          <Input.Search allowClear placeholder="Mã giao dịch, mã căn, tên hoặc số điện thoại khách" style={{ width: 340 }} value={q} onChange={(e) => setQ(e.target.value)} onSearch={(v) => set({ q: v.trim() || null })} />
          <Checkbox checked={mine} onChange={(e) => set({ mine: e.target.checked ? 'true' : null })}>Của tôi</Checkbox>
        </Space>
        <TxnTable rows={list.data ?? []} loading={list.loading} onOpen={(id) => set({ open: id })} />
      </> },
      { key: 'queue', label: 'Hàng chờ ráp căn', children: <>
        <Space style={{ marginBottom: 12 }}><Checkbox checked={mine} onChange={(e) => set({ mine: e.target.checked ? 'true' : null })}>Của tôi</Checkbox></Space>
        <QueueList rows={queue.data ?? []} onChanged={reload} showUnit />
      </> },
    ]} />
    {creating && <CreateTxnModal open onClose={() => setCreating(false)} onCreated={(id) => { setCreating(false); set({ open: id }); reload() }} />}
    <TxnDrawer id={open} onClose={() => set({ open: null })} onChanged={reload} />
  </>
}
