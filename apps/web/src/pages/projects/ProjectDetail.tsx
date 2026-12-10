import { useState } from 'react'
import { Alert, Button, Descriptions, Form, Input, InputNumber, Modal, Popconfirm, Select, Space, Table, Tag } from 'antd'
import { EditOutlined, PlusOutlined, UploadOutlined } from '@ant-design/icons'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { api, call } from '../../api'
import { can, useAuth } from '../../auth'
import { d, dt, num, numInputProps, vnd } from '../../format'
import { message } from '../../feedback'
import { DetailPage, FormDrawer } from '../../templates'
import { useLoad } from '../../useLoad'
import { CustomFieldsCard } from '../../data/customFields'
import { Attachments } from '../../data/Attachments'
import { ProjectBoard } from './Board'
import { BoardImport } from './BoardImport'
import { PricingPolicy } from './pricing'
import { ProjectTxnTab } from './TxnConfig'
import { PROJECT_STATUS, PROPERTY_TYPES, ProjectFields, projectFromForm, projectToForm, type Block, type Project } from './shared'

/** BĐS 2: chi tiết dự án: bảng hàng, thông tin và tài liệu, block, phiên bản giá. */
export default function ProjectDetail() {
  const { id } = useParams()
  const nav = useNavigate()
  const { me } = useAuth()
  const manage = can(me, 'product:manage')
  const pj = useLoad<Project>(`/re/projects/${id}`)
  const [editing, setEditing] = useState(false)
  const [importing, setImporting] = useState(false)
  const [tick, setTick] = useState(0)
  const p = pj.data
  const reloadAll = () => { void pj.reload(); setTick((t) => t + 1) }
  return <>
    <DetailPage loading={pj.loading} error={pj.error}
      title={p ? <Space>{p.name}<Tag color={PROJECT_STATUS[p.status]?.[1]}>{PROJECT_STATUS[p.status]?.[0]}</Tag></Space> : undefined}
      sub={p ? <><Link to="/projects">Dự án</Link> · {[p.code, PROPERTY_TYPES[p.property_type], p.developer, p.location].filter(Boolean).join(' · ')}</> : undefined}
      actions={manage && p && <>
        <Button icon={<UploadOutlined />} onClick={() => setImporting(true)} className="open-board-import">Nhập bảng hàng</Button>
        <Button icon={<EditOutlined />} onClick={() => setEditing(true)}>Sửa dự án</Button>
      </>}
      tabs={p ? [
        { key: 'board', label: 'Bảng hàng', children: <ProjectBoard key={tick} projectId={p.id} onChanged={() => void pj.reload()} /> },
        { key: 'info', label: 'Thông tin', children: <>
          <Descriptions column={2} size="small" bordered items={[
            { label: 'Chủ đầu tư', children: p.developer ?? '—' }, { label: 'Vị trí', children: p.location ?? '—' },
            { label: 'Loại hình', children: PROPERTY_TYPES[p.property_type] ?? p.property_type }, { label: 'Bàn giao dự kiến', children: d(p.handover_date) },
            { label: 'Tiến độ', children: p.progress ?? '—' }, { label: 'Phí môi giới', children: p.broker_fee_pct === null ? '—' : `${num(p.broker_fee_pct, 2)}%` },
            { label: 'Pháp lý', span: 2, children: p.legal_status ?? '—' },
            { label: 'Chính sách bán hàng', span: 2, children: <span style={{ whiteSpace: 'pre-wrap' }}>{p.sales_policy ?? '—'}</span> },
            { label: 'Mô tả', span: 2, children: <span style={{ whiteSpace: 'pre-wrap' }}>{p.description ?? '—'}</span> },
          ]} />
          <CustomFieldsCard entity="project" recordId={p.id} values={p.custom} canWrite={manage} onSaved={() => void pj.reload()} />
          <h4 style={{ marginTop: 20 }}>Tài liệu (brochure, mặt bằng, bảng giá)</h4>
          <Attachments entity="project" entityId={p.id} canWrite={manage} />
        </> },
        { key: 'pricing', label: 'Chính sách bán hàng', children: <PricingPolicy project={p} manage={manage} /> },
        { key: 'txn', label: 'Giao dịch & hợp đồng', children: <ProjectTxnTab projectId={p.id} manage={manage} /> },
        { key: 'blocks', label: `Block (${p.blocks?.length ?? 0})`, children: <Blocks project={p} manage={manage} onChanged={reloadAll} /> },
        { key: 'prices', label: 'Phiên bản giá', children: <PriceVersions project={p} manage={manage} onChanged={reloadAll} key={tick} /> },
      ] : []} />
    {p && <FormDrawer title="Sửa dự án" open={editing} onClose={() => setEditing(false)} width={600} initialValues={projectToForm(p)}
      onSubmit={async (v: any) => { await api.patch(`/re/projects/${p.id}`, projectFromForm(v)); message.success('Đã lưu dự án'); void pj.reload() }}>
      <ProjectFields />
      {p.units === 0 || !p.blocks?.some((b) => b.units) ? <Popconfirm title="Xoá dự án này?" okText="Xoá" cancelText="Không"
        onConfirm={async () => { if (await call(api.delete(`/re/projects/${p.id}`), 'Đã xoá dự án')) nav('/projects') }}>
        <Button danger>Xoá dự án</Button>
      </Popconfirm> : null}
    </FormDrawer>}
    {p && <BoardImport projectId={p.id} open={importing} onClose={() => setImporting(false)} onDone={reloadAll} />}
  </>
}

