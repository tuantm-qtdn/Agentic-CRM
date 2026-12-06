import { useState } from 'react'
import { Badge, Button, Checkbox, Col, Form, Input, InputNumber, Modal, Popconfirm, Popover, Row, Select, Space, Tag } from 'antd'
import { DeleteOutlined, DownloadOutlined, FilterOutlined, PlusOutlined, SaveOutlined, UploadOutlined } from '@ant-design/icons'
import { Link } from 'react-router-dom'
import { api, call, download } from '../api'
import { ContactExtraFields, extraToApi, GENDER_OPTIONS, SOURCE_LABEL, SOURCE_OPTIONS } from '../data/contacts'
import { useLoad } from '../useLoad'
import { CustomFieldInputs, customColumns, customFromForm, useCustomFields, type CustomFieldDef } from '../data/customFields'
import { ImportModal } from '../data/ImportModal'
import { can, useAuth } from '../auth'
import { dt } from '../format'
import { FormDrawer, ListPage, useServerList, type ListColumn } from '../templates'
import type { ApiData } from '../api-types'

type Row = ApiData<'/api/v1/contacts', 'get'>['items'][number]

/** Trang mẫu chuẩn (K2): danh sách phân trang server, tìm/sắp xếp/bộ lọc trên URL, thêm khách bằng FormDrawer. */
export default function Contacts() {
  const { me } = useAuth()
  const list = useServerList<Row>('/contacts', { filters: FILTER_KEYS })
  const [open, setOpen] = useState(false)
  const [importing, setImporting] = useState(false)
  const [exporting, setExporting] = useState(false)
  const defs = useCustomFields('contact')
  const exportXlsx = async () => {
    setExporting(true)
    const { page: _p, pageSize: _s, ...params } = list.params
    await download('/contacts/export.xlsx', params, 'khach-hang.xlsx')
    setExporting(false)
  }
  const columns: ListColumn<Row>[] = [
    { key: 'full_name', title: 'Họ tên', dataIndex: 'full_name', width: 240, sortable: true, render: (v, r) => <div style={{ minWidth: 220 }} className="contact-name"><Link to={`/contacts/${r.id}`}>{v}</Link>{r.is_sample && <Tag className="sample-tag" style={{ marginLeft: 6 }}>Mẫu</Tag>}</div> },
    { key: 'phone', title: 'Số điện thoại', dataIndex: 'phone', width: 140 },
    { key: 'email', title: 'Email', dataIndex: 'email' },
    { key: 'tags', title: 'Nhãn', dataIndex: 'tags', render: (t: string[]) => t?.map((x) => <Tag key={x}>{x}</Tag>) },
    { key: 'company_name', title: 'Công ty', dataIndex: 'company_name', width: 180, render: (v, r) => (v ? <Link to={`/companies/${r.company_id}`}>{v}</Link> : '—') },
    { key: 'source', title: 'Nguồn', dataIndex: 'source', width: 130, render: (v) => (v ? SOURCE_LABEL[v] ?? v : '—') },
    { key: 'owner_name', title: 'Phụ trách', dataIndex: 'owner_name', width: 160, render: (v) => v ?? '—' },
    { key: 'created_at', title: 'Ngày tạo', dataIndex: 'created_at', width: 150, sortable: true, render: dt },
    { key: 'updated_at', title: 'Cập nhật', dataIndex: 'updated_at', width: 150, sortable: true, render: dt },
    ...customColumns<Row>(defs),
  ]
  return (
    <>
      <ListPage title="Khách hàng" sub="Tìm theo tên (có hoặc không dấu), số điện thoại, email" gridKey="contacts" horizontalScroll list={list} columns={columns}
        searchPlaceholder="Tìm khách hàng"
        filters={<SegmentFilters list={list} />}
        actions={<>
          {can(me, 'contact:export') && <Button icon={<DownloadOutlined />} loading={exporting} onClick={exportXlsx}>Xuất Excel</Button>}
          {can(me, 'contact:import') && <Button icon={<UploadOutlined />} onClick={() => setImporting(true)}>Nhập Excel</Button>}
          {can(me, 'contact:write') && <Button type="primary" icon={<PlusOutlined />} onClick={() => setOpen(true)}>Thêm khách</Button>}
        </>} />
      <ImportModal open={importing} onClose={() => setImporting(false)} onDone={() => void list.reload()} />
      <FormDrawer title="Thêm khách hàng" open={open} onClose={() => setOpen(false)}
        onSubmit={async (v: any) => { await api.post('/contacts', { fullName: v.fullName, phone: v.phone || undefined, email: v.email || undefined, tags: v.tags, ...extraToApi(v, false), custom: dropEmpty(customFromForm(defs, v.custom)) }); void list.reload() }}>
        <ContactFields defs={defs} />
      </FormDrawer>
    </>
  )
}

