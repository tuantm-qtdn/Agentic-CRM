import { Alert, Button, Divider, Form, Input, InputNumber, Popconfirm, Radio, Select, Space, TimePicker, Tooltip, Typography } from 'antd'
import { CopyOutlined, DeleteOutlined, MinusCircleOutlined, PlusOutlined } from '@ant-design/icons'
import dayjs from 'dayjs'
import { message } from '../feedback'
import { NODE_COLOR, OPS_BY_TYPE, opLabel, PURPOSE, WEEKDAY_OPTIONS, type Catalog, type Issue, type WfNode } from './model'
import { BrandLabel } from '../components/BrandLogo'

export type Pickers = {
  users: { id: string; full_name: string; role: string; team_id: string | null }[]
  teams: { id: string; name: string }[]
  roles: { key: string; name: string }[]
  stages: { id: string; name: string; pipeline_name: string }[]
  segments: { id: string; name: string }[]
  smsTemplates?: { id: string; name: string; purpose: string; params: string[] }[]
  emailTemplates?: { id: string; name: string; purpose: string; params: string[] }[]
  surveys?: { id: string; name: string }[]
}

type Props = {
  node: WfNode
  catalog: Catalog
  pickers?: Pickers
  issues: Issue[]
  readOnly?: boolean
  /** Địa chỉ nhận webhook (khi trigger là webhook và đã bật) */
  hookUrl?: string
  onChange: (n: WfNode) => void
  onDelete: () => void
}

const userOpts = (p?: Pickers) => (p?.users ?? []).map((u) => ({ value: u.id, label: u.full_name }))
const roleOpts = (p?: Pickers) => (p?.roles ?? []).map((r) => ({ value: r.key, label: r.name }))
const CHANNELS = ([['zalo', 'Zalo OA'], ['messenger', 'Messenger'], ['instagram', 'Instagram'], ['whatsapp', 'WhatsApp'], ['telegram', 'Telegram'], ['webchat', 'Web chat']] as const)
  .map(([value, label]) => ({ value, label: <BrandLabel id={value} size={14}>{label}</BrandLabel> }))

/** Chọn người nhận: người phụ trách khách, một người cụ thể, hoặc cả vai trò. */
function RecipientPicker({ value, onChange, pickers, disabled }: { value: any; onChange: (v: any) => void; pickers?: Pickers; disabled?: boolean }) {
  const v = value ?? { kind: 'owner' }
  return (
    <Space.Compact style={{ width: '100%' }}>
      <Select style={{ width: 150 }} disabled={disabled} value={v.kind} onChange={(k) => onChange(k === 'owner' ? { kind: 'owner' } : k === 'user' ? { kind: 'user', userId: undefined } : { kind: 'role', role: 'manager' })}
        options={[{ value: 'owner', label: 'Người phụ trách' }, { value: 'user', label: 'Người cụ thể' }, { value: 'role', label: 'Theo vai trò' }]} />
      {v.kind === 'user' && <Select style={{ flex: 1 }} disabled={disabled} showSearch optionFilterProp="label" placeholder="Chọn người" value={v.userId} onChange={(userId) => onChange({ kind: 'user', userId })} options={userOpts(pickers)} />}
      {v.kind === 'role' && <Select style={{ flex: 1 }} disabled={disabled} value={v.role} onChange={(role) => onChange({ kind: 'role', role })} options={roleOpts(pickers)} />}
    </Space.Compact>
  )
}

/** Ô nhập có nút chèn biến {{contact.full_name}}... */
function TemplateText({ value, onChange, catalog, rows, disabled, placeholder }: { value?: string; onChange: (v: string) => void; catalog: Catalog; rows?: number; disabled?: boolean; placeholder?: string }) {
  const insert = (k: string) => onChange(`${value ?? ''}{{${k}}}`)
  return (
    <>
      {rows ? <Input.TextArea rows={rows} value={value} disabled={disabled} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />
        : <Input value={value} disabled={disabled} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />}
      {!disabled && <Select size="small" style={{ width: 170, marginTop: 4 }} placeholder="Chèn thông tin khách" value={null} onChange={insert}
        options={catalog.variables.map((x) => ({ value: x.key, label: x.label }))} />}
    </>
  )
}

