import { useEffect, useState } from 'react'
import { Alert, Button, Card, Form, Input, InputNumber, Popconfirm, Select, Skeleton, Space, Switch, Table, Tabs, Tag, Typography } from 'antd'
import { ArrowDownOutlined, ArrowUpOutlined, DeleteOutlined, PlusOutlined } from '@ant-design/icons'
import { api, API_URL, call } from '../../api'
import { useAuth } from '../../auth'
import { PageTitle } from '../../components/common'
import { numInputProps } from '../../format'
import { useLoad } from '../../useLoad'
import { resetUnitDecimals } from '../../quantity'
import { FormDrawer } from '../../templates'
import { LEAD_SOURCES, sourceLabel, type SalesPickers } from '../sales/LeadDrawer'

type WebForm = { id: string; name: string; source: string; token?: string; active: boolean }
type Settings = {
  features: { deals: boolean; quickOrder: boolean; webForms: boolean }
  firstContact: { enabled: boolean; minutes: number; businessHoursOnly: boolean; remindOwner: boolean; remindLeader: boolean; remindManagers: boolean; reassign: boolean; reassignAfterMinutes: number }
  scoring: Record<string, any> & { hot: number; warm: number; sources: Record<string, number> }
  deals: { maxDiscountPct: number }
  reopenWithinDays: number
  forms: WebForm[]
}
type Rule = { id: string; name: string; position: number; active: boolean; sources: string[]; branch_id: string | null; branch_name: string | null; min_score: number | null; mode: 'round_robin' | 'least_loaded' | 'user'; team_id: string | null; team_name: string | null; user_id: string | null; user_name: string | null }
type Reason = { id: string; kind: 'lead_disqualified' | 'deal_lost' | 'order_cancelled'; label: string; needs_note: boolean; position: number; active: boolean }

const MODE_LABEL = { round_robin: 'Xoay vòng trong nhóm', least_loaded: 'Người ít lead đang mở nhất', user: 'Giao cho một người' }
const num0 = numInputProps(0)

/** Cài đặt bán hàng (M3): bật tắt tính năng theo cửa hàng, luồng liên hệ đầu, chấm điểm, quy tắc giao lead, lý do, form web. */
export default function SalesSettings() {
  return (
    <>
      <PageTitle title="Cài đặt bán hàng" sub="Mỗi cửa hàng tự bật tắt bước bán hàng và chỉnh luồng xử lý lead cho phù hợp ngành hàng" />
      <Tabs items={[
        { key: 'general', label: 'Tính năng và liên hệ đầu', children: <GeneralTab /> },
        { key: 'pipelines', label: 'Pipeline', children: <PipelinesTab /> },
        { key: 'rules', label: 'Giao lead', children: <RulesTab /> },
        { key: 'reasons', label: 'Lý do', children: <ReasonsTab /> },
        { key: 'forms', label: 'Form web', children: <FormsTab /> },
        { key: 'commerce', label: 'Sản phẩm & kho', children: <CommerceTab /> },
      ]} />
    </>
  )
}

