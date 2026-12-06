import { useMemo, useState } from 'react'
import { Alert, Button, Descriptions, Drawer, Empty, InputNumber, Modal, Segmented, Select, Space, Spin, Table, Tooltip, Typography } from 'antd'
import { CalculatorOutlined, SendOutlined } from '@ant-design/icons'
import { Link } from 'react-router-dom'
import { api, call } from '../../api'
import { can, useAuth } from '../../auth'
import { dt, num, vnd } from '../../format'
import { ContactSelect } from '../../templates'
import { useLoad } from '../../useLoad'
import { CustomFieldsCard } from '../../data/customFields'
import { UnitHoldPanel } from '../sales/UnitHold'
import { PHASE_LABEL, StatusTag, textOn, type Project, type UnitPhase, type UnitStatus } from './shared'

type Unit = {
  id: string; sku: string; name: string; price_vnd: number; block_id: string | null; floor: string | null; custom: Record<string, any>
  phase: UnitPhase; status: { key: string; label: string; color: string; sellable: boolean; manual: boolean }
  hold: { id: string; contactName: string | null; heldBy: string | null; heldByName: string | null; expiresAt: string } | null
  stack: string; priceVersion: { name: string; at: string; kept: boolean } | null
}
type Grid = { id: string | null; name: string; kind: string; floors: number | null; stacks: string[]; rows: { floor: string | null; cells: string[][] }[]; units: number }
type BoardData = { project: Project; statuses: UnitStatus[]; blocks: Grid[]; units: Record<string, Unit>; summary: { total: number; byStatus: Record<string, number>; availableCount: number; availableValueVnd: number } }

const ty = (v: number) => `${num(v / 1e9, 2)} tỷ`
const uniq = (xs: unknown[]) => [...new Set(xs.filter((x): x is string => typeof x === 'string' && !!x))].sort((a, b) => a.localeCompare(b, 'vi', { numeric: true }))

