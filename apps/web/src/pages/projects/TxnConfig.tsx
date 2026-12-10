import { useEffect, useState } from 'react'
import { Alert, Button, Card, Checkbox, Collapse, Input, InputNumber, Modal, Select, Space, Switch, Table, Tag, Typography, Upload } from 'antd'
import { DeleteOutlined, DownloadOutlined, PlusOutlined, UploadOutlined } from '@ant-design/icons'
import { api, call, download } from '../../api'
import { numInputProps } from '../../format'
import { useLoad } from '../../useLoad'
import { TxnDrawer, TxnTable, type TxnPhase, type TxnRow } from './txn'

/** BĐS 4: tab "Giao dịch & hợp đồng" của dự án: mốc và giấy tờ theo mốc, tiền booking và cọc, mẫu hợp đồng Word, giao dịch của dự án. */

type DocDef = { key: string; label: string; required: boolean }
type MilestoneDef = { key: string; label: string; phase: TxnPhase; unitStatus: string | null; money: 'booking' | 'deposit' | null; docs: DocDef[] }
type Cfg = { milestones: MilestoneDef[]; bookingVnd: number; depositPct: number; depositVnd: number | null; bookingRefundDays: number; queueConfirmHours: number }
type CfgResp = { custom: boolean; config: Cfg; storeDefault: Cfg; unitStatuses: { key: string; label: string; phases: string[] }[] }
type Template = { id: string; name: string; project_id: string | null; project_name: string | null; milestone: string | null; file_name: string; size_bytes: number; variables: string[]; active: boolean; updated_at: string }

const PHASES: { value: TxnPhase; label: string }[] = [
  { value: 'held', label: 'Giữ chỗ (chưa cọc)' }, { value: 'deposited', label: 'Đã cọc (giữ căn)' }, { value: 'sold', label: 'Đã bàn giao (xuất căn)' },
]

/** Bỏ dấu, ra mã chữ thường không dấu */
function slug(s: string, max = 40) {
  const k = s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, max)
  return /^[a-z]/.test(k) ? k : `m_${k}`.slice(0, max)
}

export function ProjectTxnTab({ projectId, manage }: { projectId: string; manage: boolean }) {
  const txns = useLoad<TxnRow[]>('/re/transactions', { projectId, status: 'all' })
  const [open, setOpen] = useState<string | null>(null)
  return <>
    <TxnConfigCard projectId={projectId} manage={manage} />
    <ContractTemplates projectId={projectId} manage={manage} />
    <h4 style={{ marginTop: 20 }}>Giao dịch của dự án</h4>
    <TxnTable rows={txns.data ?? []} loading={txns.loading} onOpen={setOpen} hideProject />
    <TxnDrawer id={open} onClose={() => setOpen(null)} onChanged={() => void txns.reload()} />
  </>
}