function GeneralTab() {
  const { data, error, reload } = useLoad<Settings>('/sales/settings', undefined, 15_000)
  const [form] = Form.useForm()
  const [saving, setSaving] = useState(false)
  useEffect(() => {
    if (!data) return
    form.setFieldsValue({ ...data, scoring: { ...data.scoring, sources: undefined }, sources: Object.entries(data.scoring.sources).map(([source, points]) => ({ source, points })) })
  }, [data]) // eslint-disable-line react-hooks/exhaustive-deps
  const save = async () => {
    const v = await form.validateFields()
    const sources = Object.fromEntries((v.sources ?? []).filter((x: any) => x?.source).map((x: any) => [x.source, x.points ?? 0]))
    setSaving(true)
    try {
      const r = await call(api.patch('/sales/settings', { features: v.features, firstContact: v.firstContact, scoring: { ...v.scoring, sources }, deals: v.deals, reopenWithinDays: v.reopenWithinDays }), 'Đã lưu cài đặt bán hàng')
      if (r) void reload()
    } finally { setSaving(false) }
  }
  const sw = (name: string[], label: string, extra?: string) => (
    <Space align="start" style={{ display: 'flex', marginBottom: 8 }}>
      <Form.Item name={name} valuePropName="checked" noStyle><Switch size="small" aria-label={label} /></Form.Item>
      <div><div>{label}</div>{extra && <div style={{ fontSize: 12, color: 'var(--muted)' }}>{extra}</div>}</div>
    </Space>
  )
  const n = (name: string[], label: string, props: Record<string, unknown> = {}) => (
    <Form.Item name={name} label={label} style={{ width: 200 }} rules={[{ required: true, message: 'Nhập số' }]}><InputNumber min={0} style={{ width: '100%' }} {...props} /></Form.Item>
  )
  if (!data) {
    return error
      ? <Alert type="error" showIcon title={error} action={<Button size="small" onClick={() => { void reload() }}>Thử lại</Button>} />
      : <Skeleton active />
  }

  return (
    <Form form={form} layout="vertical" style={{ maxWidth: 820 }}>
      <Card size="small" title="Tính năng" style={{ marginBottom: 16 }}>
        {sw(['features', 'deals'], 'Bước cơ hội (pipeline)', 'Lead đủ điều kiện được chuyển thành cơ hội và theo dõi trên Kanban. Tắt nếu cửa hàng chỉ chốt đơn nhanh. Thay đổi có hiệu lực sau khi bấm Lưu cài đặt.')}
        {sw(['features', 'quickOrder'], 'Tạo đơn ngay từ lead', 'Phù hợp bán lẻ: khách hỏi xong chốt luôn, không qua bước cơ hội.')}
        {sw(['features', 'webForms'], 'Nhận lead từ form web', 'Nhúng form trên website hoặc landing page của cửa hàng.')}
        <Form.Item name={['deals', 'maxDiscountPct']} label="Chiết khấu tối đa nhân viên được cho (%), trên cơ hội, đơn hàng, báo giá" style={{ width: 420, marginTop: 8, marginBottom: 0 }}
          extra="Quản lý có quyền cài đặt không bị giới hạn" rules={[{ required: true, message: 'Nhập số' }]}>
          <InputNumber min={0} max={100} style={{ width: 120 }} />
        </Form.Item>
      </Card>
      <Card size="small" title="Liên hệ đầu tiên" style={{ marginBottom: 16 }}>
        {sw(['firstContact', 'enabled'], 'Đếm hạn liên hệ đầu', 'Khi lead được giao, người phụ trách phải liên hệ khách trong thời hạn dưới đây.')}
        <Space wrap size={16}>
          {n(['firstContact', 'minutes'], 'Hạn liên hệ (phút)', { min: 1, max: 10080 })}
          {n(['firstContact', 'reassignAfterMinutes'], 'Giao lại sau (phút)', { min: 1, max: 20160 })}
        </Space>
        {sw(['firstContact', 'businessHoursOnly'], 'Chỉ tính trong giờ làm việc', 'Lead đến ngoài giờ thì hạn tính từ lúc mở cửa (giờ làm việc ở Thông tin cửa hàng).')}
        {sw(['firstContact', 'remindOwner'], 'Quá hạn: nhắc người phụ trách')}
        {sw(['firstContact', 'remindLeader'], 'Quá hạn: nhắc trưởng nhóm')}
        {sw(['firstContact', 'remindManagers'], 'Quá hạn: nhắc quản lý cửa hàng')}
        {sw(['firstContact', 'reassign'], 'Vẫn chưa liên hệ thì tự giao lại', 'Giao cho người khác theo quy tắc giao lead, một lần.')}
        <Form.Item name="reopenWithinDays" label="Khách hỏi lại trong (ngày) thì mở lại lead không phù hợp cũ" style={{ width: 420, marginTop: 8 }} rules={[{ required: true }]}>
          <InputNumber min={0} max={365} style={{ width: 120 }} />
        </Form.Item>
      </Card>
      <Card size="small" title="Chấm điểm lead" style={{ marginBottom: 16 }}>
        <Typography.Paragraph type="secondary" style={{ marginTop: 0 }}>Điểm từ 0 đến 100, cộng theo các tiêu chí dưới đây. Mỗi lead hiện lý do được cộng điểm.</Typography.Paragraph>
        <Space wrap size={16}>
          {n(['scoring', 'hot'], 'Nóng từ điểm', { min: 1, max: 100 })}
          {n(['scoring', 'warm'], 'Ấm từ điểm', { min: 0, max: 99 })}
          {n(['scoring', 'phone'], 'Có số điện thoại', { max: 50 })}
          {n(['scoring', 'email'], 'Có email', { max: 50 })}
          {n(['scoring', 'need'], 'Có ghi nhu cầu', { max: 50 })}
          {n(['scoring', 'engaged'], 'Khách đã mua hoặc nhắn tin', { max: 50 })}
          {n(['scoring', 'valueHighVnd'], 'Giá trị cao từ (₫)', num0)}
          {n(['scoring', 'valueHigh'], 'Điểm giá trị cao', { max: 50 })}
          {n(['scoring', 'valueMidVnd'], 'Giá trị vừa từ (₫)', num0)}
          {n(['scoring', 'valueMid'], 'Điểm giá trị vừa', { max: 50 })}
          {n(['scoring', 'repeatEach'], 'Mỗi lần hỏi lại', { max: 50 })}
          {n(['scoring', 'repeatMax'], 'Tối đa cho hỏi lại', { max: 50 })}
        </Space>
        <Typography.Text strong>Điểm theo nguồn</Typography.Text>
        <Form.List name="sources">
          {(fields, { add, remove }) => (<>
            {fields.map((f) => (
              <Space key={f.key} align="baseline" style={{ display: 'flex' }}>
                <Form.Item name={[f.name, 'source']} style={{ width: 200, marginBottom: 8 }}><Select showSearch options={LEAD_SOURCES} /></Form.Item>
                <Form.Item name={[f.name, 'points']} style={{ width: 100, marginBottom: 8 }}><InputNumber min={0} max={50} /></Form.Item>
                <Button size="small" type="text" danger onClick={() => remove(f.name)}>Xóa</Button>
              </Space>
            ))}
            <Button size="small" icon={<PlusOutlined />} onClick={() => add({ points: 10 })}>Thêm nguồn</Button>
          </>)}
        </Form.List>
      </Card>
      <Button type="primary" onClick={save} loading={saving}>Lưu cài đặt</Button>
    </Form>
  )
}

