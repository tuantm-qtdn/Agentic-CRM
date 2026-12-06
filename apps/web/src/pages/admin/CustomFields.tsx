import { useEffect, useMemo, useState } from 'react'
import { Alert, Button, Card, Col, Empty, Form, Input, InputNumber, Modal, Popconfirm, Row, Select, Space, Switch, Tabs, Tag, Tooltip, Typography } from 'antd'
import { DeleteOutlined, EditOutlined, EyeInvisibleOutlined, EyeOutlined, HolderOutlined, LockOutlined, PlusOutlined, SyncOutlined } from '@ant-design/icons'
import { api, call } from '../../api'
import { PageTitle } from '../../components/common'
import { message } from '../../feedback'
import { CustomFieldInputs, FIELD_TYPE_LABEL, groupFields, type CustomFieldDef, type CustomFieldType } from '../../data/customFields'
import { FormDrawer } from '../../templates'
import { useLoad } from '../../useLoad'

type Meta = {
  entities: { key: string; label: string }[]; types: { key: CustomFieldType; label: string }[]; refEntities: { key: string; label: string }[]
  stages: Record<string, { key: string; label: string }[]>; roles: { key: string; name: string; canRead?: string[] }[]; limit: number
}

/** Bỏ dấu, chữ thường, gạch dưới: gợi ý mã trường từ tên. */
const toKey = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/gi, 'd').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').replace(/^(\d)/, 'f_$1').slice(0, 40)
const NUMERIC: CustomFieldType[] = ['number', 'money', 'percent']
const NO_GROUP = '— Không nhóm —'

/**
 * Trường tùy chỉnh (BĐS 1): mỗi đối tượng một tab; kéo thả để đổi thứ tự hoặc chuyển nhóm; xem trước form.
 * Không đổi kiểu trường đã tạo (tạo trường mới thay thế). Xoá trường đã có dữ liệu thì chỉ ẩn.
 */