function ConditionForm({ cfg, set, catalog, pickers, disabled }: { cfg: any; set: (c: any) => void; catalog: Catalog; pickers?: Pickers; disabled?: boolean }) {
  const groups: any[] = cfg.groups ?? []
  const setGroup = (i: number, g: any) => set({ ...cfg, groups: groups.map((x, j) => j === i ? g : x) })
  const fieldOf = (k: string) => catalog.conditionFields.find((f) => f.key === k)
  const valueInput = (r: any, onV: (v: any) => void) => {
    const f = fieldOf(r.field)
    if (['is_empty', 'not_empty', 'is_true', 'is_false'].includes(r.op)) return null
    if (f?.type === 'segment') return <Select style={{ width: '100%' }} disabled={disabled} placeholder="Chọn phân khúc" value={r.value || undefined} onChange={onV} options={(pickers?.segments ?? []).map((s) => ({ value: s.id, label: s.name }))} />
    if (f?.type === 'user') return <Select style={{ width: '100%' }} disabled={disabled} showSearch optionFilterProp="label" placeholder="Chọn người" value={r.value || undefined} onChange={onV} options={userOpts(pickers)} />
    if (f?.type === 'number') return <InputNumber style={{ width: '100%' }} disabled={disabled} value={r.value as number} onChange={(v) => onV(v ?? 0)} />
    return <Input disabled={disabled} value={r.value ?? ''} onChange={(e) => onV(e.target.value)} />
  }
  return (
    <>
      {groups.length > 1 && <Form.Item label="Giữa các nhóm" style={{ marginBottom: 8 }}>
        <Radio.Group disabled={disabled} value={cfg.match ?? 'all'} onChange={(e) => set({ ...cfg, match: e.target.value })} optionType="button" size="small"
          options={[{ value: 'all', label: 'Thỏa tất cả' }, { value: 'any', label: 'Thỏa một nhóm' }]} />
      </Form.Item>}
      {groups.map((g, gi) => (
        <div key={gi} style={{ border: '1px solid var(--line2)', borderRadius: 8, padding: 8, marginBottom: 8 }}>
          <Space style={{ marginBottom: 6, width: '100%', justifyContent: 'space-between' }}>
            <Radio.Group disabled={disabled} size="small" optionType="button" value={g.match ?? 'all'} onChange={(e) => setGroup(gi, { ...g, match: e.target.value })}
              options={[{ value: 'all', label: 'Và' }, { value: 'any', label: 'Hoặc' }]} />
            {groups.length > 1 && !disabled && <Button size="small" type="text" danger icon={<DeleteOutlined />} onClick={() => set({ ...cfg, groups: groups.filter((_, j) => j !== gi) })}>Bỏ nhóm</Button>}
          </Space>
          {(g.rules ?? []).map((r: any, ri: number) => {
            const setRule = (nr: any) => setGroup(gi, { ...g, rules: g.rules.map((x: any, j: number) => j === ri ? nr : x) })
            const type = fieldOf(r.field)?.type ?? 'text'
            return (
              <div key={ri} style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: 4, marginBottom: 6 }}>
                <Space.Compact style={{ width: '100%' }}>
                  <Select style={{ width: '55%' }} disabled={disabled} value={r.field} onChange={(field) => { const t = fieldOf(field)?.type ?? 'text'; setRule({ field, op: OPS_BY_TYPE[t]![0], value: t === 'number' ? 0 : '' }) }}
                    options={catalog.conditionFields.map((f) => ({ value: f.key, label: f.label }))} />
                  <Select style={{ width: '45%' }} disabled={disabled} value={r.op} onChange={(op) => setRule({ ...r, op })} options={(OPS_BY_TYPE[type] ?? []).map((o) => ({ value: o, label: opLabel(o) }))} />
                </Space.Compact>
                {!disabled && g.rules.length > 1 ? <Button type="text" size="small" icon={<MinusCircleOutlined />} aria-label="Bỏ điều kiện" onClick={() => setGroup(gi, { ...g, rules: g.rules.filter((_: any, j: number) => j !== ri) })} /> : <span />}
                <div style={{ gridColumn: '1 / 2' }}>{valueInput(r, (value) => setRule({ ...r, value }))}</div>
              </div>
            )
          })}
          {!disabled && <Button size="small" type="dashed" icon={<PlusOutlined />} onClick={() => setGroup(gi, { ...g, rules: [...g.rules, { field: 'contact.tags', op: 'contains', value: '' }] })}>Thêm điều kiện</Button>}
        </div>
      ))}
      {!disabled && <Button size="small" icon={<PlusOutlined />} onClick={() => set({ ...cfg, groups: [...groups, { match: 'all', rules: [{ field: 'contact.tags', op: 'contains', value: '' }] }] })}>Thêm nhóm điều kiện</Button>}
    </>
  )
}

