import { useEffect, useMemo, useRef, useState } from 'react'
import { Badge, Button, Checkbox, DatePicker, Descriptions, Divider, Form, Input, InputNumber, Modal, Popover, Select, Space, Tag, Tooltip, Typography, Upload } from 'antd'
import { EditOutlined, FilterOutlined, LockOutlined, QuestionCircleOutlined, UploadOutlined } from '@ant-design/icons'
import dayjs from 'dayjs'
import { api, call, errorText } from '../api'
import { message } from '../feedback'
import { num, numInputProps, vnd } from '../format'
import type { ListColumn } from '../templates'
import { useLoad } from '../useLoad'
import { useAuth } from '../auth'

export type CustomFieldType = 'text' | 'textarea' | 'number' | 'money' | 'percent' | 'date' | 'select' | 'multiselect' | 'boolean'
  | 'phone' | 'email' | 'url' | 'user' | 'file' | 'ref' | 'formula'
export type RefEntity = 'contact' | 'company' | 'lead' | 'deal' | 'order' | 'product' | 'ticket' | 'project'
export type CustomFieldDef = {
  id: string; entity: string; key: string; label: string; type: CustomFieldType; options: string[]; required: boolean; position: number; sensitive?: boolean
  group?: string | null; help?: string | null; defaultValue?: unknown; min?: number | null; max?: number | null; maxLength?: number | null
  requiredAt?: string[]; viewRoles?: string[]; editRoles?: string[]; hidden?: boolean; refEntity?: RefEntity | null; formula?: string | null
  source?: 'tenant' | 'pack'
  /** Người đang xem được sửa trường này không (theo vai trò); không có thì coi như được */
  editable?: boolean
}

export const FIELD_TYPE_LABEL: Record<CustomFieldType, string> = {
  text: 'Chữ', textarea: 'Đoạn văn', number: 'Số', money: 'Số tiền (₫)', percent: 'Phần trăm', date: 'Ngày', select: 'Chọn một', multiselect: 'Chọn nhiều',
  boolean: 'Có/Không', phone: 'Số điện thoại', email: 'Email', url: 'Đường link', user: 'Nhân viên', file: 'Tệp đính kèm', ref: 'Liên kết bản ghi', formula: 'Công thức',
}
export const REF_ENTITY_LABEL: Record<RefEntity, string> = { contact: 'Khách hàng', company: 'Công ty', lead: 'Lead', deal: 'Cơ hội', order: 'Đơn hàng', product: 'Sản phẩm', ticket: 'Ticket', project: 'Dự án' }
const NUMERIC: CustomFieldType[] = ['number', 'money', 'percent', 'formula']
const canEdit = (d: CustomFieldDef) => d.editable !== false && d.type !== 'formula'

/** Định nghĩa trường tùy chỉnh người đang đăng nhập được xem (kèm cờ sửa được) của một đối tượng. */
export function useCustomFields(entity: string) {
  return useLoad<CustomFieldDef[]>('/custom-fields', { entity }).data ?? []
}

// ---------- Tên của nhân viên, bản ghi liên kết ----------

type RefKind = RefEntity | 'user'
const kindOf = (d: CustomFieldDef): RefKind | null => (d.type === 'user' ? 'user' : d.type === 'ref' && d.refEntity ? d.refEntity : null)