function TxnConfigCard({ projectId, manage }: { projectId: string; manage: boolean }) {
  const r = useLoad<CfgResp>(`/re/projects/${projectId}/txn-config`)
  const [cfg, setCfg] = useState<Cfg | null>(null)
  const [custom, setCustom] = useState(false)
  const [busy, setBusy] = useState(false)
  useEffect(() => { if (r.data) { setCfg(structuredClone(r.data.config)); setCustom(r.data.custom) } }, [r.data])
  if (!r.data || !cfg) return <Card loading size="small" />
  const editable = manage && custom
  const statuses = r.data.unitStatuses
  const patch = (p: Partial<Cfg>) => setCfg({ ...cfg, ...p })
  const setM = (i: number, p: Partial<MilestoneDef>) => patch({ milestones: cfg.milestones.map((m, j) => (j === i ? { ...m, ...p } : m)) })
  const moveM = (i: number, dir: -1 | 1) => {
    const list = [...cfg.milestones]; const j = i + dir
    if (j < 0 || j >= list.length) return
    [list[i], list[j]] = [list[j]!, list[i]!]
    patch({ milestones: list })
  }
  const save = async () => {
    setBusy(true)
    try {
      const body = custom ? cfg : { useDefault: true }
      if (await call(api.put(`/re/projects/${projectId}/txn-config`, body), 'Đã lưu cấu hình giao dịch')) void r.reload()
    } finally { setBusy(false) }
  }
  return <Card size="small" className="txn-config" title="Mốc giao dịch và tiền" extra={manage && <Space>
    <Switch checked={custom} onChange={(v) => { setCustom(v); if (!v) setCfg(structuredClone(r.data!.storeDefault)) }} className="txn-config-custom" />
    <span>Cấu hình riêng cho dự án</span>
    <Button type="primary" loading={busy} onClick={save} className="txn-config-save">Lưu</Button>
  </Space>}>
    {!custom && <Alert type="info" showIcon style={{ marginBottom: 12 }} title="Đang dùng mặc định của cửa hàng. Bật cấu hình riêng để đặt mốc, giấy tờ, tiền booking và cọc cho dự án này." />}
    <Alert type="warning" showIcon style={{ marginBottom: 12 }} title="Đổi mốc chỉ áp cho giao dịch tạo sau đó. Giao dịch đang chạy giữ danh sách mốc lúc tạo." />
    <Space wrap size={16} style={{ marginBottom: 16 }}>
      <span>Tiền booking (₫) <InputNumber disabled={!editable} min={0} value={cfg.bookingVnd} onChange={(v) => patch({ bookingVnd: v ?? 0 })} style={{ width: 170 }} {...numInputProps(0)} className="txn-config-booking" /></span>
      <span>Cọc theo % giá <InputNumber disabled={!editable} min={0} max={100} value={cfg.depositPct} onChange={(v) => patch({ depositPct: v ?? 0 })} style={{ width: 90 }} /></span>
      <span>hoặc số tiền cọc cố định (₫) <InputNumber disabled={!editable} min={0} value={cfg.depositVnd} onChange={(v) => patch({ depositVnd: v ?? null })} placeholder="theo %" style={{ width: 170 }} {...numInputProps(0)} /></span>
      <span>Hoàn booking nếu chưa cọc trong <InputNumber disabled={!editable} min={0} max={90} value={cfg.bookingRefundDays} onChange={(v) => patch({ bookingRefundDays: v ?? 0 })} style={{ width: 70 }} /> ngày</span>
      <span>Ráp căn: xác nhận trong <InputNumber disabled={!editable} min={1} max={72} value={cfg.queueConfirmHours} onChange={(v) => patch({ queueConfirmHours: v ?? 2 })} style={{ width: 70 }} /> giờ</span>
    </Space>
    <Collapse size="small" className="txn-config-milestones" items={cfg.milestones.map((m, i) => ({
      key: String(i),
      label: <Space><b>{i + 1}. {m.label}</b><Tag>{PHASES.find((p) => p.value === m.phase)?.label}</Tag>{m.money && <Tag color="gold">Thu {m.money === 'booking' ? 'booking' : 'cọc'}</Tag>}
        {m.docs.length > 0 && <Tag>{m.docs.filter((x) => x.required).length}/{m.docs.length} giấy tờ bắt buộc</Tag>}</Space>,
      extra: editable && <Space size={4} onClick={(e) => e.stopPropagation()}>
        <Button size="small" onClick={() => moveM(i, -1)} disabled={i === 0}>Lên</Button>
        <Button size="small" onClick={() => moveM(i, 1)} disabled={i === cfg.milestones.length - 1}>Xuống</Button>
        <Button size="small" danger icon={<DeleteOutlined />} disabled={cfg.milestones.length <= 2} onClick={() => patch({ milestones: cfg.milestones.filter((_, j) => j !== i) })} aria-label="Xoá mốc" />
      </Space>,
      children: <>
        <Space wrap style={{ marginBottom: 8 }}>
          <span>Tên <Input disabled={!editable} value={m.label} onChange={(e) => setM(i, { label: e.target.value })} style={{ width: 200 }} maxLength={60} /></span>
          <span>Mã <Typography.Text code>{m.key}</Typography.Text></span>
          <span>Pha <Select disabled={!editable} value={m.phase} onChange={(v) => setM(i, { phase: v })} options={PHASES} style={{ width: 190 }} /></span>
          <span>Trạng thái căn <Select disabled={!editable} allowClear value={m.unitStatus} onChange={(v) => setM(i, { unitStatus: v ?? null })} style={{ width: 170 }} placeholder="Theo pha"
            options={statuses.filter((s) => s.phases.includes(m.phase)).map((s) => ({ value: s.key, label: s.label }))} /></span>
          <span>Thu tiền <Select disabled={!editable} value={m.money ?? ''} onChange={(v) => setM(i, { money: (v || null) as MilestoneDef['money'] })} style={{ width: 130 }}
            options={[{ value: '', label: 'Không' }, { value: 'booking', label: 'Booking' }, { value: 'deposit', label: 'Cọc' }]} /></span>
        </Space>
        <Table<DocDef> size="small" rowKey={(_, j) => String(j)} pagination={false} dataSource={m.docs} locale={{ emptyText: 'Mốc này không cần giấy tờ' }}
          columns={[
            { title: 'Giấy tờ cần có trước khi sang mốc', render: (_, x, j) => <Input disabled={!editable} value={x.label} maxLength={120}
              onChange={(e) => setM(i, { docs: m.docs.map((y, k) => (k === j ? { ...y, label: e.target.value } : y)) })} /> },
            { title: 'Bắt buộc', width: 90, render: (_, x, j) => <Checkbox disabled={!editable} checked={x.required} onChange={(e) => setM(i, { docs: m.docs.map((y, k) => (k === j ? { ...y, required: e.target.checked } : y)) })} /> },
            { title: '', width: 50, render: (_, __, j) => editable && <Button size="small" type="text" danger icon={<DeleteOutlined />} onClick={() => setM(i, { docs: m.docs.filter((_, k) => k !== j) })} aria-label="Xoá giấy tờ" /> },
          ]} />
        {editable && <AddDoc onAdd={(label) => {
          const base = slug(label); let key = base; let n = 2
          while (m.docs.some((x) => x.key === key)) key = `${base.slice(0, 36)}_${n++}`
          setM(i, { docs: [...m.docs, { key, label, required: true }] })
        }} />}
      </>,
    }))} />
    {editable && <AddMilestone onAdd={(label) => {
      const base = slug(label); let key = base; let n = 2
      while (cfg.milestones.some((x) => x.key === key)) key = `${base.slice(0, 36)}_${n++}`
      const last = cfg.milestones[cfg.milestones.length - 1]
      patch({ milestones: [...cfg.milestones, { key, label, phase: last?.phase ?? 'deposited', unitStatus: null, money: null, docs: [] }] })
    }} />}
    <div style={{ marginTop: 8, fontSize: 12, color: 'var(--muted)' }}>Pha các mốc không được đi lùi. Phải có ít nhất một mốc pha "Đã cọc". Mốc thu tiền chỉ qua được khi đã thu đủ; quản lý cho qua được kèm lý do.</div>
  </Card>
}