export default function CustomFields() {
  const meta = useLoad<Meta>('/admin/custom-fields/meta')
  const [entity, setEntity] = useState('contact')
  const { data, loading, reload } = useLoad<CustomFieldDef[]>('/admin/custom-fields', { entity })
  const [order, setOrder] = useState<CustomFieldDef[]>([])
  const [dirty, setDirty] = useState(false)
  const [drag, setDrag] = useState<string | null>(null)
  const [edit, setEdit] = useState<CustomFieldDef | 'new' | null>(null)
  const [preview, setPreview] = useState(false)
  useEffect(() => { setOrder(data ?? []); setDirty(false) }, [data])

  const m = meta.data
  const visible = order.filter((d) => !d.hidden)
  const hidden = order.filter((d) => d.hidden)
  const groups = useMemo(() => groupFields(visible), [visible])
  const allGroups = [...new Set(order.map((d) => d.group).filter(Boolean))] as string[]

  /** Thả `id` vào trước `beforeId` (hoặc cuối nhóm `group`). */
  const drop = (id: string, beforeId: string | null, group: string | null) => {
    if (id === beforeId) return
    const moving = order.find((d) => d.id === id)
    if (!moving) return
    const rest = order.filter((d) => d.id !== id)
    const item = { ...moving, group }
    let at = beforeId ? rest.findIndex((d) => d.id === beforeId) : -1
    if (at < 0) { // cuối nhóm
      const lastOfGroup = rest.map((d, i) => [d, i] as const).filter(([d]) => (d.group ?? null) === group && !d.hidden).pop()
      at = lastOfGroup ? lastOfGroup[1] + 1 : rest.filter((d) => !d.hidden).length
    }
    rest.splice(at, 0, item)
    setOrder(rest); setDirty(true)
  }
  const saveOrder = async () => {
    const items = [...visible, ...hidden].map((d) => ({ id: d.id, group: d.group ?? null }))
    if (await call(api.put('/admin/custom-fields/order', { entity, items }), 'Đã lưu thứ tự')) void reload()
  }
  const toggleHidden = (d: CustomFieldDef) => call(api.post(`/admin/custom-fields/${d.id}/hidden`, { hidden: !d.hidden }), d.hidden ? 'Đã hiện lại trường' : 'Đã ẩn trường').then(() => reload())
  const remove = async (d: CustomFieldDef) => {
    const r = await call<{ mode: 'deleted' | 'hidden' }>(api.delete(`/admin/custom-fields/${d.id}`))
    if (r) { message.success(r.mode === 'deleted' ? 'Đã xoá trường' : 'Trường đã có dữ liệu nên được ẩn đi; dữ liệu cũ vẫn giữ'); void reload() }
  }
  const applyPack = async () => {
    const r = await call<{ version: number; added: Record<string, number> }>(api.post('/admin/custom-fields/apply-pack'))
    if (!r) return
    const n = Object.values(r.added).reduce((a, b) => a + b, 0)
    message.success(n ? `Đã thêm ${n} mục còn thiếu từ gói ngành (bản ${r.version}); phần anh/chị đã sửa giữ nguyên` : 'Không có gì mới để thêm')
    void reload(); void meta.reload()
  }

  const fieldRow = (d: CustomFieldDef) => (
    <div key={d.id} className="cf-row" draggable={!d.hidden}
      onDragStart={(e) => { setDrag(d.id); e.dataTransfer.effectAllowed = 'move' }} onDragEnd={() => setDrag(null)}
      onDragOver={(e) => { if (drag) e.preventDefault() }} onDrop={(e) => { e.preventDefault(); e.stopPropagation(); if (drag) drop(drag, d.id, d.group ?? null) }}
      style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 10px', borderBottom: '1px solid var(--ant-color-border-secondary)', background: drag === d.id ? 'var(--ant-color-fill-tertiary)' : undefined, opacity: d.hidden ? 0.6 : 1 }}>
      {!d.hidden && <HolderOutlined style={{ cursor: 'grab', color: 'var(--muted)' }} aria-label="Kéo để đổi thứ tự" />}
      <div style={{ flex: 1, minWidth: 0 }}>
        <Space size={6} wrap>
          <b>{d.label}</b>
          <code style={{ fontSize: 12 }}>{d.key}</code>
          <Tag>{FIELD_TYPE_LABEL[d.type]}</Tag>
          {d.required && <Tag color="orange">Bắt buộc</Tag>}
          {!!d.requiredAt?.length && <Tooltip title={d.requiredAt.map((s) => m?.stages[entity]?.find((x) => x.key === s)?.label ?? s).join(', ')}><Tag color="orange">Bắt buộc từ bước</Tag></Tooltip>}
          {d.sensitive && <Tag color="red" icon={<LockOutlined />}>Nhạy cảm</Tag>}
          {(!!d.viewRoles?.length || !!d.editRoles?.length) && <Tag color="purple">Giới hạn vai trò</Tag>}
          {d.source === 'pack' && <Tooltip title="Thêm từ gói ngành; cập nhật gói không ghi đè chỉnh sửa của anh/chị"><Tag color="blue">Gói ngành</Tag></Tooltip>}
          {d.hidden && <Tag>Đã ẩn</Tag>}
        </Space>
        {(d.help || d.options.length > 0 || d.formula) && <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 2 }}>
          {d.formula ? `= ${d.formula}` : d.options.length ? d.options.join(' · ') : d.help}
        </div>}
      </div>
      <Space size={4}>
        <Tooltip title="Sửa"><Button size="small" icon={<EditOutlined />} onClick={() => setEdit(d)} /></Tooltip>
        <Tooltip title={d.hidden ? 'Hiện lại' : 'Ẩn (giữ dữ liệu)'}><Button size="small" icon={d.hidden ? <EyeOutlined /> : <EyeInvisibleOutlined />} onClick={() => toggleHidden(d)} /></Tooltip>
        <Popconfirm title={`Xoá trường "${d.label}"?`} description="Nếu đã có dữ liệu, trường chỉ bị ẩn để không mất thông tin." okText="Xoá" cancelText="Hủy" onConfirm={() => remove(d)}>
          <Button size="small" danger icon={<DeleteOutlined />} aria-label="Xoá trường" />
        </Popconfirm>
      </Space>
    </div>
  )

  return (
    <>
      <PageTitle title="Trường tùy chỉnh" sub="Thêm ô thông tin riêng cho từng đối tượng; hiện ở form, chi tiết, bảng, bộ lọc, Excel, workflow và mẫu tin nhắn"
        extra={<>
          <Tooltip title="Thêm trường, giai đoạn, mẫu còn thiếu từ gói ngành bản mới nhất. Không ghi đè phần đã sửa."><Button icon={<SyncOutlined />} onClick={applyPack}>Cập nhật từ gói ngành</Button></Tooltip>
          <Button onClick={() => setPreview(true)} disabled={!visible.length}>Xem trước form</Button>
          <Button type="primary" icon={<PlusOutlined />} onClick={() => setEdit('new')} disabled={!!m && order.length >= m.limit}>Thêm trường</Button>
        </>} />
      <Tabs activeKey={entity} onChange={(k) => setEntity(k)} items={(m?.entities ?? [{ key: 'contact', label: 'Khách hàng' }]).map((e) => ({ key: e.key, label: e.label }))} />
      {m && order.length >= m.limit - 10 && <Alert type="warning" showIcon style={{ marginBottom: 12 }} title={`Đối tượng này có ${order.length}/${m.limit} trường. Form dài làm nhân viên ngại nhập; cân nhắc ẩn bớt trường ít dùng.`} />}
      {dirty && <Alert type="info" showIcon style={{ marginBottom: 12 }} title="Thứ tự đã đổi, chưa lưu" action={<Space><Button size="small" onClick={() => { setOrder(data ?? []); setDirty(false) }}>Hoàn tác</Button><Button size="small" type="primary" onClick={saveOrder}>Lưu thứ tự</Button></Space>} />}
      <Card loading={loading} size="small" styles={{ body: { padding: 0 } }}>
        {!visible.length && !hidden.length ? <Empty style={{ padding: 24 }} description="Chưa có trường nào. Bấm Thêm trường." /> : <>
          {groups.map((g) => (
            <div key={g.group ?? NO_GROUP} onDragOver={(e) => { if (drag) e.preventDefault() }} onDrop={(e) => { e.preventDefault(); if (drag) drop(drag, null, g.group) }}>
              <div style={{ padding: '6px 10px', background: 'var(--ant-color-fill-quaternary)', fontSize: 12, fontWeight: 600 }}>{g.group ?? NO_GROUP}</div>
              {g.defs.map(fieldRow)}
            </div>
          ))}
          {drag && allGroups.filter((x) => !groups.some((g) => g.group === x)).concat(groups.some((g) => g.group === null) ? [] : [NO_GROUP]).map((x) => (
            <div key={`drop-${x}`} onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); drop(drag, null, x === NO_GROUP ? null : x) }}
              style={{ padding: 10, border: '1px dashed var(--ant-color-border)', margin: 8, textAlign: 'center', color: 'var(--muted)' }}>Thả vào nhóm "{x}"</div>
          ))}
          {hidden.length > 0 && <>
            <div style={{ padding: '6px 10px', background: 'var(--ant-color-fill-quaternary)', fontSize: 12, fontWeight: 600 }}>Đã ẩn ({hidden.length}): không hiện ở form, dữ liệu cũ vẫn giữ</div>
            {hidden.map(fieldRow)}
          </>}
        </>}
      </Card>
      <Typography.Paragraph type="secondary" style={{ marginTop: 8, fontSize: 12 }}>
        Kéo biểu tượng ⋮⋮ để đổi thứ tự, thả lên tiêu đề nhóm khác để chuyển nhóm. Chèn trường vào tin nhắn bằng {'{{'}lead.ma_truong{'}}'} trong workflow, {'{'}khach.ma_truong{'}'} trong mẫu SMS, email, câu trả lời mẫu.
      </Typography.Paragraph>

      {edit && m && <FieldEditor entity={entity} meta={m} def={edit === 'new' ? null : edit} siblings={order} groups={allGroups}
        onClose={() => setEdit(null)} onSaved={() => { setEdit(null); void reload() }} />}

      <Modal open={preview} title={`Xem trước form: ${m?.entities.find((e) => e.key === entity)?.label ?? ''}`} onCancel={() => setPreview(false)} footer={null} width={560} destroyOnHidden>
        <Typography.Paragraph type="secondary">Form nhân viên thấy khi nhập. Có thể thử nhập để xem kiểm tra dữ liệu, không lưu gì.</Typography.Paragraph>
        <Form layout="vertical" onFinish={() => message.success('Dữ liệu hợp lệ')}>
          <CustomFieldInputs defs={visible} entity={entity} />
          <Button htmlType="submit">Thử kiểm tra</Button>
        </Form>
      </Modal>
    </>
  )
}