/** Các ô nhập hồ sơ khách, dùng chung cho thêm và sửa. Tên trường trùng tên trường API để gắn lỗi từ server. */
export function ContactFields({ defs }: { defs: CustomFieldDef[] }) {
  // P2: rời ô SĐT thì kiểm tra ngay SĐT đã thuộc khách người khác phụ trách chưa (không đợi bấm Lưu)
  const [taken, setTaken] = useState<string | null>(null)
  const checkPhone = async (phone: string) => {
    if (phone.replace(/\D/g, '').length < 9) { setTaken(null); return }
    const r = await api.get<{ taken: boolean; message: string | null }>('/contacts/phone-owner', { params: { phone } }).catch(() => undefined)
    setTaken(r?.data.taken ? r.data.message : null)
  }
  return <>
    <Form.Item name="fullName" label="Họ tên" rules={[{ required: true, message: 'Nhập họ tên' }]}><Input autoFocus /></Form.Item>
    <Form.Item name="phone" label="Số điện thoại" validateStatus={taken ? 'warning' : undefined} help={taken ? <span className="contact-phone-taken">{taken}</span> : undefined}>
      <Input onBlur={(e) => void checkPhone(e.target.value)} onChange={() => taken && setTaken(null)} />
    </Form.Item>
    <Form.Item name="email" label="Email" rules={[{ type: 'email', message: 'Email không hợp lệ' }]}><Input /></Form.Item>
    <Form.Item name="tags" label="Nhãn"><Select mode="tags" tokenSeparators={[',']} placeholder="Gõ rồi Enter" /></Form.Item>
    <ContactExtraFields />
    <CustomFieldInputs defs={defs} />
  </>
}

const dropEmpty = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null))

/** Bộ lọc trên URL. Các khóa ngoài tag và segmentId cũng là bộ lọc lưu được thành phân khúc. */
const SEGMENT_KEYS = ['tags', 'source', 'gender', 'minOrders', 'minSpentVnd', 'noOrderDays', 'createdDays', 'birthMonth', 'marketing'] as const
const FILTER_KEYS = ['tag', 'segmentId', ...SEGMENT_KEYS]
const MONTHS = Array.from({ length: 12 }, (_, i) => ({ value: String(i + 1), label: `Tháng ${i + 1}` }))