type StageRow = { id: string; name: string; position: number; probability: number; rot_days: number | null; kind: 'open' | 'won' | 'lost'; deal_count: number }
type PipelineRow = { id: string; name: string; active: boolean; maxPipelines: number | null; stages: StageRow[] }
const KIND_LABEL = { open: 'Đang xử lý', won: 'Thắng', lost: 'Thua' }
const NEW_PIPELINE = { active: true, stages: [
  { name: 'Mới', probability: 10, kind: 'open', rotDays: 7 }, { name: 'Đã tư vấn', probability: 30, kind: 'open', rotDays: 7 },
  { name: 'Thắng', probability: 100, kind: 'won' }, { name: 'Thua', probability: 0, kind: 'lost' },
] }

/** LP-07: nhiều pipeline, giai đoạn có xác suất và số ngày nằm yên tối đa. */
function PipelinesTab() {
  const { data, reload } = useLoad<PipelineRow[]>('/pipelines', { all: 'true' })
  const [edit, setEdit] = useState<any | null>(null)
  const rows = data ?? []
  const limit = rows[0]?.maxPipelines ?? null
  const activeCount = rows.filter((p) => p.active).length
  return (
    <div style={{ maxWidth: 900 }}>
      <Space style={{ marginBottom: 12 }}>
        <Button type="primary" icon={<PlusOutlined />} disabled={limit != null && activeCount >= limit} onClick={() => setEdit({ ...NEW_PIPELINE, name: '' })}>Thêm pipeline</Button>
        {limit != null && <Typography.Text type="secondary">Gói hiện tại: {activeCount}/{limit} pipeline đang dùng</Typography.Text>}
      </Space>
      {rows.map((p) => (
        <Card key={p.id} size="small" style={{ marginBottom: 12, opacity: p.active ? 1 : 0.6 }} className="pipeline-card"
          title={<Space>{p.name}{!p.active && <Tag>Đã ẩn</Tag>}</Space>}
          extra={<Space>
            <Button size="small" onClick={() => setEdit({ id: p.id, name: p.name, active: p.active, stages: p.stages.map((s) => ({ id: s.id, name: s.name, probability: s.probability, rotDays: s.rot_days ?? undefined, kind: s.kind, dealCount: s.deal_count })) })}>Sửa</Button>
            {p.stages.every((s) => !s.deal_count) && <Popconfirm title="Xóa pipeline này?" okText="Xóa" cancelText="Hủy" onConfirm={async () => { if (await call(api.delete(`/pipelines/${p.id}`), 'Đã xóa pipeline')) void reload() }}>
              <Button size="small" type="text" danger>Xóa</Button>
            </Popconfirm>}
          </Space>}>
          <Space wrap>
            {p.stages.map((s) => <Tag key={s.id} color={s.kind === 'won' ? 'success' : s.kind === 'lost' ? 'default' : 'processing'}>
              {s.name}{s.kind === 'open' ? ` ${s.probability}%` : ''}{s.rot_days ? ` · ${s.rot_days} ngày` : ''}{s.deal_count ? ` (${s.deal_count})` : ''}
            </Tag>)}
          </Space>
        </Card>
      ))}
      <FormDrawer title={edit?.id ? 'Sửa pipeline' : 'Thêm pipeline'} open={!!edit} onClose={() => setEdit(null)} initialValues={edit ?? {}} width={640}
        onSubmit={async (v: any) => {
          const body = { name: v.name, active: v.active ?? true, stages: (v.stages ?? []).map((s: any) => ({ id: s.id, name: s.name, probability: s.kind === 'open' ? s.probability ?? 0 : s.kind === 'won' ? 100 : 0, rotDays: s.kind === 'open' ? s.rotDays ?? null : null, kind: s.kind })) }
          if (edit?.id) await api.put(`/pipelines/${edit.id}`, body)
          else await api.post('/pipelines', body)
          void reload()
        }}>
        <Form.Item name="name" label="Tên pipeline" rules={[{ required: true, min: 2, message: 'Nhập tên từ 2 ký tự' }]}><Input maxLength={80} placeholder="Dự án B2B" /></Form.Item>
        <Form.Item name="active" label="Đang dùng" valuePropName="checked" extra="Ẩn pipeline thì không tạo cơ hội mới vào đó được; cơ hội cũ vẫn giữ"><Switch /></Form.Item>
        <Typography.Paragraph type="secondary">Giai đoạn theo thứ tự. Cần đúng một giai đoạn Thắng và một Thua (luôn xếp cuối). "Nằm yên" là số ngày tối đa ở giai đoạn trước khi thẻ tô vàng.</Typography.Paragraph>
        <Form.List name="stages">
          {(fields, { add, remove, move }) => (<>
            {fields.map((f, i) => (
              <Space key={f.key} align="baseline" wrap style={{ display: 'flex' }} className="pipeline-stage-row">
                <Form.Item name={[f.name, 'id']} hidden><Input /></Form.Item>
                <Form.Item name={[f.name, 'name']} style={{ width: 170, marginBottom: 8 }} rules={[{ required: true, message: 'Nhập tên' }]}><Input placeholder="Tên giai đoạn" maxLength={60} /></Form.Item>
                <Form.Item name={[f.name, 'kind']} style={{ width: 120, marginBottom: 8 }}><Select options={Object.entries(KIND_LABEL).map(([value, label]) => ({ value, label }))} /></Form.Item>
                <Form.Item noStyle shouldUpdate>
                  {({ getFieldValue }) => getFieldValue(['stages', f.name, 'kind']) === 'open' && <>
                    <Form.Item name={[f.name, 'probability']} style={{ width: 90, marginBottom: 8 }} rules={[{ required: true, message: '%' }]}><InputNumber min={0} max={100} suffix="%" placeholder="%" /></Form.Item>
                    <Form.Item name={[f.name, 'rotDays']} style={{ width: 110, marginBottom: 8 }}><InputNumber min={1} max={365} suffix="ngày" placeholder="Nằm yên" /></Form.Item>
                  </>}
                </Form.Item>
                <Button size="small" type="text" icon={<ArrowUpOutlined />} disabled={i === 0} onClick={() => move(i, i - 1)} aria-label="Lên" />
                <Button size="small" type="text" icon={<ArrowDownOutlined />} disabled={i === fields.length - 1} onClick={() => move(i, i + 1)} aria-label="Xuống" />
                <Form.Item noStyle shouldUpdate>
                  {({ getFieldValue }) => getFieldValue(['stages', f.name, 'dealCount'])
                    ? <Typography.Text type="secondary" style={{ fontSize: 12 }}>{getFieldValue(['stages', f.name, 'dealCount'])} cơ hội</Typography.Text>
                    : <Button size="small" type="text" danger onClick={() => remove(f.name)}>Xóa</Button>}
                </Form.Item>
              </Space>
            ))}
            <Button size="small" icon={<PlusOutlined />} onClick={() => add({ kind: 'open', probability: 50 }, Math.max(0, fields.length - 2))}>Thêm giai đoạn</Button>
          </>)}
        </Form.List>
      </FormDrawer>
    </div>
  )
}