function AddDoc({ onAdd }: { onAdd: (label: string) => void }) {
  const [v, setV] = useState('')
  return <Space.Compact style={{ marginTop: 8 }}>
    <Input value={v} onChange={(e) => setV(e.target.value)} placeholder="Tên giấy tờ, ví dụ: Giấy xác nhận tình trạng hôn nhân" style={{ width: 360 }} className="txn-config-doc-input" />
    <Button icon={<PlusOutlined />} disabled={!v.trim()} onClick={() => { onAdd(v.trim()); setV('') }} className="txn-config-add-doc">Thêm giấy tờ</Button>
  </Space.Compact>
}

function AddMilestone({ onAdd }: { onAdd: (label: string) => void }) {
  const [v, setV] = useState('')
  return <Space.Compact style={{ marginTop: 12 }}>
    <Input value={v} onChange={(e) => setV(e.target.value)} placeholder="Tên mốc mới" style={{ width: 260 }} maxLength={60} />
    <Button icon={<PlusOutlined />} disabled={!v.trim()} onClick={() => { onAdd(v.trim()); setV('') }}>Thêm mốc</Button>
  </Space.Compact>
}

function ContractTemplates({ projectId, manage }: { projectId: string; manage: boolean }) {
  const r = useLoad<{ templates: Template[]; variables: { key: string; label: string; example: string }[] }>('/re/contract-templates', { projectId })
  const cfg = useLoad<CfgResp>(`/re/projects/${projectId}/txn-config`)
  const [uploading, setUploading] = useState(false)
  const [name, setName] = useState('')
  const [milestone, setMilestone] = useState<string>()
  const [file, setFile] = useState<File | null>(null)
  const [busy, setBusy] = useState(false)
  const [vars, setVars] = useState(false)
  const milestones = cfg.data?.config.milestones ?? []
  const upload = async () => {
    if (!file) return
    const fd = new FormData()
    fd.append('file', file); fd.append('name', name.trim()); fd.append('projectId', projectId)
    if (milestone) fd.append('milestone', milestone)
    setBusy(true)
    try {
      if (await call(api.post('/re/contract-templates', fd), 'Đã lưu mẫu hợp đồng')) { setUploading(false); setName(''); setFile(null); setMilestone(undefined); void r.reload() }
    } finally { setBusy(false) }
  }
  const update = async (t: Template, p: Partial<{ active: boolean }>) => {
    if (await call(api.put(`/re/contract-templates/${t.id}`, { name: t.name, projectId: t.project_id, milestone: t.milestone, ...p }), 'Đã lưu')) void r.reload()
  }
  return <Card size="small" style={{ marginTop: 16 }} title="Mẫu hợp đồng (Word)" className="contract-templates" extra={<Space>
    <Button icon={<DownloadOutlined />} onClick={() => void download('/re/contract-templates/sample', {}, 'mau-vi-du-bien-hop-dong.docx')}>Tệp ví dụ</Button>
    <Button onClick={() => setVars(true)} className="open-contract-vars">Danh sách biến</Button>
    {manage && <Button type="primary" icon={<UploadOutlined />} onClick={() => setUploading(true)} className="open-template-upload">Tải mẫu</Button>}
  </Space>}>
    <Typography.Paragraph type="secondary" style={{ marginBottom: 8 }}>
      Soạn hợp đồng bằng Word, đặt biến dạng {'{{nguoi_mua.ho_ten}}'}, {'{{can.ma}}'}, {'{{gia.tong_bang_chu}}'}. Hệ thống điền dữ liệu giao dịch và xuất Word hoặc PDF. Tệp ví dụ chỉ minh hoạ cách đặt biến, không phải văn bản pháp lý.
    </Typography.Paragraph>
    <Table<Template> size="small" rowKey="id" pagination={false} dataSource={r.data?.templates ?? []} loading={r.loading} className="contract-template-table"
      locale={{ emptyText: 'Chưa có mẫu' }}
      columns={[
        { title: 'Tên mẫu', dataIndex: 'name' },
        { title: 'Phạm vi', width: 150, render: (_, t) => (t.project_id ? t.project_name : <Tag>Mọi dự án</Tag>) },
        { title: 'Dùng ở mốc', dataIndex: 'milestone', width: 140, render: (v) => milestones.find((m) => m.key === v)?.label ?? v ?? 'Mọi mốc' },
        { title: 'Tệp', dataIndex: 'file_name', width: 220 },
        { title: 'Số biến', width: 80, render: (_, t) => t.variables?.length ?? 0 },
        { title: 'Đang dùng', width: 100, render: (_, t) => <Switch size="small" checked={t.active} disabled={!manage} onChange={(v) => void update(t, { active: v })} /> },
      ]} />
    <Modal open={uploading} title="Tải mẫu hợp đồng Word" onCancel={() => setUploading(false)} onOk={upload} confirmLoading={busy} okText="Lưu mẫu" cancelText="Huỷ"
      okButtonProps={{ disabled: !file || !name.trim() }} destroyOnHidden className="template-upload-modal">
      <Space orientation="vertical" style={{ width: '100%' }}>
        <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Tên mẫu, ví dụ: Hợp đồng đặt cọc" maxLength={120} className="template-name" />
        <Select allowClear value={milestone} onChange={setMilestone} placeholder="Dùng ở mốc (không chọn: mọi mốc)" style={{ width: '100%' }}
          options={milestones.map((m) => ({ value: m.key, label: m.label }))} />
        <Upload accept=".docx" maxCount={1} beforeUpload={(f) => { setFile(f); if (!name.trim()) setName(f.name.replace(/\.docx$/i, '')); return false }} onRemove={() => setFile(null)}
          fileList={file ? [{ uid: '1', name: file.name, status: 'done' }] : []}>
          <Button icon={<UploadOutlined />} className="template-file">Chọn tệp .docx</Button>
        </Upload>
        <Alert type="info" showIcon title="Biến viết sai tên sẽ được báo ngay khi tải lên để sửa trong Word." />
      </Space>
    </Modal>
    <Modal open={vars} title="Biến dùng trong mẫu hợp đồng" onCancel={() => setVars(false)} footer={null} width={760}>
      <Table size="small" rowKey="key" pagination={false} scroll={{ y: 480 }} dataSource={r.data?.variables ?? []}
        columns={[
          { title: 'Biến', dataIndex: 'key', width: 250, render: (v: string) => <Typography.Text code copyable={{ text: v.startsWith('#') ? v : `{{${v}}}` }}>{v.startsWith('#') ? v : `{{${v}}}`}</Typography.Text> },
          { title: 'Ý nghĩa', dataIndex: 'label' },
          { title: 'Ví dụ', dataIndex: 'example', width: 200 },
        ]} />
    </Modal>
  </Card>
}