function FieldEditor({ entity, meta, def, siblings, groups, onClose, onSaved }: {
  entity: string; meta: Meta; def: CustomFieldDef | null; siblings: CustomFieldDef[]; groups: string[]; onClose: () => void; onSaved: () => void
}) {
  const [form] = Form.useForm()
  const type: CustomFieldType | undefined = Form.useWatch('type', form)
  const isNew = !def
  const stages = meta.stages[entity] ?? []
  const numericKeys = siblings.filter((s) => NUMERIC.includes(s.type) && s.key !== def?.key).map((s) => s.key)
  const roleOpts = meta.roles.filter((r) => r.key !== 'owner').map((r) => ({ value: r.key, label: r.name }))
  const init = def
    ? { ...def, group: def.group ? [def.group] : [], defaultValue: def.defaultValue ?? undefined }
    : { type: 'text', options: [], required: false, sensitive: false, requiredAt: [], viewRoles: [], editRoles: [] }
  return (
    <FormDrawer form={form} open title={isNew ? 'Thêm trường' : `Sửa trường "${def.label}"`} onClose={onClose} initialValues={init}
      onSubmit={async (v: any) => {
        const body = {
          ...v, entity, options: v.options ?? [], group: (Array.isArray(v.group) ? v.group[0] : v.group) || null, help: v.help || null,
          defaultValue: v.defaultValue === '' || v.defaultValue === undefined ? null : v.defaultValue,
          ...(def ? { position: def.position } : {}),
        }
        await api.put('/admin/custom-fields', body)
        onSaved()
      }}>
      <Form.Item name="label" label="Tên trường" rules={[{ required: true, message: 'Nhập tên trường' }]}>
        <Input autoFocus maxLength={100} onChange={(e) => { if (isNew) form.setFieldValue('key', toKey(e.target.value)) }} />
      </Form.Item>
      <Row gutter={12}>
        <Col span={12}>
          <Form.Item name="key" label="Mã trường" extra="Dùng trong API, workflow, Excel; không đổi được"
            rules={[{ required: true, pattern: /^[a-z][a-z0-9_]{0,39}$/, message: 'Chữ thường không dấu, số, gạch dưới' }]}>
            <Input disabled={!isNew} />
          </Form.Item>
        </Col>
        <Col span={12}>
          <Form.Item name="type" label="Kiểu" extra={!isNew ? 'Không đổi được kiểu. Cần kiểu khác: tạo trường mới rồi ẩn trường này.' : undefined}>
            <Select disabled={!isNew} options={meta.types.map((t) => ({ value: t.key, label: t.label }))} />
          </Form.Item>
        </Col>
      </Row>
      <Form.Item name="group" label="Nhóm" extra="Gõ tên nhóm mới hoặc chọn nhóm có sẵn">
        <Select mode="tags" maxCount={1} allowClear options={groups.map((g) => ({ value: g, label: g }))} />
      </Form.Item>
      <Form.Item name="help" label="Gợi ý cho người nhập"><Input maxLength={300} /></Form.Item>
      {(type === 'select' || type === 'multiselect') && (
        <Form.Item name="options" label="Các lựa chọn" rules={[{ required: true, message: 'Nhập ít nhất một lựa chọn' }]} extra="Đổi tên lựa chọn không tự đổi dữ liệu đã nhập">
          <Select mode="tags" tokenSeparators={[',']} placeholder="Gõ rồi Enter" />
        </Form.Item>
      )}
      {type === 'ref' && <Form.Item name="refEntity" label="Liên kết tới" rules={[{ required: true, message: 'Chọn loại bản ghi' }]}>
        <Select disabled={!isNew} options={meta.refEntities.map((e) => ({ value: e.key, label: e.label }))} />
      </Form.Item>}
      {type === 'formula' && <Form.Item name="formula" label="Công thức" rules={[{ required: true, message: 'Nhập công thức' }]}
        extra={<>Dùng + − × ÷ và ngoặc trên các trường số: {numericKeys.length ? numericKeys.map((k) => <code key={k} style={{ marginRight: 6 }}>{k}</code>) : 'chưa có trường số'}</>}>
        <Input placeholder="so_tien_vay / (so_tien_vay + von_tu_co) * 100" />
      </Form.Item>}
      {type && (NUMERIC.includes(type)) && <Row gutter={12}>
        <Col span={12}><Form.Item name="min" label="Nhỏ nhất"><InputNumber style={{ width: '100%' }} /></Form.Item></Col>
        <Col span={12}><Form.Item name="max" label="Lớn nhất"><InputNumber style={{ width: '100%' }} /></Form.Item></Col>
      </Row>}
      {(type === 'text' || type === 'textarea') && <Form.Item name="maxLength" label="Số ký tự tối đa"><InputNumber min={1} max={10000} style={{ width: '100%' }} /></Form.Item>}
      {type && !['formula', 'file', 'user', 'ref', 'multiselect', 'date'].includes(type) && (
        <Form.Item name="defaultValue" label="Giá trị mặc định khi tạo mới" valuePropName={type === 'boolean' ? 'checked' : 'value'}>
          {type === 'boolean' ? <Switch /> : type === 'select' ? <Select allowClear options={(form.getFieldValue('options') ?? []).map((o: string) => ({ value: o, label: o }))} />
            : NUMERIC.includes(type) ? <InputNumber style={{ width: '100%' }} /> : <Input />}
        </Form.Item>
      )}
      {type !== 'formula' && <>
        <Form.Item name="required" label="Bắt buộc khi nhân viên tạo mới" valuePropName="checked"><Switch /></Form.Item>
        {stages.length > 0 && <Form.Item name="requiredAt" label="Bắt buộc từ bước" extra="Không cho chuyển tới bước này (và các bước sau) khi còn trống. Ví dụ CCCD bắt buộc từ Đặt cọc.">
          <Select mode="multiple" allowClear options={stages.map((s) => ({ value: s.key, label: s.label }))} />
        </Form.Item>}
      </>}
      <Form.Item name="sensitive" label="Thông tin nhạy cảm" valuePropName="checked"
        extra="Chỉ vai trò có quyền xem thông tin nhạy cảm mới thấy; không xuất Excel, không gửi cho AI, không dùng trong workflow.">
        <Switch />
      </Form.Item>
      <Form.Item name="viewRoles" label="Vai trò được xem" extra="Để trống: mọi vai trò xem được bản ghi. Chủ cửa hàng luôn xem được.">
        <Select mode="multiple" allowClear options={roleOpts} />
      </Form.Item>
      <Form.Item name="editRoles" label="Vai trò được sửa" extra="Để trống: ai xem được thì sửa được. Phải nằm trong vai trò được xem."
        dependencies={['viewRoles']} rules={[({ getFieldValue }) => ({ validator: (_, v: string[] = []) => {
          const view: string[] = getFieldValue('viewRoles') ?? []
          return !view.length || v.every((x) => view.includes(x)) ? Promise.resolve() : Promise.reject(new Error('Vai trò được sửa phải nằm trong vai trò được xem'))
        } })]}>
        <Select mode="multiple" allowClear options={roleOpts} />
      </Form.Item>
      <RoleReadWarning meta={meta} entity={entity} />
    </FormDrawer>
  )
}

/** K1: vai trò được giao xem/sửa trường mà không có quyền xem loại bản ghi thì không mở được bản ghi để điền */
function RoleReadWarning({ meta, entity }: { meta: Meta; entity: string }) {
  const form = Form.useFormInstance()
  const view: string[] = Form.useWatch('viewRoles', form) ?? []
  const edit: string[] = Form.useWatch('editRoles', form) ?? []
  const lacking = meta.roles.filter((r) => [...new Set([...view, ...edit])].includes(r.key) && r.canRead && !r.canRead.includes(entity))
  if (!lacking.length) return null
  const label = meta.entities.find((e) => e.key === entity)?.label.toLowerCase() ?? entity
  return <Alert type="warning" showIcon className="role-read-warning" style={{ marginBottom: 12 }}
    title={`${lacking.map((r) => r.name).join(', ')} chưa có quyền xem ${label} nên sẽ không mở được bản ghi để xem, sửa trường này. Cấp quyền xem ở Quản trị > Vai trò & quyền.`} />
}