function RulesTab() {
  const { data, reload } = useLoad<Rule[]>('/sales/assignment-rules')
  const pickers = useLoad<SalesPickers>('/sales/pickers')
  const [edit, setEdit] = useState<Partial<Rule> | null>(null)
  const rules = data ?? []
  const toBody = (r: Partial<Rule>, extra: Record<string, unknown> = {}) => ({
    name: r.name, active: r.active ?? true, sources: r.sources ?? [], branchId: r.branch_id ?? null, minScore: r.min_score ?? null, mode: r.mode, teamId: r.team_id ?? null, userId: r.user_id ?? null, position: r.position, ...extra,
  })
  const move = async (i: number, d: -1 | 1) => {
    const a = rules[i]!, b = rules[i + d]!
    await call(api.put(`/sales/assignment-rules/${a.id}`, toBody(a, { position: b.position === a.position ? b.position + d : b.position })))
    await call(api.put(`/sales/assignment-rules/${b.id}`, toBody(b, { position: a.position })))
    void reload()
  }
  return (
    <>
      <Alert type="info" showIcon style={{ marginBottom: 12, maxWidth: 820 }} title="Thứ tự giao lead: người được chỉ định khi tạo, rồi người phụ trách khách, rồi quy tắc đầu tiên khớp từ trên xuống. Không khớp quy tắc nào thì báo quản lý." />
      <Space style={{ marginBottom: 12 }}><Button type="primary" icon={<PlusOutlined />} onClick={() => setEdit({ mode: 'round_robin', active: true, sources: [] })}>Thêm quy tắc</Button></Space>
      <Table<Rule> size="small" rowKey="id" pagination={false} dataSource={rules} columns={[
        { title: 'Thứ tự', width: 90, render: (_, r, i) => <Space size={0}>
          <Button size="small" type="text" icon={<ArrowUpOutlined />} disabled={i === 0} onClick={() => move(i, -1)} aria-label="Lên" />
          <Button size="small" type="text" icon={<ArrowDownOutlined />} disabled={i === rules.length - 1} onClick={() => move(i, 1)} aria-label="Xuống" />
        </Space> },
        { title: 'Tên', dataIndex: 'name', render: (v, r) => <a onClick={() => setEdit(r)}>{v}</a> },
        { title: 'Điều kiện', render: (_, r) => <>
          {r.sources.length ? r.sources.map((s) => <Tag key={s}>{sourceLabel(s)}</Tag>) : <Tag>Mọi nguồn</Tag>}
          {r.branch_name && <Tag color="geekblue">{r.branch_name}</Tag>}
          {r.min_score != null && <Tag color="orange">Điểm từ {r.min_score}</Tag>}
        </> },
        { title: 'Giao cho', render: (_, r) => r.mode === 'user' ? r.user_name : `${MODE_LABEL[r.mode]}: ${r.team_name ?? '—'}` },
        { title: 'Bật', dataIndex: 'active', width: 70, render: (v) => v ? <Tag color="success">Bật</Tag> : <Tag>Tắt</Tag> },
        { title: '', width: 70, render: (_, r) => <Popconfirm title="Xóa quy tắc này?" okText="Xóa" cancelText="Hủy" onConfirm={async () => { if (await call(api.delete(`/sales/assignment-rules/${r.id}`), 'Đã xóa')) void reload() }}><Button size="small" type="text" danger>Xóa</Button></Popconfirm> },
      ]} />
      <FormDrawer title={edit?.id ? 'Sửa quy tắc giao lead' : 'Thêm quy tắc giao lead'} open={!!edit} onClose={() => setEdit(null)}
        initialValues={edit ?? {}} fieldMap={{ teamId: 'team_id', userId: 'user_id', minScore: 'min_score', branchId: 'branch_id' }}
        onSubmit={async (v: any) => {
          const body = toBody({ ...edit, ...v })
          if (edit?.id) await api.put(`/sales/assignment-rules/${edit.id}`, body)
          else await api.post('/sales/assignment-rules', { ...body, position: undefined })
          void reload()
        }}>
        <Form.Item name="name" label="Tên quy tắc" rules={[{ required: true, min: 2, message: 'Nhập tên từ 2 ký tự' }]}><Input maxLength={100} placeholder="Lead từ Zalo cho nhóm online" /></Form.Item>
        <Form.Item name="sources" label="Nguồn" extra="Để trống: mọi nguồn"><Select mode="tags" options={LEAD_SOURCES} /></Form.Item>
        <Form.Item name="branch_id" label="Chi nhánh" extra="Để trống: mọi chi nhánh"><Select allowClear options={(pickers.data?.branches ?? []).map((b) => ({ value: b.id, label: b.name }))} /></Form.Item>
        <Form.Item name="min_score" label="Chỉ lead có điểm từ"><InputNumber min={0} max={100} /></Form.Item>
        <Form.Item name="mode" label="Cách giao" rules={[{ required: true }]}><Select options={Object.entries(MODE_LABEL).map(([value, label]) => ({ value, label }))} /></Form.Item>
        <Form.Item noStyle shouldUpdate={(a, b) => a.mode !== b.mode}>
          {({ getFieldValue }) => getFieldValue('mode') === 'user'
            ? <Form.Item name="user_id" label="Người nhận" rules={[{ required: true, message: 'Chọn người nhận' }]}><Select showSearch optionFilterProp="label" options={(pickers.data?.users ?? []).map((u) => ({ value: u.id, label: u.full_name }))} /></Form.Item>
            : <Form.Item name="team_id" label="Nhóm" rules={[{ required: true, message: 'Chọn nhóm' }]}><Select options={(pickers.data?.teams ?? []).map((t) => ({ value: t.id, label: t.name }))} /></Form.Item>}
        </Form.Item>
        <Form.Item name="active" label="Đang dùng" valuePropName="checked"><Switch /></Form.Item>
      </FormDrawer>
    </>
  )
}

