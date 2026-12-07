import { useState, type DragEvent } from 'react'
import { Alert, Button, DatePicker, Empty, Form, Grid, Input, InputNumber, Modal, Select, Skeleton, Space, Tag, Tooltip } from 'antd'
import { PlusOutlined } from '@ant-design/icons'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { api, call } from '../api'
import { can, useAuth } from '../auth'
import { PageTitle } from '../components/common'
import { d as day, numInputProps, vnd } from '../format'
import { useLoad } from '../useLoad'
import { useRealtime } from '../realtime'
import { ContactSelect } from '../templates'
import { DealDrawer, LoseDealModal } from './sales/DealDrawer'
import type { SalesPickers } from './sales/LeadDrawer'
import { CreateCustomInputs, customForCreate } from '../data/customFields'

type Card = {
  id: string; title: string; amount_vnd: string; stage_id: string; status: 'open' | 'won' | 'lost'; effective_probability: number; expected_close_date: string | null
  owner_name: string | null; contact_name: string; days_in_stage: number; rotting: boolean
}
type Column = { id: string; name: string; kind: 'open' | 'won' | 'lost'; probability: number; rot_days: number | null; count: number; amount_vnd: number; weighted_vnd: number; deals: Card[] }
type Board = { pipeline: { id: string; name: string }; stages: Column[]; totals: { open_count: number; open_amount_vnd: number; weighted_vnd: number }; closedVisibleDays: number }
type PipelineRow = { id: string; name: string }