/** Bảng hàng dạng lưới (BĐS 2): mỗi block một lưới, hàng là tầng (cao xuống thấp), cột là trục căn, tô màu theo trạng thái. */
export function ProjectBoard({ projectId, onChanged }: { projectId: string; onChanged?: () => void }) {
  const { me } = useAuth()
  const manage = can(me, 'product:manage')
  const board = useLoad<BoardData>(`/re/projects/${projectId}/board`)
  const [mode, setMode] = useState<'grid' | 'list'>('grid')
  const [blockId, setBlockId] = useState<string>('all')
  const [types, setTypes] = useState<string[]>([])
  const [dirs, setDirs] = useState<string[]>([])
  const [statusKeys, setStatusKeys] = useState<string[]>([])
  const [minTy, setMinTy] = useState<number | null>(null)
  const [maxTy, setMaxTy] = useState<number | null>(null)
  const [openId, setOpenId] = useState<string | null>(null)
  const data = board.data
  const units = useMemo(() => Object.values(data?.units ?? {}), [data])
  const typeOptions = uniq(units.map((u) => u.custom?.loai_can))
  const dirOptions = uniq(units.flatMap((u) => [u.custom?.huong_ban_cong, u.custom?.huong_cua]))
  const match = (u: Unit) => (!types.length || types.includes(u.custom?.loai_can))
    && (!dirs.length || dirs.includes(u.custom?.huong_ban_cong) || dirs.includes(u.custom?.huong_cua))
    && (!statusKeys.length || statusKeys.includes(u.status.key))
    && (minTy === null || u.price_vnd >= minTy * 1e9) && (maxTy === null || u.price_vnd <= maxTy * 1e9)
  const filtered = !!(types.length || dirs.length || statusKeys.length || minTy !== null || maxTy !== null)
  const shown = units.filter(match)
  const refresh = () => { void board.reload(); onChanged?.() }
  if (board.error) return <Alert type="error" showIcon title={board.error} />
  if (!data) return <Spin />
  if (!units.length) return <Empty description={manage ? 'Dự án chưa có căn. Bấm "Nhập bảng hàng" để nhập từ Excel của chủ đầu tư.' : 'Dự án chưa có căn'} />
  const grids = data.blocks.filter((b) => b.units > 0 || b.floors).filter((b) => blockId === 'all' || (b.id ?? 'none') === blockId)
  return <div className="project-board">
    <Space wrap style={{ marginBottom: 12 }}>
      {data.statuses.filter((s) => data.summary.byStatus[s.key]).map((s) => (
        <Button key={s.key} size="small" className={`board-chip board-chip-${s.key}`} type={statusKeys.includes(s.key) ? 'primary' : 'default'}
          onClick={() => setStatusKeys((k) => (k.includes(s.key) ? k.filter((x) => x !== s.key) : [...k, s.key]))}>
          <span style={{ display: 'inline-block', width: 10, height: 10, borderRadius: 2, background: s.color, marginRight: 6 }} />{s.label}: <b style={{ marginLeft: 4 }}>{data.summary.byStatus[s.key]}</b>
        </Button>
      ))}
      <Typography.Text type="secondary">Còn bán {data.summary.availableCount} căn, giá trị {vnd(data.summary.availableValueVnd)}</Typography.Text>
    </Space>
    <Space wrap style={{ marginBottom: 12 }} className="board-filters">
      <Segmented value={mode} onChange={(v) => setMode(v as never)} options={[{ value: 'grid', label: 'Lưới' }, { value: 'list', label: 'Danh sách' }]} />
      <Select value={blockId} style={{ width: 150 }} onChange={setBlockId} options={[{ value: 'all', label: 'Mọi block' }, ...data.blocks.map((b) => ({ value: b.id ?? 'none', label: b.name }))]} />
      <Select mode="multiple" allowClear placeholder="Loại căn" style={{ minWidth: 150 }} value={types} onChange={setTypes} options={typeOptions.map((v) => ({ value: v, label: v }))} className="filter-type" />
      <Select mode="multiple" allowClear placeholder="Hướng" style={{ minWidth: 150 }} value={dirs} onChange={setDirs} options={dirOptions.map((v) => ({ value: v, label: v }))} className="filter-direction" />
      <Space.Compact>
        <InputNumber placeholder="Giá từ (tỷ)" min={0} value={minTy} onChange={(v) => setMinTy(v)} style={{ width: 120 }} className="filter-min" />
        <InputNumber placeholder="đến (tỷ)" min={0} value={maxTy} onChange={(v) => setMaxTy(v)} style={{ width: 110 }} className="filter-max" />
      </Space.Compact>
      {filtered && <Button type="link" onClick={() => { setTypes([]); setDirs([]); setStatusKeys([]); setMinTy(null); setMaxTy(null) }}>Bỏ lọc ({shown.length} căn khớp)</Button>}
    </Space>
    {mode === 'grid' ? grids.map((g) => (
      <div key={g.id ?? 'none'} className="board-block" style={{ marginBottom: 24 }}>
        <Typography.Title level={5} style={{ marginBottom: 8 }}>{g.kind === 'zone' ? 'Phân khu' : 'Block'} {g.name} <Typography.Text type="secondary" style={{ fontSize: 13, fontWeight: 400 }}>· {g.units} căn</Typography.Text></Typography.Title>
        <div style={{ overflowX: 'auto' }}>
          <table className="board-grid" style={{ borderCollapse: 'separate', borderSpacing: 4 }}>
            <thead><tr><th style={{ width: 56 }}>{g.kind === 'zone' ? 'Dãy' : 'Tầng'}</th>{g.stacks.map((st) => <th key={st} style={{ fontWeight: 500, color: 'var(--muted)', fontSize: 12 }}>{st}</th>)}</tr></thead>
            <tbody>{g.rows.map((r) => (
              <tr key={r.floor ?? '-'}>
                <th style={{ fontWeight: 500, textAlign: 'right', paddingRight: 6 }}>{r.floor ?? '—'}</th>
                {r.cells.map((ids, i) => <td key={i} style={{ verticalAlign: 'top' }}>{ids.map((id) => {
                  const u = data.units[id]!
                  const on = match(u)
                  return <Tooltip key={id} title={`${u.sku} · ${u.status.label}${u.hold?.heldByName ? ` · ${u.hold.heldByName} giữ đến ${dt(u.hold.expiresAt)}` : ''}`}>
                    <div role="button" tabIndex={0} className={`board-cell board-cell-${u.status.key}${on ? '' : ' board-cell-dim'}`} data-sku={u.sku}
                      onClick={() => setOpenId(id)} onKeyDown={(e) => { if (e.key === 'Enter') setOpenId(id) }}
                      style={{ width: 92, minHeight: 56, padding: '4px 6px', borderRadius: 6, cursor: 'pointer', background: u.status.color, color: textOn(u.status.color),
                        opacity: on ? 1 : 0.22, fontSize: 12, lineHeight: 1.3, outline: openId === id ? '2px solid var(--ant-color-primary)' : undefined }}>
                      <div style={{ fontWeight: 600 }}>{u.sku.split(/[-_/]/).slice(-1)[0]}</div>
                      <div>{[u.custom?.loai_can, u.custom?.dt_thong_thuy ? `${num(u.custom.dt_thong_thuy, 1)}m²` : null].filter(Boolean).join(' · ')}</div>
                      <div>{ty(u.price_vnd)}</div>
                    </div>
                  </Tooltip>
                })}</td>)}
              </tr>
            ))}</tbody>
          </table>
        </div>
      </div>
    )) : <Table<Unit> size="small" rowKey="id" dataSource={shown.filter((u) => blockId === 'all' || (u.block_id ?? 'none') === blockId)} className="board-list"
      pagination={{ pageSize: 50, showSizeChanger: false }} onRow={(r) => ({ onClick: () => setOpenId(r.id), style: { cursor: 'pointer' } })}
      columns={[
        { title: 'Mã căn', dataIndex: 'sku', width: 130, sorter: (a, b) => a.sku.localeCompare(b.sku, 'vi', { numeric: true }), defaultSortOrder: 'ascend' },
        { title: 'Block', width: 80, render: (_, u) => data.blocks.find((b) => b.id === u.block_id)?.name ?? '—' },
        { title: 'Tầng', dataIndex: 'floor', width: 70 },
        { title: 'Loại căn', width: 90, render: (_, u) => u.custom?.loai_can ?? '—' },
        { title: 'DT thông thủy', width: 110, align: 'right', render: (_, u) => (u.custom?.dt_thong_thuy ? `${num(u.custom.dt_thong_thuy, 1)} m²` : '—') },
        { title: 'Hướng ban công', width: 120, render: (_, u) => u.custom?.huong_ban_cong ?? '—' },
        { title: 'Tổng giá', dataIndex: 'price_vnd', width: 150, align: 'right', render: vnd, sorter: (a, b) => a.price_vnd - b.price_vnd },
        { title: 'Trạng thái', width: 170, render: (_, u) => <StatusTag s={u.status} /> },
      ]} />}
    <UnitQuickView unit={openId ? data.units[openId] ?? null : null} project={data.project} statuses={data.statuses} onClose={() => setOpenId(null)} onChanged={refresh} />
  </div>
}