/** Khung cấu hình bên phải cho bước đang chọn. */
export default function NodeConfig({ node, catalog, pickers, issues, readOnly, hookUrl, onChange, onDelete }: Props) {
  const c = node.config ?? {}
  const set = (patch: Record<string, any>) => onChange({ ...node, config: { ...c, ...patch } })
  const setAll = (config: Record<string, any>) => onChange({ ...node, config })
  const meta = catalog.nodes.find((x) => x.type === node.type)
  const label = node.type === 'trigger' ? 'Khi nào chạy' : meta?.label ?? node.type
  const myIssues = issues.filter((i) => i.nodeId === node.id)
  const dis = readOnly
  const stageOpts = (pickers?.stages ?? []).map((s) => ({ value: s.id, label: `${s.pipeline_name} › ${s.name}` }))

  let body: React.ReactNode = null
  switch (node.type) {
    case 'trigger': {
      const sch = c.schedule ?? {}
      body = <>
        <Form.Item label="Sự kiện">
          <Select disabled={dis} value={c.kind} onChange={(kind) => setAll({ kind, ...(kind === 'schedule' ? { schedule: { frequency: 'daily', time: '09:00' } } : {}) })}
            options={catalog.triggers.map((t) => ({ value: t.kind, label: t.label }))} />
        </Form.Item>
        {c.kind === 'contact.tag_added' && <Form.Item label="Nhãn" extra="Để trống: khi gắn bất kỳ nhãn nào"><Input disabled={dis} value={c.tag} onChange={(e) => set({ tag: e.target.value || undefined })} /></Form.Item>}
        {c.kind === 'lead.created' && <Form.Item label="Chỉ lead từ nguồn" extra="Để trống: mọi nguồn"><Input disabled={dis} value={c.source} onChange={(e) => set({ source: e.target.value || undefined })} /></Form.Item>}
        {c.kind === 'deal.stage_changed' && <Form.Item label="Khi sang giai đoạn"><Select allowClear disabled={dis} value={c.stageId} onChange={(stageId) => set({ stageId })} options={stageOpts} placeholder="Mọi giai đoạn" /></Form.Item>}
        {c.kind === 'message.received' && <Form.Item label="Kênh"><Select allowClear disabled={dis} value={c.channel} onChange={(channel) => set({ channel })} options={CHANNELS} placeholder="Mọi kênh" /></Form.Item>}
        {c.kind === 'schedule' && <>
          <Form.Item label="Lặp lại">
            <Select disabled={dis} value={sch.frequency} onChange={(frequency) => set({ schedule: { ...sch, frequency } })}
              options={[{ value: 'daily', label: 'Hằng ngày' }, { value: 'weekly', label: 'Hằng tuần' }, { value: 'birthday', label: 'Đúng ngày sinh nhật khách' }]} />
          </Form.Item>
          {sch.frequency === 'weekly' && <Form.Item label="Thứ"><Select disabled={dis} value={sch.weekday ?? 1} onChange={(weekday) => set({ schedule: { ...sch, weekday } })} options={WEEKDAY_OPTIONS} /></Form.Item>}
          <Form.Item label="Giờ chạy (giờ Việt Nam)">
            <TimePicker disabled={dis} format="HH:mm" minuteStep={30} value={sch.time ? dayjs(sch.time, 'HH:mm') : null} onChange={(t) => set({ schedule: { ...sch, time: t ? t.format('HH:mm') : '09:00' } })} />
          </Form.Item>
          <Form.Item label="Cho khách trong phân khúc" extra="Để trống: mọi khách (tối đa 5.000 mỗi lần chạy)">
            <Select allowClear disabled={dis} value={sch.segmentId} onChange={(segmentId) => set({ schedule: { ...sch, segmentId } })} options={(pickers?.segments ?? []).map((s) => ({ value: s.id, label: s.name }))} />
          </Form.Item>
        </>}
        {c.kind === 'webhook' && (hookUrl
          ? <Form.Item label="Địa chỉ nhận dữ liệu" extra="Hệ thống khác gửi POST vào địa chỉ này, kèm contactId hoặc phone/email của khách">
              <Input.Search readOnly value={hookUrl} enterButton={<CopyOutlined />} onSearch={() => navigator.clipboard.writeText(hookUrl).then(() => message.success('Đã chép địa chỉ'))} />
            </Form.Item>
          : <Alert type="info" showIcon title="Địa chỉ nhận dữ liệu sẽ có sau khi bật workflow." />)}
        {c.kind === 'manual' && <Alert type="info" showIcon title="Nhân viên bấm “Chạy workflow” trên hồ sơ khách. Vai trò được bấm chọn ở phần Cài đặt." />}
      </>
      break
    }
    case 'condition': body = <ConditionForm cfg={c} set={setAll} catalog={catalog} pickers={pickers} disabled={dis} />; break
    case 'wait': body = <>
      <Form.Item label="Chờ">
        <Space.Compact>
          <InputNumber disabled={dis} min={1} value={c.amount} onChange={(amount) => set({ amount: amount ?? 1 })} />
          <Select disabled={dis} style={{ width: 100 }} value={c.unit ?? 'hours'} onChange={(unit) => set({ unit })} options={[{ value: 'minutes', label: 'phút' }, { value: 'hours', label: 'giờ' }, { value: 'days', label: 'ngày' }]} />
        </Space.Compact>
      </Form.Item>
      <Form.Item label="Cách tính">
        <Radio.Group disabled={dis} value={c.mode ?? 'duration'} onChange={(e) => set({ mode: e.target.value })}
          options={[{ value: 'duration', label: 'Đủ thời gian' }, { value: 'business', label: 'Chỉ tính giờ làm việc' }]} />
      </Form.Item>
    </>; break
    case 'approval': {
      const a = c.approver ?? { kind: 'role', role: 'manager' }
      body = <>
        <Form.Item label="Việc cần duyệt"><Input disabled={dis} value={c.title} onChange={(e) => set({ title: e.target.value })} placeholder="Ví dụ: Duyệt giảm giá trên 10%" /></Form.Item>
        <Form.Item label="Người duyệt"><RecipientPicker disabled={dis} value={a} pickers={pickers} onChange={(approver) => set({ approver })} /></Form.Item>
        <Form.Item label="Hạn duyệt (giờ)" extra="Quá hạn thì đi theo ngả “Quá hạn”"><InputNumber disabled={dis} min={1} value={c.timeoutHours ?? 24} onChange={(timeoutHours) => set({ timeoutHours: timeoutHours ?? 24 })} /></Form.Item>
      </>
      break
    }
    case 'update_contact': body = <>
      <Form.Item label="Gắn nhãn"><Select disabled={dis} mode="tags" value={c.addTags ?? []} onChange={(addTags) => set({ addTags })} open={false} placeholder="Gõ nhãn rồi Enter" /></Form.Item>
      <Form.Item label="Gỡ nhãn"><Select disabled={dis} mode="tags" value={c.removeTags ?? []} onChange={(removeTags) => set({ removeTags })} open={false} placeholder="Gõ nhãn rồi Enter" /></Form.Item>
      <Form.Item label="Đổi nguồn khách"><Input disabled={dis} value={c.source} onChange={(e) => set({ source: e.target.value || undefined })} placeholder="Để trống: giữ nguyên" /></Form.Item>
    </>; break
    case 'assign_owner': body = <>
      <Form.Item label="Cách giao">
        <Select disabled={dis} value={c.mode} onChange={(mode) => setAll({ mode })}
          options={[{ value: 'round_robin', label: 'Xoay vòng trong nhóm' }, { value: 'least_loaded', label: 'Người ít việc nhất trong nhóm' }, { value: 'user', label: 'Một người cụ thể' }]} />
      </Form.Item>
      {c.mode === 'user'
        ? <Form.Item label="Người"><Select disabled={dis} showSearch optionFilterProp="label" value={c.userId} onChange={(userId) => set({ userId })} options={userOpts(pickers)} /></Form.Item>
        : <Form.Item label="Nhóm"><Select disabled={dis} value={c.teamId} onChange={(teamId) => set({ teamId })} options={(pickers?.teams ?? []).map((t) => ({ value: t.id, label: t.name }))} placeholder="Chọn nhóm" /></Form.Item>}
    </>; break
    case 'create_task': body = <>
      <Form.Item label="Tiêu đề"><TemplateText disabled={dis} catalog={catalog} value={c.title} onChange={(title) => set({ title })} /></Form.Item>
      <Form.Item label="Hạn sau (giờ)"><InputNumber disabled={dis} min={0} value={Math.round((c.dueInMinutes ?? 1440) / 60)} onChange={(h) => set({ dueInMinutes: Math.round((h ?? 0) * 60) })} /></Form.Item>
      <Form.Item label="Giao cho"><RecipientPicker disabled={dis} value={c.assignee} pickers={pickers} onChange={(assignee) => set({ assignee })} /></Form.Item>
    </>; break
    case 'notify': body = <>
      <Form.Item label="Gửi tới"><RecipientPicker disabled={dis} value={c.to} pickers={pickers} onChange={(to) => set({ to })} /></Form.Item>
      <Form.Item label="Tiêu đề"><TemplateText disabled={dis} catalog={catalog} value={c.title} onChange={(title) => set({ title })} /></Form.Item>
      <Form.Item label="Nội dung"><TemplateText disabled={dis} catalog={catalog} rows={3} value={c.body} onChange={(b) => set({ body: b || undefined })} /></Form.Item>
    </>; break
    case 'send_message': body = <>
      <Form.Item label="Mục đích" extra="Hệ thống chỉ gửi khi khách đã đồng ý nhận tin cho mục đích này (tin giao dịch luôn được gửi)">
        <Select disabled={dis} value={c.purpose} onChange={(purpose) => set({ purpose })} options={Object.entries(PURPOSE).map(([value, label]) => ({ value, label }))} />
      </Form.Item>
      <Form.Item label="Kênh"><Select disabled={dis} value={c.channel ?? 'auto'} onChange={(channel) => set({ channel })} options={[{ value: 'auto', label: 'Kênh khách nhắn gần nhất' }, ...CHANNELS]} /></Form.Item>
      <Form.Item label="Nội dung"><TemplateText disabled={dis} catalog={catalog} rows={4} value={c.text} onChange={(text) => set({ text })} placeholder="Chào {{contact.full_name}}, ..." /></Form.Item>
    </>; break
    case 'send_sms': case 'send_email': {
      const list = (node.type === 'send_sms' ? pickers?.smsTemplates : pickers?.emailTemplates) ?? []
      const tpl = list.find((t) => t.id === c.templateId)
      body = <>
        <Form.Item label="Mẫu tin" extra={tpl ? `Mục đích: ${PURPOSE[tpl.purpose] ?? tpl.purpose}. Chỉ gửi khi khách đồng ý nhận tin cho mục đích này.` : 'Thêm mẫu ở trang SMS hoặc Email'}>
          <Select disabled={dis} showSearch optionFilterProp="label" value={c.templateId} placeholder="Chọn mẫu" aria-label="Mẫu tin"
            onChange={(templateId) => set({ templateId, params: {} })} options={list.map((t) => ({ value: t.id, label: t.name }))} />
        </Form.Item>
        {tpl?.params.map((k) => (
          <Form.Item key={k} label={`Giá trị cho {${k}}`}>
            <TemplateText disabled={dis} catalog={catalog} value={c.params?.[k]} onChange={(v) => set({ params: { ...(c.params ?? {}), [k]: v } })} placeholder="{{order.code}}" />
          </Form.Item>
        ))}
      </>
      break
    }
    case 'send_survey': body = <>
      <Form.Item label="Khảo sát"><Select disabled={dis} value={c.surveyId} placeholder="Chọn khảo sát" aria-label="Khảo sát" onChange={(surveyId) => set({ surveyId })} options={(pickers?.surveys ?? []).map((x) => ({ value: x.id, label: x.name }))} /></Form.Item>
      <Form.Item label="Gửi qua" extra="Lời mời là tin chăm sóc: chỉ gửi khi khách đồng ý nhận tin chăm sóc qua kênh này. Mỗi khách chỉ được mời một lần trong 30 ngày.">
        <Select disabled={dis} value={c.channel ?? 'sms'} onChange={(channel) => set({ channel })} options={[{ value: 'sms', label: 'SMS' }, { value: 'email', label: 'Email' }]} />
      </Form.Item>
    </>; break
    case 'create_lead': body = <Form.Item label="Nguồn lead"><Input disabled={dis} value={c.source} onChange={(e) => set({ source: e.target.value })} /></Form.Item>; break
    case 'move_deal_stage': body = <Form.Item label="Sang giai đoạn"><Select disabled={dis} value={c.stageId} onChange={(stageId) => set({ stageId })} options={stageOpts} placeholder="Chọn giai đoạn" /></Form.Item>; break
  }

  return (
    <div data-testid="node-config">
      <Space style={{ marginBottom: 8 }}>
        <span className="wf-dot" style={{ background: NODE_COLOR[node.type] }} />
        <Typography.Text strong>{label}</Typography.Text>
        {meta && meta.risk !== 'none' && meta.risk !== 'low' && <Tooltip title="Bước có rủi ro: kiểm tra kỹ trước khi bật"><Typography.Text type="warning" style={{ fontSize: 12 }}>rủi ro {meta.risk === 'high' ? 'cao' : 'vừa'}</Typography.Text></Tooltip>}
      </Space>
      {myIssues.map((i, k) => <Alert key={k} type="error" showIcon title={i.message} style={{ marginBottom: 8 }} />)}
      <Form layout="vertical" size="small">
        {node.type !== 'trigger' && <Form.Item label="Tên bước (tùy chọn)"><Input disabled={dis} value={node.name} placeholder={meta?.label} onChange={(e) => onChange({ ...node, name: e.target.value || undefined })} /></Form.Item>}
        {body}
      </Form>
      {!dis && node.type !== 'trigger' && <>
        <Divider style={{ margin: '12px 0' }} />
        <Popconfirm title="Xóa bước này và các đường nối của nó?" okText="Xóa" cancelText="Thôi" onConfirm={onDelete}>
          <Button danger size="small" icon={<DeleteOutlined />}>Xóa bước</Button>
        </Popconfirm>
      </>}
    </div>
  )
}