function Blocks({ project, manage, onChanged }: { project: Project; manage: boolean; onChanged: () => void }) {
  const [assigning, setAssigning] = useState(false)
  const [edit, setEdit] = useState<Partial<Block> | null>(null)
  const [busy, setBusy] = useState(false)
  const [form] = Form.useForm()
  const save = async () => {
    let v: any
    try { v = await form.validateFields() } catch { return }
    setBusy(true)
    try {
      const body = { name: v.name, kind: v.kind, floors: v.floors ?? null, note: v.note || null }
      const ok = edit?.id ? await call(api.put(`/re/projects/${project.id}/blocks/${edit.id}`, body), 'Đã lưu block') : await call(api.post(`/re/projects/${project.id}/blocks`, body), 'Đã thêm block')
      if (ok) { setEdit(null); onChanged() }
    } finally { setBusy(false) }
  }
  return <>
    {manage && <Space style={{ marginBottom: 12 }}>
      <Button icon={<PlusOutlined />} onClick={() => setEdit({ kind: project.property_type === 'land' ? 'zone' : 'block' })} className="add-block">Thêm block / phân khu</Button>
      <Button onClick={() => setAssigning(true)} className="assign-units">Gắn căn có sẵn</Button>
    </Space>}
    <AssignUnitsModal open={assigning} project={project} onClose={() => setAssigning(false)} onDone={() => { setAssigning(false); onChanged() }} />
    <Table<Block> size="small" rowKey="id" pagination={false} dataSource={project.blocks ?? []} locale={{ emptyText: 'Chưa có block. Nhập bảng hàng sẽ tự tạo block theo cột Block.' }}
      columns={[
        { title: 'Tên', dataIndex: 'name' },
        { title: 'Loại', dataIndex: 'kind', width: 110, render: (v) => (v === 'zone' ? 'Phân khu' : 'Block') },
        { title: 'Số tầng', dataIndex: 'floors', width: 90, align: 'right', render: (v) => v ?? '—' },
        { title: 'Số căn', dataIndex: 'units', width: 90, align: 'right' },
        { title: 'Ghi chú', dataIndex: 'note', render: (v) => v ?? '' },
        ...(manage ? [{ width: 150, render: (_: unknown, b: Block) => <Space>
          <Button size="small" onClick={() => setEdit(b)}>Sửa</Button>
          <Popconfirm title={`Xoá block ${b.name}?`} okText="Xoá" cancelText="Không" disabled={b.units > 0}
            onConfirm={async () => { if (await call(api.delete(`/re/projects/${project.id}/blocks/${b.id}`), 'Đã xoá block')) onChanged() }}>
            <Button size="small" danger disabled={b.units > 0} title={b.units > 0 ? 'Block còn căn' : undefined}>Xoá</Button>
          </Popconfirm>
        </Space> }] : []),
      ]} />
    <Modal open={!!edit} title={edit?.id ? 'Sửa block' : 'Thêm block / phân khu'} onCancel={() => setEdit(null)} onOk={save} confirmLoading={busy} okText="Lưu" cancelText="Hủy" destroyOnHidden>
      <Form form={form} layout="vertical" preserve={false} initialValues={{ name: edit?.name, kind: edit?.kind ?? 'block', floors: edit?.floors ?? undefined, note: edit?.note ?? undefined }}>
        <Space.Compact block>
          <Form.Item name="name" label="Tên" style={{ width: '45%' }} rules={[{ required: true, message: 'Nhập tên block' }]}><Input maxLength={40} placeholder="A" /></Form.Item>
          <Form.Item name="kind" label="Loại" style={{ width: '30%' }}><Select options={[{ value: 'block', label: 'Block (toà)' }, { value: 'zone', label: 'Phân khu (đất nền)' }]} /></Form.Item>
          <Form.Item name="floors" label="Số tầng" style={{ width: '25%' }} tooltip="Bảng hàng hiện đủ các tầng, kể cả tầng chưa có căn"><InputNumber min={1} max={200} style={{ width: '100%' }} /></Form.Item>
        </Space.Compact>
        <Form.Item name="note" label="Ghi chú"><Input maxLength={300} /></Form.Item>
      </Form>
    </Modal>
  </>
}