function ReasonsTab() {
  const { data, reload } = useLoad<Reason[]>('/sales/reasons', { all: 'true' })
  const [edit, setEdit] = useState<Partial<Reason> | null>(null)
  const block = (kind: Reason['kind'], title: string) => (
    <Card size="small" title={title} style={{ marginBottom: 16, maxWidth: 820 }}
      extra={<Button size="small" icon={<PlusOutlined />} onClick={() => setEdit({ kind, needs_note: false, active: true })}>Thêm lý do</Button>}>
      {(data ?? []).filter((r) => r.kind === kind).map((r) => (
        <div key={r.id} className="lead-reason-row">
          <a onClick={() => setEdit(r)} style={{ opacity: r.active ? 1 : 0.5 }}>{r.label}</a>
          <Space size={4}>{r.needs_note && <Tag>Cần ghi chú</Tag>}{!r.active && <Tag>Đã ẩn</Tag>}</Space>
        </div>
      ))}
    </Card>
  )
  return (
    <>
      {block('lead_disqualified', 'Lý do lead không phù hợp')}
      {block('deal_lost', 'Lý do mất cơ hội')}
      {block('order_cancelled', 'Lý do hủy đơn')}
      <FormDrawer title={edit?.id ? 'Sửa lý do' : 'Thêm lý do'} open={!!edit} onClose={() => setEdit(null)} initialValues={edit ?? {}}
        fieldMap={{ needsNote: 'needs_note' }}
        onSubmit={async (v: any) => {
          const body = { kind: edit!.kind, label: v.label, needsNote: !!v.needs_note, active: v.active ?? true }
          if (edit?.id) await api.put(`/sales/reasons/${edit.id}`, { ...body, position: edit.position })
          else await api.post('/sales/reasons', body)
          void reload()
        }}>
        <Form.Item name="label" label="Lý do" rules={[{ required: true, min: 2, message: 'Nhập lý do từ 2 ký tự' }]}><Input maxLength={100} /></Form.Item>
        <Form.Item name="needs_note" label="Bắt ghi chú thêm" valuePropName="checked"><Switch /></Form.Item>
        <Form.Item name="active" label="Đang dùng" valuePropName="checked" extra="Ẩn lý do không xóa dữ liệu cũ đã chọn lý do này"><Switch /></Form.Item>
      </FormDrawer>
    </>
  )
}

type Commerce = { allowNegativeStock: boolean; pricesIncludeVat: boolean; lowStockThreshold: number; quoteValidDays: number; debtReminderDays: number; quoteFollowUpDays: number; quoteTerms: string; storeAddress: string; storePhone: string; taxCode: string; quantityDecimals: Record<string, number>; unitHold: { enabled: boolean; defaultHoldHours: number; maxHoldsPerSales: number; autoReleaseOnExpire: boolean } }
type Category = { id: string; name: string; position: number; active: boolean; product_count: number }