/** Lấy tên hiển thị cho các giá trị người/liên kết có trong danh sách bản ghi. Trả map "loại:id" → tên. */
export function useRefTitles(defs: CustomFieldDef[], rows: { custom?: Record<string, unknown> | null }[] | undefined) {
  const [titles, setTitles] = useState<Record<string, string>>({})
  const want = useMemo(() => {
    const m = new Map<RefKind, Set<string>>()
    for (const d of defs) {
      const k = kindOf(d)
      if (!k) continue
      for (const r of rows ?? []) {
        const v = r.custom?.[d.key]
        if (typeof v === 'string' && !titles[`${k}:${v}`]) (m.get(k) ?? m.set(k, new Set()).get(k)!).add(v)
      }
    }
    return [...m].map(([k, ids]) => [k, [...ids]] as const).filter(([, ids]) => ids.length)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [defs, rows])
  useEffect(() => {
    if (!want.length) return
    let live = true
    void Promise.all(want.map(([k, ids]) => api.get('/custom-fields/refs', { params: { entity: k, ids: ids.slice(0, 100).join(',') } })
      .then((r) => (r.data as { id: string; title: string }[]).map((x) => [`${k}:${x.id}`, x.title] as const))
      .catch(() => ids.map((id) => [`${k}:${id}`, 'Không xem được'] as const))))
      .then((all) => { if (live) setTitles((t) => ({ ...t, ...Object.fromEntries(all.flat()) })) })
    return () => { live = false }
  }, [want])
  return titles
}

/** Ô chọn nhân viên hoặc bản ghi liên kết: gõ để tìm, hiện sẵn tên của giá trị đang chọn. */
export function RefSelect({ id, kind, value, onChange, disabled, placeholder }: { id?: string; kind: RefKind; value?: string | null; onChange?: (v: string | null) => void; disabled?: boolean; placeholder?: string }) {
  const [opts, setOpts] = useState<{ value: string; label: string }[]>([])
  const [loading, setLoading] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const search = (q: string) => {
    clearTimeout(timer.current)
    timer.current = setTimeout(() => {
      setLoading(true)
      api.get('/custom-fields/refs', { params: { entity: kind, q } })
        .then((r) => setOpts((r.data as { id: string; title: string; sub?: string | null }[]).map((x) => ({ value: x.id, label: x.sub && kind !== 'user' ? `${x.title} · ${x.sub}` : x.title }))))
        .catch(() => setOpts([])).finally(() => setLoading(false))
    }, 250)
  }
  useEffect(() => {
    if (value && !opts.some((o) => o.value === value)) {
      api.get('/custom-fields/refs', { params: { entity: kind, ids: value } })
        .then((r) => setOpts((o) => [...(r.data as { id: string; title: string }[]).map((x) => ({ value: x.id, label: x.title })), ...o])).catch(() => {})
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, kind])
  return <Select id={id} showSearch allowClear disabled={disabled} value={value ?? undefined} onChange={(v) => onChange?.(v ?? null)} filterOption={false} loading={loading}
    onSearch={search} onFocus={() => { if (!opts.length) search('') }} options={opts} placeholder={placeholder ?? (kind === 'user' ? 'Chọn nhân viên' : `Tìm ${REF_ENTITY_LABEL[kind].toLowerCase()}`)}
    notFoundContent={loading ? 'Đang tìm…' : 'Không có kết quả'} />
}

/** Hiển thị giá trị theo kiểu trường. `titles` lấy từ useRefTitles cho kiểu nhân viên, liên kết. */
export function customValue(def: CustomFieldDef, v: unknown, titles: Record<string, string> = {}) {
  if (v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length)) return '—'
  switch (def.type) {
    case 'boolean': return v ? 'Có' : 'Không'
    case 'date': return dayjs(String(v)).format('DD/MM/YYYY')
    case 'number': case 'formula': return num(v, 4)
    case 'money': return vnd(v)
    case 'percent': return `${num(v, 2)}%`
    case 'multiselect': return (v as string[]).map((x) => <Tag key={x}>{x}</Tag>)
    case 'textarea': return <span style={{ whiteSpace: 'pre-wrap' }}>{String(v)}</span>
    case 'url': return <a href={String(v)} target="_blank" rel="noopener noreferrer">{String(v).replace(/^https?:\/\//, '')}</a>
    case 'email': return <a href={`mailto:${String(v)}`}>{String(v)}</a>
    case 'phone': return <a href={`tel:${String(v)}`}>{String(v)}</a>
    case 'file': return `${(v as string[]).length} tệp`
    case 'user': case 'ref': return titles[`${kindOf(def)}:${String(v)}`] ?? '…'
    default: return String(v)
  }
}

/** Cột bảng cho trường tùy chỉnh (key `custom.<mã>`; ẩn/hiện được trong GridTable). */
export function customColumns<T extends { custom?: Record<string, unknown> }>(defs: CustomFieldDef[], titles: Record<string, string> = {}): ListColumn<T>[] {
  return defs.filter((d) => d.type !== 'textarea').map((d) => ({
    key: `custom.${d.key}`, title: d.label, width: NUMERIC.includes(d.type) ? 130 : 150, align: NUMERIC.includes(d.type) ? 'right' as const : undefined,
    render: (_: unknown, r: T) => customValue(d, r.custom?.[d.key], titles),
  }))
}

/** Nhóm trường theo `group`, giữ thứ tự. */
export function groupFields(defs: CustomFieldDef[]) {
  const out: { group: string | null; defs: CustomFieldDef[] }[] = []
  for (const d of defs) {
    const g = d.group ?? null
    const last = out[out.length - 1]
    if (last && last.group === g) last.defs.push(d)
    else { const found = out.find((x) => x.group === g); if (found) found.defs.push(d); else out.push({ group: g, defs: [d] }) }
  }
  return out
}

const labelOf = (d: CustomFieldDef) => (!d.sensitive && !d.help ? d.label : <>
  {d.label}
  {d.sensitive && <Tooltip title="Thông tin nhạy cảm: chỉ vai trò được phép mới xem, không gửi cho AI"><LockOutlined style={{ color: 'var(--ant-color-error)', marginLeft: 4 }} /></Tooltip>}
  {d.help && <Tooltip title={d.help}><QuestionCircleOutlined style={{ color: 'var(--muted)', marginLeft: 4 }} /></Tooltip>}
</>)

/** Chọn tệp cho trường kiểu tệp: chọn trong tệp đính kèm của bản ghi, hoặc tải tệp mới lên. */
function FilePicker({ entity, recordId, value, onChange, disabled }: { entity: string; recordId?: string; value?: string[]; onChange?: (v: string[]) => void; disabled?: boolean }) {
  const files = useLoad<{ id: string; file_name: string }[]>(recordId ? '/attachments' : null, { entity, entityId: recordId })
  if (!recordId) return <Typography.Text type="secondary">Lưu bản ghi trước, rồi đính kèm tệp ở đây</Typography.Text>
  return <Space.Compact style={{ width: '100%' }}>
    <Select mode="multiple" allowClear disabled={disabled} value={value ?? []} onChange={(v) => onChange?.(v)} placeholder="Chọn tệp đã đính kèm"
      options={(files.data ?? []).map((f) => ({ value: f.id, label: f.file_name }))} style={{ flex: 1 }} />
    {!disabled && <Upload showUploadList={false} customRequest={async ({ file, onSuccess, onError }) => {
      const fd = new FormData()
      fd.append('entity', entity); fd.append('entityId', recordId); fd.append('file', file as Blob)
      try {
        const r = await api.post('/attachments', fd)
        onSuccess?.({}); await files.reload(); onChange?.([...(value ?? []), r.data.id])
      } catch (e: any) { onError?.(e); message.error(errorText(e)) }
    }}><Button icon={<UploadOutlined />}>Tải lên</Button></Upload>}
  </Space.Compact>
}

/** Ô nhập một trường theo kiểu. */
function FieldInput({ d, entity, recordId, ...ctl }: { d: CustomFieldDef; entity: string; recordId?: string; [k: string]: any }) {
  // `ctl` là id, value/checked, onChange do Form.Item truyền vào: phải chuyển tiếp cho ô nhập thật
  const disabled = !canEdit(d)
  const range = { min: d.min ?? undefined, max: d.max ?? undefined }
  switch (d.type) {
    case 'textarea': return <Input.TextArea {...ctl} rows={3} maxLength={d.maxLength ?? 10_000} disabled={disabled} />
    case 'number': return <InputNumber {...ctl} style={{ width: '100%' }} {...range} {...numInputProps(4)} disabled={disabled} />
    case 'money': return <InputNumber {...ctl} style={{ width: '100%' }} {...range} {...numInputProps(0)} suffix="₫" disabled={disabled} />
    case 'percent': return <InputNumber {...ctl} style={{ width: '100%' }} {...range} {...numInputProps(2)} suffix="%" disabled={disabled} />
    case 'formula': return <Input {...ctl} disabled placeholder={`Tự tính: ${d.formula ?? ''}`} />
    case 'date': return <DatePicker {...ctl} format="DD/MM/YYYY" style={{ width: '100%' }} disabled={disabled} />
    case 'boolean': return <Checkbox {...ctl} disabled={disabled}>Có</Checkbox>
    case 'select': case 'multiselect':
      return <Select {...ctl} allowClear disabled={disabled} mode={d.type === 'multiselect' ? 'multiple' : undefined} options={d.options.map((o) => ({ value: o, label: o }))} />
    case 'user': case 'ref': return <RefSelect {...ctl} kind={kindOf(d)!} disabled={disabled} />
    case 'file': return <FilePicker {...ctl} entity={entity} recordId={recordId} disabled={disabled} />
    case 'phone': return <Input {...ctl} inputMode="tel" disabled={disabled} maxLength={20} />
    case 'email': return <Input {...ctl} type="email" disabled={disabled} maxLength={254} />
    case 'url': return <Input {...ctl} placeholder="https://" disabled={disabled} maxLength={2000} />
    default: return <Input {...ctl} maxLength={d.maxLength ?? 500} disabled={disabled} showCount={!!d.maxLength} />
  }
}

/**
 * Ô nhập cho trường tùy chỉnh, đặt trong Form (giá trị ở `custom.<mã>`), chia theo nhóm.
 * Trường công thức chỉ hiện (tự tính khi lưu); trường không được sửa thì khóa.
 */
export function CustomFieldInputs({ defs, entity, recordId, creating }: { defs: CustomFieldDef[]; entity?: string; recordId?: string; creating?: boolean }) {
  const list = defs.filter((d) => !(creating && (d.type === 'formula' || d.type === 'file' || d.editable === false)))
  const groups = groupFields(list)
  return <>
    {groups.map((g, i) => <div key={g.group ?? `_${i}`}>
      {g.group && (groups.length > 1 || i > 0) && <Divider titlePlacement="start" plain style={{ margin: '8px 0 12px' }}><b>{g.group}</b></Divider>}
      {g.defs.map((d) => (
        <Form.Item key={d.key} name={['custom', d.key]} label={labelOf(d)} valuePropName={d.type === 'boolean' ? 'checked' : 'value'}
          extra={d.type === 'formula' ? `Tự tính: ${d.formula}` : d.requiredAt?.length ? 'Bắt buộc khi chuyển tới bước sau' : undefined}
          rules={d.required && canEdit(d) && d.type !== 'file' ? [{ required: true, message: `Nhập ${d.label.toLowerCase()}` }] : undefined}>
          <FieldInput d={d} entity={entity ?? d.entity} recordId={recordId} />
        </Form.Item>
      ))}
    </div>)}
  </>
}

/** Giá trị từ DB → giá trị form (ngày thành dayjs). */
export function customToForm(defs: CustomFieldDef[], custom: Record<string, unknown> = {}) {
  const out: Record<string, unknown> = {}
  for (const d of defs) { const v = custom?.[d.key]; out[d.key] = d.type === 'date' && v ? dayjs(String(v)) : d.type === 'formula' && v != null ? num(v, 4) : v }
  return out
}

/** Giá trị form → body API (ngày thành yyyy-mm-dd, ô bỏ trống gửi null để xóa). Bỏ trường công thức và trường không được sửa. */
export function customFromForm(defs: CustomFieldDef[], values: Record<string, unknown> = {}) {
  const out: Record<string, unknown> = {}
  for (const d of defs) {
    if (!canEdit(d) || !(d.key in (values ?? {}))) continue
    const v = values[d.key]
    out[d.key] = v === undefined || v === '' || (Array.isArray(v) && !v.length && d.type !== 'file') ? null : d.type === 'date' && v ? dayjs(v as any).format('YYYY-MM-DD') : v
  }
  return out
}

/** Bỏ khóa rỗng (khi tạo mới, không gửi null). */
export const dropEmptyCustom = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null && v !== undefined))

/**
 * Khối "Thông tin thêm" trong trang chi tiết: hiện trường tùy chỉnh theo nhóm, nút sửa mở hộp thoại
 * và lưu qua `PATCH /custom-fields/values/:entity/:id` (không cần quyền sửa đối tượng với trường giao đích danh cho vai trò).
 */
export function CustomFieldsCard({ entity, recordId, values, canWrite, onSaved, title = 'Thông tin thêm' }: {
  entity: string; recordId: string; values?: Record<string, unknown> | null
  /** Có quyền sửa đối tượng; không có thì chỉ sửa trường giao đích danh cho vai trò */
  canWrite: boolean; onSaved?: () => void; title?: string; saveUrl?: string; extraBody?: Record<string, unknown>
}) {
  const all = useCustomFields(entity)
  const { me } = useAuth()
  // Không có quyền sửa đối tượng: chỉ sửa được trường giao đích danh cho vai trò của mình (ví dụ kế toán nhập phí môi giới)
  const defs = useMemo(() => (canWrite ? all : all.map((d) => ({ ...d, editable: d.editable !== false && !!me?.role && !!d.editRoles?.includes(me.role) }))), [all, canWrite, me?.role])
  const rows = useMemo(() => [{ custom: values ?? {} }], [values])
  const titles = useRefTitles(defs, rows)
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [form] = Form.useForm()
  if (!defs.length) return null
  const save = async () => {
    let v: any
    try { v = await form.validateFields() } catch { return }
    setBusy(true)
    try {
      if (await call(api.patch(`/custom-fields/values/${entity}/${recordId}`, { custom: customFromForm(defs, v.custom) }), 'Đã lưu')) { setOpen(false); onSaved?.() }
    } finally { setBusy(false) }
  }
  const anyEditable = defs.some(canEdit)
  return <>
    <Space style={{ marginTop: 20, marginBottom: 8, width: '100%', justifyContent: 'space-between' }}>
      <Typography.Title level={5} style={{ margin: 0 }}>{title}</Typography.Title>
      {anyEditable && <Button size="small" icon={<EditOutlined />} onClick={() => setOpen(true)}>Sửa</Button>}
    </Space>
    {groupFields(defs).map((g, i) => (
      <Descriptions key={g.group ?? `_${i}`} size="small" column={1} bordered title={g.group ? <span style={{ fontSize: 13 }}>{g.group}</span> : undefined} style={{ marginBottom: 8 }}
        items={g.defs.map((d) => ({ key: d.key, label: labelOf(d), children: customValue(d, values?.[d.key], titles) }))} />
    ))}
    <Modal open={open} title={`Sửa ${title.toLowerCase()}`} onCancel={() => setOpen(false)} onOk={save} confirmLoading={busy} okText="Lưu" cancelText="Hủy" destroyOnHidden width={560}>
      <Form form={form} layout="vertical" preserve={false} initialValues={{ custom: customToForm(defs, values ?? {}) }}>
        <CustomFieldInputs defs={defs} entity={entity} recordId={recordId} />
      </Form>
    </Modal>
  </>
}

// ---------- Lọc danh sách theo trường tùy chỉnh ----------

export type CustomFilterValue = Record<string, unknown>
const FILTERABLE: CustomFieldType[] = ['select', 'multiselect', 'boolean', 'number', 'money', 'percent', 'formula', 'text', 'user', 'date']

/** Nút "Lọc theo trường" cho trang danh sách: trả object điều kiện, gửi lên API ở tham số `cf` (JSON). */
export function CustomFilterButton({ defs, value, onChange }: { defs: CustomFieldDef[]; value: CustomFilterValue; onChange: (v: CustomFilterValue) => void }) {
  const list = defs.filter((d) => FILTERABLE.includes(d.type))
  const [draft, setDraft] = useState<CustomFilterValue>(value)
  const [open, setOpen] = useState(false)
  useEffect(() => { if (open) setDraft(value) }, [open, value])
  if (!list.length) return null
  const n = Object.keys(value).length
  const set = (k: string, v: unknown) => setDraft((o) => {
    const x = { ...o }
    const empty = v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length) || (typeof v === 'object' && !Array.isArray(v) && Object.values(v as object).every((y) => y === undefined || y === null || y === ''))
    if (empty) delete x[k]; else x[k] = v
    return x
  })
  const range = (k: string) => (draft[k] ?? {}) as { min?: number; max?: number; from?: string; to?: string }
  const content = <div style={{ width: 360, maxHeight: 420, overflow: 'auto' }}>
    {list.slice(0, 30).map((d) => <div key={d.key} style={{ marginBottom: 10 }}>
      <div style={{ fontSize: 12, color: 'var(--muted)', marginBottom: 2 }}>{d.label}</div>
      {d.type === 'select' || d.type === 'multiselect'
        ? <Select mode="multiple" allowClear size="small" style={{ width: '100%' }} value={(draft[d.key] as string[]) ?? []} onChange={(v) => set(d.key, v)} options={d.options.map((o) => ({ value: o, label: o }))} placeholder="Bất kỳ" />
        : d.type === 'boolean'
          ? <Select allowClear size="small" style={{ width: '100%' }} value={draft[d.key] as boolean | undefined} onChange={(v) => set(d.key, v)} options={[{ value: true, label: 'Có' }, { value: false, label: 'Không' }]} placeholder="Bất kỳ" />
          : d.type === 'user'
            ? <RefSelect kind="user" value={draft[d.key] as string | undefined} onChange={(v) => set(d.key, v)} placeholder="Bất kỳ" />
            : d.type === 'text'
              ? <Input size="small" allowClear value={(draft[d.key] as { contains?: string })?.contains} onChange={(e) => set(d.key, { contains: e.target.value })} placeholder="Có chứa…" />
              : d.type === 'date'
                ? <DatePicker.RangePicker size="small" format="DD/MM/YYYY" style={{ width: '100%' }}
                  value={range(d.key).from ? [dayjs(range(d.key).from), dayjs(range(d.key).to)] : null}
                  onChange={(r) => set(d.key, r?.[0] && r[1] ? { from: r[0].format('YYYY-MM-DD'), to: r[1].format('YYYY-MM-DD') } : undefined)} />
                : <Space.Compact size="small" style={{ width: '100%' }}>
                  <InputNumber size="small" style={{ width: '50%' }} placeholder="Từ" value={range(d.key).min} {...numInputProps(4)} onChange={(v) => set(d.key, { ...range(d.key), min: v ?? undefined })} />
                  <InputNumber size="small" style={{ width: '50%' }} placeholder="Đến" value={range(d.key).max} {...numInputProps(4)} onChange={(v) => set(d.key, { ...range(d.key), max: v ?? undefined })} />
                </Space.Compact>}
    </div>)}
    <Space style={{ width: '100%', justifyContent: 'flex-end' }}>
      <Button size="small" onClick={() => { onChange({}); setOpen(false) }}>Bỏ lọc</Button>
      <Button size="small" type="primary" onClick={() => {
        if (Object.keys(draft).length > 10) { message.warning('Lọc tối đa 10 trường một lúc'); return }
        onChange(draft); setOpen(false)
      }}>Áp dụng</Button>
    </Space>
  </div>
  return <Popover trigger="click" open={open} onOpenChange={setOpen} content={content} title="Lọc theo thông tin thêm" placement="bottomRight">
    <Badge count={n} size="small"><Button icon={<FilterOutlined />}>Thông tin thêm</Button></Badge>
  </Popover>
}