/** Kanban cơ hội (LP-09): kéo thả đổi giai đoạn, tổng tiền mỗi cột, thẻ nằm yên quá lâu tô vàng. Điện thoại: danh sách theo giai đoạn, đổi bằng menu. */
export default function Pipeline() {
  const { me } = useAuth()
  const screens = Grid.useBreakpoint()
  const mobile = !screens.md
  const [sp, setSp] = useSearchParams()
  const navigate = useNavigate()
  const readLead = can(me, 'lead:read')
  const settings = useLoad<{ features: { deals: boolean } }>(readLead ? '/sales/settings' : null, undefined, 15_000)
  const pipelines = useLoad<PipelineRow[]>('/pipelines', undefined, 15_000)
  const pickers = useLoad<SalesPickers>(readLead ? '/sales/pickers' : null)
  const disabled = settings.data?.features.deals === false
  const selected = pipelines.data?.find((p) => p.id === sp.get('pipeline'))
  const settingsReady = !readLead || settings.data?.features.deals === true
  const pid = settingsReady ? selected?.id ?? pipelines.data?.[0]?.id : undefined
  const filter = { owner: sp.get('owner') ?? undefined, q: sp.get('q') ?? undefined }
  const board = useLoad<Board>(pid ? `/pipelines/${pid}/board` : null, filter, 15_000)
  const setParam = (patch: Record<string, string | undefined | null>) => setSp((prev) => {
    const n = new URLSearchParams(prev)
    for (const [k, v] of Object.entries(patch)) { if (v) n.set(k, v); else n.delete(k) }
    return n
  }, { replace: true })
  useRealtime((e) => { if (e.type.startsWith('sales.deal.')) void board.reload() })
  const [creating, setCreating] = useState(false)
  const [losing, setLosing] = useState<{ deal: Card; stage: Column } | null>(null)
  const [over, setOver] = useState<string>()
  const [form] = Form.useForm()
  const edit = can(me, 'deal:write')
  const openId = sp.get('open')

  if (!pid) {
    const error = pipelines.error ?? settings.error
    const canConfigure = can(me, 'settings:manage')
    const reason = disabled
      ? 'Cửa hàng đang tắt Bước cơ hội (pipeline).'
      : settings.data
        ? 'Cửa hàng chưa có pipeline đang hoạt động.'
        : 'Cửa hàng chưa có pipeline khả dụng. Hãy kiểm tra cấu hình Bước cơ hội và các pipeline đang hoạt động.'
    return <>
      <PageTitle title="Cơ hội bán hàng" />
      {!disabled && error
        ? <Alert type="error" showIcon title={error} action={<Button size="small" onClick={() => {
          void pipelines.reload()
          void settings.reload()
        }}>Thử lại</Button>} />
        : !disabled && (pipelines.loading || settings.loading) ? <Skeleton active />
          : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={
            <>{reason} {!canConfigure && 'Liên hệ quản trị viên cửa hàng để kiểm tra cài đặt.'}</>
          }>
            {canConfigure && <Button type="primary" onClick={() => navigate('/admin/sales')}>Mở Cài đặt bán hàng</Button>}
          </Empty>}
    </>
  }

  const move = async (deal: Card, stage: Column) => {
    if (deal.stage_id === stage.id) return
    if (deal.status !== 'open') { Modal.info({ title: 'Cơ hội đã chốt', content: 'Mở chi tiết cơ hội và bấm "Mở lại" trước khi đổi giai đoạn.', okText: 'Đã hiểu' }); return }
    if (stage.kind === 'lost') { setLosing({ deal, stage }); return }
    if (await call(api.post(`/deals/${deal.id}/stage`, { stageId: stage.id }), stage.kind === 'won' ? 'Chúc mừng, cơ hội đã thắng' : `Đã chuyển sang ${stage.name}`)) void board.reload()
  }
  const create = async () => {
    let v: any
    try { v = await form.validateFields() } catch { return }
    const r = await call(api.post('/deals', { ...v, pipelineId: pid, amountVnd: v.amountVnd ?? 0, expectedCloseDate: v.expectedCloseDate?.format('YYYY-MM-DD'), custom: customForCreate(v.custom) }), 'Đã thêm cơ hội')
    if (r) { setCreating(false); void board.reload() }
  }
  const currentBoard = board.data?.pipeline.id === pid ? board.data : undefined
  const stages = currentBoard?.stages ?? []
  const all = stages.flatMap((s) => s.deals)
  const findDeal = (id: string) => all.find((x) => x.id === id)

  const onDrop = (e: DragEvent, stage: Column) => {
    e.preventDefault(); setOver(undefined)
    const deal = findDeal(e.dataTransfer.getData('text/plain'))
    if (deal) void move(deal, stage)
  }
  const card = (d: Card) => (
    <div key={d.id} className={`deal-card${d.rotting ? ' deal-rotting' : ''}${d.status !== 'open' ? ' deal-closed' : ''}`} data-deal-id={d.id}
      draggable={edit && d.status === 'open' && !mobile} onDragStart={(e) => { e.dataTransfer.setData('text/plain', d.id); e.dataTransfer.effectAllowed = 'move' }}
      onClick={(e) => { if (!(e.target as HTMLElement).closest('.ant-select')) setParam({ open: d.id }) }}>
      <div className="deal-card-title">{d.title}</div>
      <div className="deal-card-sub">{d.contact_name}</div>
      <div className="deal-card-row"><b>{vnd(d.amount_vnd)}</b><span>{d.effective_probability}%</span></div>
      <div className="deal-card-sub">
        {d.owner_name ?? 'Chưa giao'}{d.expected_close_date ? ` · chốt ${day(d.expected_close_date)}` : ''}
      </div>
      {d.rotting && <Tooltip title="Cơ hội nằm yên ở giai đoạn này quá số ngày cài đặt"><Tag color="gold" style={{ marginTop: 4 }}>Nằm yên {d.days_in_stage} ngày</Tag></Tooltip>}
      {mobile && edit && d.status === 'open' && (
        <Select size="small" style={{ width: '100%', marginTop: 6 }} value={d.stage_id} aria-label="Đổi giai đoạn"
          options={stages.map((s) => ({ value: s.id, label: s.name }))} onChange={(sid) => { const s = stages.find((x) => x.id === sid); if (s) void move(d, s) }} />
      )}
    </div>
  )
  const header = (s: Column) => (
    <div className="deal-col-head">
      <div><b>{s.name}</b> <span className="deal-col-count">({s.count})</span>{s.kind === 'open' && <span className="deal-col-count"> · {s.probability}%</span>}</div>
      <div className="deal-col-sum">{vnd(s.amount_vnd)}{s.kind === 'open' && s.amount_vnd > 0 && <span> · dự báo {vnd(s.weighted_vnd)}</span>}</div>
    </div>
  )
  const t = currentBoard?.totals
  return (
    <>
      <PageTitle title="Cơ hội bán hàng" sub={t ? `Đang mở ${t.open_count} cơ hội, tổng ${vnd(t.open_amount_vnd)}, dự báo theo xác suất ${vnd(t.weighted_vnd)}` : undefined}
        extra={<>
          {(pipelines.data?.length ?? 0) > 1 && <Select value={pid} onChange={(v) => setParam({ pipeline: v })} style={{ width: 180 }} options={pipelines.data?.map((p) => ({ value: p.id, label: p.name }))} />}
          <Select allowClear placeholder="Phụ trách" style={{ width: 160 }} value={filter.owner} showSearch optionFilterProp="label"
            options={[{ value: 'me', label: 'Của tôi' }, { value: 'none', label: 'Chưa giao' }, ...(pickers.data?.users ?? []).map((u) => ({ value: u.id, label: u.full_name }))]}
            onChange={(owner) => setParam({ owner })} />
          <Input.Search allowClear placeholder="Tên cơ hội hoặc khách" style={{ width: 220 }} defaultValue={filter.q} onSearch={(q) => setParam({ q })} />
          {edit && <Button type="primary" icon={<PlusOutlined />} disabled={!stages.length} onClick={() => setCreating(true)}>Thêm cơ hội</Button>}
        </>} />
      {board.error && <Alert type="error" showIcon title={board.error} style={{ marginBottom: 12 }}
        action={<Button size="small" onClick={() => { void board.reload() }}>Thử lại</Button>} />}
      {board.loading && !currentBoard ? <Skeleton active /> : !stages.length
        ? (!board.error && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="Pipeline chưa có giai đoạn." />)
        : mobile ? (
        <div className="deal-mobile">
          {stages.map((s) => (
            <section key={s.id} className="deal-mobile-stage">
              {header(s)}
              {s.deals.length ? s.deals.map(card) : <div className="deal-empty">Trống</div>}
            </section>
          ))}
        </div>
      ) : (
        <div className="deal-board" style={{ gridTemplateColumns: stages.map((s) => (s.kind === 'open' ? 'minmax(190px, 1fr)' : 'minmax(150px, 0.8fr)')).join(' ') }}>
          {stages.map((s) => (
            <div key={s.id} className={`deal-col deal-col-${s.kind}${over === s.id ? ' deal-col-over' : ''}`} data-stage-id={s.id}
              onDragOver={(e) => { if (edit) { e.preventDefault(); setOver(s.id) } }} onDragLeave={() => setOver(undefined)} onDrop={(e) => onDrop(e, s)}>
              {header(s)}
              <div className="deal-col-body">
                {s.deals.length ? s.deals.map(card) : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={s.kind === 'open' ? 'Trống' : `Chưa có trong ${currentBoard?.closedVisibleDays} ngày`} />}
              </div>
            </div>
          ))}
        </div>
      )}
      <Modal title="Thêm cơ hội" open={creating} onOk={create} okText="Lưu" onCancel={() => setCreating(false)} cancelText="Hủy" destroyOnHidden>
        <Form form={form} layout="vertical" preserve={false}>
          <Form.Item name="title" label="Tên cơ hội" rules={[{ required: true, message: 'Nhập tên cơ hội' }]}><Input autoFocus maxLength={200} /></Form.Item>
          <Form.Item name="contactId" label="Khách hàng" rules={[{ required: true, message: 'Chọn khách hàng' }]}><ContactSelect /></Form.Item>
          <Space size={16} wrap>
            <Form.Item name="amountVnd" label="Giá trị dự kiến (₫)" extra="Thêm sản phẩm sau thì giá trị tính theo sản phẩm"><InputNumber min={0} style={{ width: 200 }} {...numInputProps(0)} /></Form.Item>
            <Form.Item name="expectedCloseDate" label="Dự kiến chốt"><DatePicker format="DD/MM/YYYY" /></Form.Item>
          </Space>
          <Form.Item name="ownerId" label="Phụ trách" extra="Để trống: bạn phụ trách"><Select allowClear showSearch optionFilterProp="label" options={(pickers.data?.users ?? []).map((u) => ({ value: u.id, label: u.full_name }))} /></Form.Item>
        <CreateCustomInputs entity="deal" />
        </Form>
      </Modal>
      <LoseDealModal open={!!losing} reasons={pickers.data?.reasons ?? []} onCancel={() => setLosing(null)}
        onSubmit={async (v) => { if (losing && await call(api.post(`/deals/${losing.deal.id}/stage`, { stageId: losing.stage.id, ...v }), 'Đã đánh dấu thua')) { setLosing(null); void board.reload() } }} />
      <DealDrawer id={openId} pickers={pickers.data} onClose={() => setParam({ open: null })} onChanged={() => void board.reload()} />
    </>
  )
}