/** M5: cấu hình kho, VAT (Q2, Q4) và danh mục sản phẩm. */
function CommerceTab() {
  const settings = useLoad<Commerce>('/commerce/settings')
  const cats = useLoad<Category[]>('/product-categories', { all: 'true' })
  const [form] = Form.useForm()
  const [saving, setSaving] = useState(false)
  const [edit, setEdit] = useState<Partial<Category> | null>(null)
  useEffect(() => {
    if (settings.data) form.setFieldsValue({ ...settings.data, unitDecimals: Object.entries(settings.data.quantityDecimals ?? {}).map(([unit, digits]) => ({ unit, digits })) })
  }, [settings.data]) // eslint-disable-line react-hooks/exhaustive-deps
  const save = async () => {
    const { unitDecimals, ...v } = await form.validateFields()
    const quantityDecimals = Object.fromEntries(((unitDecimals ?? []) as { unit?: string; digits?: number }[])
      .filter((r) => r.unit?.trim()).map((r) => [r.unit!.trim(), r.digits ?? 0]))
    setSaving(true)
    try {
      if (await call(api.patch('/commerce/settings', { ...v, quantityDecimals }), 'Đã lưu cấu hình')) { resetUnitDecimals(); void settings.reload() }
    } finally { setSaving(false) }
  }
  const move = async (c: Category, dir: -1 | 1) => {
    const list = cats.data ?? []
    const i = list.findIndex((x) => x.id === c.id)
    const other = list[i + dir]
    if (!other) return
    await api.put(`/product-categories/${c.id}`, { name: c.name, position: other.position })
    await api.put(`/product-categories/${other.id}`, { name: other.name, position: c.position })
    void cats.reload()
  }
  return (
    <>
      <Card size="small" title="Kho và giá" style={{ marginBottom: 16, maxWidth: 820 }} className="commerce-settings"
        extra={<Button type="primary" size="small" loading={saving} onClick={save}>Lưu</Button>}>
        <Alert type="info" showIcon style={{ marginBottom: 12 }} title="Mỗi chi nhánh là một kho. Đơn của chi nhánh nào giữ và trừ hàng ở kho chi nhánh đó." />
        <Form form={form} layout="vertical">
          <Form.Item name="pricesIncludeVat" label="Giá trong danh mục đã gồm thuế VAT" valuePropName="checked"
            extra="Bật: giá niêm yết là giá khách trả, hóa đơn tách VAT ra từ giá này. Tắt: VAT cộng thêm vào giá khi lên đơn."><Switch /></Form.Item>
          <Form.Item name="allowNegativeStock" label="Cho bán khi hết hàng (tồn âm)" valuePropName="checked"
            extra="Dùng khi hàng về liên tục hoặc bán đặt trước. Tắt: không xác nhận được đơn khi kho không đủ."><Switch /></Form.Item>
          <Form.Item name="lowStockThreshold" label="Báo sắp hết khi tồn có thể bán còn" style={{ maxWidth: 260 }}>
            <InputNumber min={0} max={100000} style={{ width: '100%' }} {...num0} />
          </Form.Item>
          <Typography.Title level={5} style={{ marginTop: 8 }}>Số lượng lẻ theo đơn vị tính</Typography.Title>
          <Typography.Paragraph type="secondary" style={{ marginTop: 0 }}>
            Mặc định số lượng là số nguyên. Thêm đơn vị bán theo số lẻ (ví dụ md, m², kg) và số chữ số sau dấu phẩy. Hàng theo dõi tồn kho luôn là số nguyên.
          </Typography.Paragraph>
          <Form.List name="unitDecimals">
            {(fields, { add, remove }) => <div className="unit-decimals" style={{ maxWidth: 420, marginBottom: 16 }}>
              {fields.map((f) => <Space key={f.key} align="baseline" style={{ display: 'flex' }}>
                <Form.Item name={[f.name, 'unit']} rules={[{ required: true, message: 'Nhập đơn vị' }]} style={{ marginBottom: 8 }}><Input placeholder="Đơn vị (md)" maxLength={30} style={{ width: 160 }} /></Form.Item>
                <Form.Item name={[f.name, 'digits']} initialValue={2} style={{ marginBottom: 8 }}><Select style={{ width: 150 }} options={[0, 1, 2, 3].map((n) => ({ value: n, label: n ? `${n} chữ số lẻ` : 'Số nguyên' }))} /></Form.Item>
                <Button size="small" type="text" danger icon={<DeleteOutlined />} aria-label="Xóa đơn vị" onClick={() => remove(f.name)} />
              </Space>)}
              <Button size="small" icon={<PlusOutlined />} className="add-unit-decimals" onClick={() => add({ unit: '', digits: 2 })}>Thêm đơn vị</Button>
            </div>}
          </Form.List>
          <Typography.Title level={5} style={{ marginTop: 8 }}>Giữ chỗ căn, lô</Typography.Title>
          <Form.Item name={['unitHold', 'enabled']} label="Cho giữ chỗ hàng tồn 1 (căn hộ, lô đất) cho khách có thời hạn" valuePropName="checked"
            extra="Căn đang giữ cho khách nào thì chỉ đơn của khách đó xác nhận (cọc) được. Gói Bất động sản bật sẵn."><Switch className="unit-hold-enabled" /></Form.Item>
          <Form.Item noStyle shouldUpdate={(a, b) => a.unitHold?.enabled !== b.unitHold?.enabled}>
            {({ getFieldValue }) => getFieldValue(['unitHold', 'enabled']) && <Space.Compact block>
              <Form.Item name={['unitHold', 'defaultHoldHours']} label="Giữ mặc định (giờ)" style={{ width: '33%' }}><InputNumber min={1} max={720} style={{ width: '100%' }} {...num0} /></Form.Item>
              <Form.Item name={['unitHold', 'maxHoldsPerSales']} label="Mỗi nhân viên giữ tối đa (căn)" style={{ width: '33%' }} extra="Chủ, quản lý không giới hạn"><InputNumber min={1} max={100} style={{ width: '100%' }} {...num0} /></Form.Item>
              <Form.Item name={['unitHold', 'autoReleaseOnExpire']} label="Hết hạn thì tự trả căn" valuePropName="checked" style={{ width: '34%' }}><Switch /></Form.Item>
            </Space.Compact>}
          </Form.Item>
          <Typography.Title level={5} style={{ marginTop: 8 }}>Báo giá và phiếu in</Typography.Title>
          <Form.Item name="quoteValidDays" label="Hiệu lực báo giá mặc định (ngày)" style={{ maxWidth: 260 }}>
            <InputNumber min={1} max={365} style={{ width: '100%' }} {...num0} />
          </Form.Item>
          <Space.Compact block>
            <Form.Item name="debtReminderDays" label="AI nhắc thu tiền khi đơn còn nợ quá (ngày)" style={{ width: '50%' }}
              extra="Tính từ lúc xác nhận đơn; đơn COD chưa giao xong không nhắc">
              <InputNumber min={1} max={90} style={{ width: '100%' }} {...num0} />
            </Form.Item>
            <Form.Item name="quoteFollowUpDays" label="AI nhắc gọi lại khi báo giá còn (ngày) là hết hạn" style={{ width: '50%' }}
              extra="Chỉ chạy khi agent Nhắc thu tiền, báo giá (A3) đang bật">
              <InputNumber min={1} max={30} style={{ width: '100%' }} {...num0} />
            </Form.Item>
          </Space.Compact>
          <Form.Item name="quoteTerms" label="Điều khoản in cuối báo giá"><Input.TextArea rows={3} maxLength={4000} /></Form.Item>
          <Space.Compact block>
            <Form.Item name="storeAddress" label="Địa chỉ in trên phiếu" style={{ width: '50%' }}><Input maxLength={300} /></Form.Item>
            <Form.Item name="storePhone" label="Điện thoại" style={{ width: '25%' }}><Input maxLength={30} /></Form.Item>
            <Form.Item name="taxCode" label="Mã số thuế" style={{ width: '25%' }}><Input maxLength={20} /></Form.Item>
          </Space.Compact>
        </Form>
      </Card>
      <Card size="small" title="Danh mục sản phẩm" style={{ maxWidth: 820 }} className="product-categories"
        extra={<Button size="small" icon={<PlusOutlined />} onClick={() => setEdit({ active: true })}>Thêm danh mục</Button>}>
        <Table size="small" rowKey="id" pagination={false} dataSource={cats.data} loading={cats.loading}
          columns={[
            { title: 'Tên', dataIndex: 'name', render: (v, c) => <a onClick={() => setEdit(c)} style={{ opacity: c.active ? 1 : 0.5 }}>{v}</a> },
            { title: 'Số sản phẩm', dataIndex: 'product_count', width: 120, align: 'right' },
            { title: '', width: 220, render: (_, c, i) => <Space size={4}>
              {!c.active && <Tag>Đã ẩn</Tag>}
              <Button size="small" type="text" icon={<ArrowUpOutlined />} disabled={i === 0} onClick={() => move(c, -1)} />
              <Button size="small" type="text" icon={<ArrowDownOutlined />} disabled={i === (cats.data?.length ?? 0) - 1} onClick={() => move(c, 1)} />
              <Popconfirm title="Xóa danh mục này?" description={c.product_count ? 'Danh mục còn sản phẩm, hãy ẩn thay vì xóa' : undefined}
                onConfirm={async () => { if (await call(api.delete(`/product-categories/${c.id}`), 'Đã xóa danh mục')) void cats.reload() }}>
                <Button size="small" type="text" danger disabled={c.product_count > 0}>Xóa</Button>
              </Popconfirm>
            </Space> },
          ]} />
      </Card>
      <FormDrawer title={edit?.id ? 'Sửa danh mục' : 'Thêm danh mục'} open={!!edit} onClose={() => setEdit(null)} initialValues={edit ?? {}}
        onSubmit={async (v: any) => {
          const body = { name: v.name, active: v.active ?? true }
          if (edit?.id) await api.put(`/product-categories/${edit.id}`, { ...body, position: edit.position })
          else await api.post('/product-categories', body)
          void cats.reload()
        }}>
        <Form.Item name="name" label="Tên danh mục" rules={[{ required: true, message: 'Nhập tên danh mục' }]}><Input maxLength={80} /></Form.Item>
        <Form.Item name="active" label="Đang dùng" valuePropName="checked" extra="Ẩn danh mục: sản phẩm vẫn giữ, chỉ không chọn được cho sản phẩm mới"><Switch /></Form.Item>
      </FormDrawer>
    </>
  )
}