/** Tham số `cf` cho API từ bộ lọc (bỏ qua khi rỗng). */
export const cfParam = (v: CustomFilterValue) => (Object.keys(v).length ? JSON.stringify(v) : undefined)

/** Phần trường tùy chỉnh cho trang danh sách dùng useServerList: cột (ẩn/hiện được) và nút lọc (tham số `cf` trên URL). */
export function useCustomListParts<T extends { custom?: Record<string, unknown> }>(entity: string, list: {
  data?: { items: T[] }; params: Record<string, string>; set: (p: Record<string, string | undefined>) => void
}) {
  const defs = useCustomFields(entity)
  const titles = useRefTitles(defs, list.data?.items)
  const value = useMemo<CustomFilterValue>(() => { try { return list.params.cf ? JSON.parse(list.params.cf) : {} } catch { return {} } }, [list.params.cf])
  return {
    defs,
    columns: customColumns<T>(defs, titles),
    filter: <CustomFilterButton defs={defs} value={value} onChange={(v) => list.set({ cf: cfParam(v) })} />,
  }
}

/** Ô nhập trường tùy chỉnh cho form tạo mới (tự tải định nghĩa). Giá trị nằm ở `custom.<mã>`; gửi lên bằng customForCreate. */
export function CreateCustomInputs({ entity }: { entity: string }) {
  const defs = useCustomFields(entity)
  return <CustomFieldInputs defs={defs} entity={entity} creating />
}

/** Giá trị trường tùy chỉnh từ form tạo mới → body API: bỏ ô trống, ngày thành yyyy-mm-dd. */
export const customForCreate = (vals?: Record<string, unknown>) => Object.fromEntries(Object.entries(vals ?? {})
  .filter(([, v]) => v !== undefined && v !== null && v !== '' && !(Array.isArray(v) && !v.length))
  .map(([k, v]) => [k, dayjs.isDayjs(v) ? v.format('YYYY-MM-DD') : v]))