function PriceVersions({ project, manage, onChanged }: { project: Project; manage: boolean; onChanged: () => void }) {
  const list = useLoad<any[]>(`/re/projects/${project.id}/price-versions`)
  const [openId, setOpenId] = useState<string | null>(null)
  const detail = useLoad<any>(openId ? `/re/projects/${project.id}/price-versions/${openId}` : null)
  const [adjusting, setAdjusting] = useState(false)
  return <>
    <Alert type="info" showIcon style={{ marginBottom: 12 }} title="Mỗi đợt mở bán là một phiên bản giá. Căn đã cọc, đã bán giữ giá tại thời điểm cọc; căn còn và đang giữ chỗ nhận giá mới. Tạo phiên bản bằng cách nhập bảng hàng có cột giá, hoặc đổi giá theo %." />
    {manage && <Button icon={<PlusOutlined />} style={{ marginBottom: 12 }} onClick={() => setAdjusting(true)} className="adjust-prices">Đổi giá theo %</Button>}
    <Table size="small" rowKey="id" loading={list.loading} dataSource={list.data} pagination={false} locale={{ emptyText: 'Chưa có phiên bản giá' }}
      onRow={(r) => ({ onClick: () => setOpenId(r.id), style: { cursor: 'pointer' } })} className="price-versions"
      columns={[
        { title: 'Đợt giá', dataIndex: 'name' },
        { title: 'Thời gian', dataIndex: 'created_at', width: 150, render: dt },
        { title: 'Người tạo', dataIndex: 'created_by_name', width: 160, render: (v) => v ?? '—' },
        { title: 'Đổi giá', dataIndex: 'changed', width: 90, align: 'right' },
        { title: 'Giữ giá lúc cọc', dataIndex: 'skipped', width: 130, align: 'right' },
        { title: 'Ghi chú', dataIndex: 'note', render: (v) => v ?? '' },
      ]} />
    <Modal open={!!openId} onCancel={() => setOpenId(null)} footer={null} width={760} title={detail.data?.name ?? 'Phiên bản giá'} destroyOnHidden>
      <Table<any> size="small" rowKey="product_id" loading={detail.loading} dataSource={detail.data?.items} pagination={{ pageSize: 20, showSizeChanger: false }}
        columns={[
          { title: 'Mã căn', dataIndex: 'sku', width: 130 },
          { title: 'Giá cũ', dataIndex: 'old_price_vnd', align: 'right', render: vnd },
          { title: 'Giá mới', dataIndex: 'new_price_vnd', align: 'right', render: vnd },
          { title: 'Áp dụng', width: 200, render: (_, r) => (r.applied ? <Tag color="green">Đã áp</Tag> : <Tag>{r.skip_reason}</Tag>) },
        ]} />
    </Modal>
    <AdjustModal open={adjusting} project={project} onClose={() => setAdjusting(false)} onDone={() => { setAdjusting(false); void list.reload(); onChanged() }} />
  </>
}