/** Chọn phân khúc, nguồn, bộ lọc nâng cao và lưu bộ lọc đang xem thành phân khúc (M2-06). */
function SegmentFilters({ list }: { list: ReturnType<typeof useServerList<Row>> }) {
  const { me } = useAuth()
  const segments = useLoad<any[]>('/segments')
  const [open, setOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [form] = Form.useForm()
  const [saveForm] = Form.useForm()
  const p = list.params
  const active = SEGMENT_KEYS.filter((k) => p[k]).length
  const current = segments.data?.find((s) => s.id === p.segmentId)
  const openAdvanced = (o: boolean) => {
    setOpen(o)
    if (o) form.setFieldsValue({ ...Object.fromEntries(SEGMENT_KEYS.map((k) => [k, p[k]])), tags: p.tags ? p.tags.split(',') : [], minOrders: p.minOrders ? Number(p.minOrders) : null,
      minSpentVnd: p.minSpentVnd ? Number(p.minSpentVnd) : null, noOrderDays: p.noOrderDays ? Number(p.noOrderDays) : null, createdDays: p.createdDays ? Number(p.createdDays) : null })
  }
  const apply = () => {
    const v = form.getFieldsValue()
    list.set(Object.fromEntries(SEGMENT_KEYS.map((k) => [k, Array.isArray(v[k]) ? v[k].join(',') : v[k] == null ? undefined : String(v[k])])))
    setOpen(false)
  }
  const filterOf = () => {
    const f: Record<string, unknown> = {}
    for (const k of SEGMENT_KEYS) if (p[k]) f[k] = k === 'tags' ? p[k].split(',') : ['source', 'gender', 'marketing'].includes(k) ? p[k] : Number(p[k])
    if (p.q) f.q = p.q
    return f
  }
  const saveSegment = async () => {
    const v = await saveForm.validateFields()
    const r = await call(api.post('/segments', { name: v.name, shared: !!v.shared, filter: filterOf() }), 'Đã lưu phân khúc')
    if (r) { setSaving(false); await segments.reload(); list.set({ segmentId: r.id, ...Object.fromEntries(SEGMENT_KEYS.map((k) => [k, undefined])), q: undefined }) }
  }
  const remove = async (id: string) => {
    if (await call(api.delete(`/segments/${id}`), 'Đã xóa phân khúc')) { if (p.segmentId === id) list.set({ segmentId: undefined }); void segments.reload() }
  }
  const canDelete = (s: any) => s.created_by === me?.userId || can(me, 'segment:manage')
  return <>
    <Select allowClear placeholder="Phân khúc" style={{ width: 220 }} value={p.segmentId} onChange={(segmentId) => list.set({ segmentId })}
      options={segments.data?.map((s) => ({ value: s.id, label: s.shared ? s.name : `${s.name} (riêng)` }))}
      optionRender={(o) => {
        const s = segments.data?.find((x) => x.id === o.value)
        return <Space style={{ width: '100%', justifyContent: 'space-between' }}><span>{o.label}</span>
          {s && canDelete(s) && <Popconfirm title={`Xóa phân khúc ${s.name}?`} okText="Xóa" cancelText="Hủy" okButtonProps={{ danger: true }} onConfirm={() => remove(s.id)}>
            <DeleteOutlined aria-label="Xóa phân khúc" onClick={(e) => e.stopPropagation()} style={{ color: 'var(--subtle)' }} /></Popconfirm>}</Space>
      }} />
    {current && <span style={{ color: 'var(--muted)', fontSize: 12 }}>{current.shared ? 'Dùng chung' : 'Của riêng anh/chị'}</span>}
    <Select allowClear placeholder="Nguồn" style={{ width: 150 }} value={p.source} options={SOURCE_OPTIONS} onChange={(source) => list.set({ source })} />
    <Popover trigger="click" open={open} onOpenChange={openAdvanced} placement="bottomRight" title="Lọc nâng cao" content={
      <Form form={form} layout="vertical" style={{ width: 360 }} size="small">
        <Form.Item name="tags" label="Có một trong các nhãn"><Select mode="tags" tokenSeparators={[',']} placeholder="Gõ rồi Enter" /></Form.Item>
        <Row gutter={8}>
          <Col span={12}><Form.Item name="minOrders" label="Số đơn từ"><InputNumber min={0} style={{ width: '100%' }} /></Form.Item></Col>
          <Col span={12}><Form.Item name="minSpentVnd" label="Tổng chi tiêu từ (₫)"><InputNumber min={0} step={100000} style={{ width: '100%' }} /></Form.Item></Col>
          <Col span={12}><Form.Item name="noOrderDays" label="Đã mua, chưa quay lại (ngày)"><InputNumber min={1} style={{ width: '100%' }} /></Form.Item></Col>
          <Col span={12}><Form.Item name="createdDays" label="Khách mới trong (ngày)"><InputNumber min={1} style={{ width: '100%' }} /></Form.Item></Col>
          <Col span={12}><Form.Item name="birthMonth" label="Sinh nhật"><Select allowClear options={MONTHS} /></Form.Item></Col>
          <Col span={12}><Form.Item name="gender" label="Giới tính"><Select allowClear options={GENDER_OPTIONS} /></Form.Item></Col>
        </Row>
        <Form.Item name="marketing" label="Đồng ý nhận quảng cáo">
          <Select allowClear options={[{ value: 'granted', label: 'Đang đồng ý ít nhất một kênh' }, { value: 'none', label: 'Chưa đồng ý kênh nào' }]} />
        </Form.Item>
        <Space style={{ width: '100%', justifyContent: 'flex-end' }}>
          <Button onClick={() => { form.resetFields(); }}>Xóa lọc</Button>
          <Button type="primary" onClick={apply}>Áp dụng</Button>
        </Space>
      </Form>}>
      <Badge count={active} size="small"><Button icon={<FilterOutlined />}>Lọc nâng cao</Button></Badge>
    </Popover>
    {(active > 0) && <Button icon={<SaveOutlined />} onClick={() => { saveForm.resetFields(); setSaving(true) }}>Lưu phân khúc</Button>}
    <Modal title="Lưu thành phân khúc" open={saving} onOk={saveSegment} okText="Lưu" cancelText="Hủy" onCancel={() => setSaving(false)} destroyOnHidden forceRender>
      <Form form={saveForm} layout="vertical">
        <Form.Item name="name" label="Tên phân khúc" rules={[{ required: true, message: 'Nhập tên' }]}><Input autoFocus maxLength={100} placeholder="Ví dụ: Mua từ 2 lần, 90 ngày chưa quay lại" /></Form.Item>
        {can(me, 'segment:manage') && <Form.Item name="shared" valuePropName="checked"><Checkbox>Dùng chung cho cả cửa hàng</Checkbox></Form.Item>}
      </Form>
    </Modal>
  </>
}