/** Xem nhanh một căn: thông tin, trạng thái, giữ chỗ, tính giá, gửi khách. */
function UnitQuickView({ unit, project, statuses, onClose, onChanged }: { unit: Unit | null; project: Project; statuses: UnitStatus[]; onClose: () => void; onChanged: () => void }) {
  const { me } = useAuth()
  const manage = can(me, 'product:manage')
  const p = useLoad<any>(unit ? `/products/${unit.id}` : null)
  const [calc, setCalc] = useState(false)
  const [share, setShare] = useState(false)
  if (!unit) return null
  const block = project.blocks?.find((b) => b.id === unit.block_id)
  const holder = unit.phase === 'held' && unit.hold?.heldBy === me?.userId
  const choices = statuses.filter((s) => s.phases.includes(unit.phase) && (manage || (holder && s.phases.length === 1 && s.phases[0] === 'held')))
  const setStatus = async (status: string) => {
    if (await call(api.post(`/products/${unit.id}/unit-status`, { status }), 'Đã đổi trạng thái căn') !== undefined) onChanged()
  }
  return (
    <Drawer open onClose={onClose} size={560} destroyOnHidden className="unit-quick-view"
      title={<Space>Căn {unit.sku}<StatusTag s={unit.status} /></Space>}
      extra={<Link to={`/products?open=${unit.id}`}>Mở chi tiết</Link>}>
      <Space wrap style={{ marginBottom: 12 }}>
        <Button icon={<CalculatorOutlined />} onClick={() => setCalc(true)} className="unit-calc">Tính giá</Button>
        <Button icon={<SendOutlined />} onClick={() => setShare(true)} disabled={!(unit.phase === 'open' && unit.status.sellable)} className="unit-share">Gửi khách</Button>
        {choices.length > 1 && <Select size="middle" style={{ width: 200 }} value={unit.status.key} className="unit-status-select"
          options={choices.map((s) => ({ value: s.key, label: s.label }))} onChange={setStatus} />}
      </Space>
      <Descriptions column={2} size="small" bordered items={[
        { label: 'Dự án', children: project.name },
        { label: 'Block / tầng', children: `${block?.name ?? '—'} / ${unit.floor ?? '—'}` },
        { label: 'Tổng giá', span: 2, children: <><b>{vnd(unit.price_vnd)}</b>{unit.priceVersion && <div style={{ fontSize: 12, color: 'var(--muted)' }}>
          {unit.priceVersion.kept ? `Giữ giá lúc cọc (không áp ${unit.priceVersion.name})` : `Theo ${unit.priceVersion.name}`}</div>}</> },
        { label: 'Pha', span: 2, children: PHASE_LABEL[unit.phase] },
      ]} />
      {p.data && <CustomFieldsCard entity="product" recordId={unit.id} values={p.data.custom} canWrite={manage} title="Thông tin căn" onSaved={() => { void p.reload(); onChanged() }} />}
      {(unit.phase === 'open' || unit.phase === 'held') && !(unit.phase === 'open' && !unit.status.sellable) && <UnitHoldPanel productId={unit.id} onChanged={onChanged} />}
      {unit.phase === 'open' && !unit.status.sellable && <Alert style={{ marginTop: 12 }} type="warning" showIcon title={`Căn đang "${unit.status.label}": chưa giữ chỗ, chưa cọc được`} />}
      <PriceModal open={calc} unit={unit} onClose={() => setCalc(false)} />
      <ShareModal open={share} unit={unit} onClose={() => setShare(false)} />
    </Drawer>
  )
}