function FormsTab() {
  const { me } = useAuth()
  const { data, reload } = useLoad<Settings>('/sales/settings')
  const [adding, setAdding] = useState(false)
  const [shown, setShown] = useState<string>()
  const forms = data?.forms ?? []
  const saveForms = async (next: Omit<WebForm, 'token'>[], ok: string) => {
    if (await call(api.patch('/sales/settings', { forms: next.map(({ id, name, source, active }) => ({ id, name, source, active })) }), ok)) void reload()
  }
  const endpoint = (f: WebForm) => `${API_URL}/api/v1/public/forms/${me?.tenantId}/${f.id}?token=${f.token}`
  const snippet = (f: WebForm) => `<form id="crm-form" onsubmit="event.preventDefault();var d=Object.fromEntries(new FormData(this));fetch('${endpoint(f)}',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(d)}).then(function(r){document.getElementById('crm-form').innerHTML=r.ok?'Cảm ơn bạn, cửa hàng sẽ liên hệ sớm.':'Gửi chưa được, vui lòng thử lại.'})">
  <input name="fullName" placeholder="Họ tên" required>
  <input name="phone" placeholder="Số điện thoại">
  <input name="email" type="email" placeholder="Email">
  <textarea name="need" placeholder="Bạn cần tư vấn gì?"></textarea>
  <input name="website" style="display:none" tabindex="-1" autocomplete="off">
  <button type="submit">Gửi</button>
</form>`
  return (
    <div style={{ maxWidth: 820 }}>
      {data && !data.features.webForms && <Alert type="warning" showIcon style={{ marginBottom: 12 }} title="Cửa hàng đang tắt nhận lead từ form web (bật ở thẻ Tính năng)." />}
      <Space style={{ marginBottom: 12 }}><Button type="primary" icon={<PlusOutlined />} onClick={() => setAdding(true)}>Thêm form</Button></Space>
      <Table<WebForm> size="small" rowKey="id" pagination={false} dataSource={forms} columns={[
        { title: 'Tên form', dataIndex: 'name' },
        { title: 'Nguồn ghi vào lead', dataIndex: 'source', render: sourceLabel },
        { title: 'Đang nhận', dataIndex: 'active', width: 100, render: (v, f) => <Switch size="small" checked={v} onChange={(active) => saveForms(forms.map((x) => x.id === f.id ? { ...x, active } : x), active ? 'Đã bật form' : 'Đã tắt form')} /> },
        { title: '', width: 210, render: (_, f) => <Space>
          <Button size="small" onClick={() => setShown(shown === f.id ? undefined : f.id)}>{shown === f.id ? 'Ẩn mã nhúng' : 'Mã nhúng'}</Button>
          <Popconfirm title="Xóa form? Website đang nhúng form này sẽ không gửi được nữa." okText="Xóa" cancelText="Hủy" onConfirm={() => saveForms(forms.filter((x) => x.id !== f.id), 'Đã xóa form')}><Button size="small" type="text" danger>Xóa</Button></Popconfirm>
        </Space> },
      ]} />
      {forms.filter((f) => f.id === shown).map((f) => (
        <Card key={f.id} size="small" title={`Mã nhúng: ${f.name}`} style={{ marginTop: 12 }}>
          <Typography.Paragraph type="secondary" style={{ marginTop: 0 }}>Dán đoạn mã vào website, có thể sửa giao diện tùy ý nhưng giữ tên các ô. Ô "website" ẩn dùng để chặn bot. Mỗi địa chỉ gửi tối đa 10 lần trong 10 phút.</Typography.Paragraph>
          <Typography.Text strong>Địa chỉ nhận</Typography.Text>
          <Typography.Paragraph copyable={{ text: endpoint(f) }} code style={{ wordBreak: 'break-all' }}>{endpoint(f)}</Typography.Paragraph>
          <Typography.Text strong>Form HTML mẫu</Typography.Text>
          <Typography.Paragraph copyable={{ text: snippet(f) }}><pre className="lead-snippet">{snippet(f)}</pre></Typography.Paragraph>
        </Card>
      ))}
      <FormDrawer title="Thêm form web" open={adding} onClose={() => setAdding(false)} initialValues={{ source: 'web_form' }}
        onSubmit={async (v: any) => { await api.patch('/sales/settings', { forms: [...forms.map(({ id, name, source, active }) => ({ id, name, source, active })), { name: v.name, source: v.source, active: true }] }); void reload() }}>
        <Form.Item name="name" label="Tên form" rules={[{ required: true, min: 2, message: 'Nhập tên từ 2 ký tự' }]}><Input maxLength={80} placeholder="Form tư vấn trang chủ" /></Form.Item>
        <Form.Item name="source" label="Nguồn ghi vào lead" rules={[{ required: true }]} extra="Dùng để chấm điểm và lọc lead theo kênh, ví dụ landing_tet"><Input maxLength={30} /></Form.Item>
      </FormDrawer>
    </div>
  )
}