function AdjustModal({ open, project, onClose, onDone }: { open: boolean; project: Project; onClose: () => void; onDone: () => void }) {
  const [form] = Form.useForm()
  const [busy, setBusy] = useState(false)
  const submit = async () => {
    let v: any
    try { v = await form.validateFields() } catch { return }
    setBusy(true)
    try {
      const r = await call(api.post(`/re/projects/${project.id}/price-versions`, { name: v.name, note: v.note || null, percent: v.percent, blockId: v.blockId || null, roundTo: v.roundTo ?? 1_000_000 }))
      if (r) { message.success(`Đã tạo "${r.name}": đổi giá ${r.changed} căn, ${r.skipped} căn giữ giá lúc cọc`); onDone() }
    } finally { setBusy(false) }
  }
  return <Modal open={open} title="Đổi giá theo %" onCancel={onClose} onOk={submit} confirmLoading={busy} okText="Tạo phiên bản giá" cancelText="Hủy" destroyOnHidden>
    <Form form={form} layout="vertical" preserve={false} initialValues={{ roundTo: 1_000_000 }}>
      <Form.Item name="name" label="Tên đợt giá" rules={[{ required: true, message: 'Ví dụ: Mở bán đợt 2' }]}><Input maxLength={100} placeholder="Mở bán đợt 2" /></Form.Item>
      <Space.Compact block>
        <Form.Item name="percent" label="Điều chỉnh (%)" style={{ width: '35%' }} rules={[{ required: true, message: 'Nhập %' }]} extra="Âm là giảm giá">
          <InputNumber min={-50} max={50} style={{ width: '100%' }} {...numInputProps(2)} />
        </Form.Item>
        <Form.Item name="blockId" label="Phạm vi" style={{ width: '35%' }}>
          <Select allowClear placeholder="Cả dự án" options={(project.blocks ?? []).map((b) => ({ value: b.id, label: `Block ${b.name}` }))} />
        </Form.Item>
        <Form.Item name="roundTo" label="Làm tròn tới (₫)" style={{ width: '30%' }}>
          <Select options={[1_000, 100_000, 1_000_000, 10_000_000].map((v) => ({ value: v, label: num(v) }))} />
        </Form.Item>
      </Space.Compact>
      <Form.Item name="note" label="Ghi chú"><Input maxLength={500} /></Form.Item>
    </Form>
  </Modal>
}

type Unassigned = { id: string; sku: string; name: string; floor: string | null; price_vnd: number }

/** L8: cửa hàng cũ lên gói v3, căn cũ chưa thuộc dự án: chọn nhiều căn gắn vào dự án, chọn block, tự lấy tầng từ mã căn. */
function AssignUnitsModal({ open, project, onClose, onDone }: { open: boolean; project: Project; onClose: () => void; onDone: () => void }) {
  const list = useLoad<Unassigned[]>(open ? '/re/unassigned-units' : null)
  const [selected, setSelected] = useState<string[]>([])
  const [blockId, setBlockId] = useState<string | undefined>()
  const [floorFromSku, setFloorFromSku] = useState(true)
  const [busy, setBusy] = useState(false)
  const submit = async () => {
    setBusy(true)
    try {
      const r = await call<{ assigned: number; floorsSet: number }>(api.post(`/re/projects/${project.id}/assign-units`, { productIds: selected, blockId: blockId ?? null, floorFromSku }))
      if (r) { message.success(`Đã gắn ${r.assigned} căn vào dự án${r.floorsSet ? `, điền tầng cho ${r.floorsSet} căn` : ''}`); setSelected([]); onDone() }
    } finally { setBusy(false) }
  }
  return <Modal open={open} title={`Gắn căn có sẵn vào ${project.name}`} width={760} onCancel={onClose} onOk={submit} okText={`Gắn ${selected.length} căn`}
    okButtonProps={{ disabled: !selected.length }} confirmLoading={busy} cancelText="Hủy" destroyOnHidden>
    <Alert type="info" showIcon style={{ marginBottom: 12 }} title="Căn theo dõi tồn chưa thuộc dự án nào (thường là căn nhập trước khi có dự án). Căn đã có tầng thì giữ nguyên tầng." />
    <Space style={{ marginBottom: 12 }} wrap>
      <Select allowClear placeholder="Block (tuỳ chọn)" style={{ width: 200 }} value={blockId} onChange={setBlockId} className="assign-block"
        options={(project.blocks ?? []).map((b) => ({ value: b.id, label: b.name }))} />
      <Select style={{ width: 260 }} value={floorFromSku} onChange={setFloorFromSku}
        options={[{ value: true, label: 'Lấy tầng từ mã căn (A-1203 → tầng 12)' }, { value: false, label: 'Không điền tầng' }]} />
    </Space>
    <Table<Unassigned> size="small" rowKey="id" loading={list.loading} dataSource={list.data ?? []} pagination={{ pageSize: 10, showSizeChanger: false }}
      rowSelection={{ selectedRowKeys: selected, onChange: (k) => setSelected(k as string[]) }}
      locale={{ emptyText: 'Không còn căn nào chưa thuộc dự án' }}
      columns={[
        { title: 'Mã căn', dataIndex: 'sku', width: 140 },
        { title: 'Tên', dataIndex: 'name' },
        { title: 'Tầng', dataIndex: 'floor', width: 70, render: (v) => v ?? '—' },
        { title: 'Giá', dataIndex: 'price_vnd', width: 150, align: 'right', render: (v) => vnd(v) },
      ]} />
  </Modal>
}