/** Tính giá từ giá trong DB: giá trước VAT, VAT, phí bảo trì, tổng; đơn giá/m². Phương án thanh toán, chiết khấu có ở BĐS 3. */
function PriceModal({ open, unit, onClose }: { open: boolean; unit: Unit; onClose: () => void }) {
  const c = unit.custom ?? {}
  const before = typeof c.gia_truoc_vat === 'number' ? c.gia_truoc_vat : null
  const area = typeof c.dt_thong_thuy === 'number' ? c.dt_thong_thuy : null
  return <Modal open={open} onCancel={onClose} footer={<Button onClick={onClose}>Đóng</Button>} title={`Tính giá căn ${unit.sku}`} className="unit-price-modal">
    <Descriptions column={1} size="small" bordered items={[
      ...(before !== null ? [
        { label: 'Giá trước VAT', children: vnd(before) },
        { label: 'VAT', children: vnd(typeof c.tien_vat === 'number' ? c.tien_vat : null) },
        { label: 'Phí bảo trì 2%', children: vnd(typeof c.phi_bao_tri === 'number' ? c.phi_bao_tri : null) },
      ] : []),
      { label: 'Tổng giá', children: <b className="unit-total">{vnd(unit.price_vnd)}</b> },
      ...(area ? [{ label: 'Đơn giá/m² thông thủy', children: vnd(Math.round((before ?? unit.price_vnd) / area)) + (before === null ? ' (tính trên tổng giá)' : ' (trước VAT)') }] : []),
    ]} />
    <Alert style={{ marginTop: 12 }} type="info" showIcon title="Giá lấy từ bảng giá hiện hành của dự án. Phương án thanh toán, chiết khấu và phiếu tính giá PDF sẽ có ở bước tiếp theo (BĐS 3)." />
  </Modal>
}

function ShareModal({ open, unit, onClose }: { open: boolean; unit: Unit; onClose: () => void }) {
  const [contactId, setContactId] = useState<string>()
  const [text, setText] = useState<string>()
  const [busy, setBusy] = useState(false)
  const make = async () => {
    setBusy(true)
    try {
      const r = await call(api.post(`/re/units/${unit.id}/share`, { contactId: contactId ?? null }), contactId ? 'Đã ghi vào lịch sử khách' : undefined)
      if (r) { setText(r.text); try { await navigator.clipboard.writeText(r.text) } catch { /* trình duyệt chặn: người dùng tự chép */ } }
    } finally { setBusy(false) }
  }
  return <Modal open={open} onCancel={() => { setText(undefined); onClose() }} title={`Gửi khách căn ${unit.sku}`} className="unit-share-modal"
    footer={<Space><Button onClick={() => { setText(undefined); onClose() }}>Đóng</Button><Button type="primary" loading={busy} onClick={make}>{text ? 'Soạn lại' : 'Soạn tin và chép'}</Button></Space>}>
    <ContactSelect value={contactId} onChange={(v: any) => setContactId(v ?? undefined)} placeholder="Khách nhận (không bắt buộc): ghi vào lịch sử khách" style={{ width: '100%', marginBottom: 12 }} />
    {text && <><Alert type="success" showIcon style={{ marginBottom: 8 }} title="Đã chép tin. Dán vào Zalo hoặc SMS để gửi khách." />
      <pre className="unit-share-text" style={{ whiteSpace: 'pre-wrap', background: 'var(--ant-color-fill-tertiary)', padding: 12, borderRadius: 8, fontFamily: 'inherit' }}>{text}</pre></>}
  </Modal>
}
