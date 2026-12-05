import { useState } from 'react'
import { Button, Form, Input, InputNumber, Popconfirm, Segmented, Select, Space, Switch, Tag } from 'antd'
import { DeleteOutlined, EditOutlined, PlusOutlined } from '@ant-design/icons'
import { api, call } from '../../api'
import { PageTitle } from '../../components/common'
import { GridTable } from '../../components/GridTable'
import { FIELD_TYPE_LABEL, type CustomFieldDef } from '../../data/customFields'
import { FormDrawer } from '../../templates'
import { useLoad } from '../../useLoad'

const ENTITIES = [
  { value: 'contact', label: 'Khách hàng' }, { value: 'lead', label: 'Lead' }, { value: 'deal', label: 'Cơ hội' }, { value: 'order', label: 'Đơn hàng' },
]

/** Bỏ dấu, chữ thường, gạch dưới: gợi ý mã trường từ tên. */
const toKey = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/gi, 'd').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').replace(/^(\d)/, 'f_$1').slice(0, 40)

/** Trường tùy biến: cửa hàng tự thêm thông tin riêng (ngày sinh, size, nguồn biết đến...) cho khách, lead, cơ hội, đơn. */
export default function CustomFields() {
  const [entity, setEntity] = useState('contact')
  const { data, loading, reload } = useLoad<CustomFieldDef[]>('/custom-fields', { entity })
  const [edit, setEdit] = useState<CustomFieldDef | 'new' | null>(null)
  const [form] = Form.useForm()
  const type = Form.useWatch('type', form)
  const isNew = edit === 'new'
  return (
    <>
      <PageTitle title="Trường tùy biến" sub="Thêm ô thông tin riêng của cửa hàng; hiện ở form, hồ sơ, bảng danh sách và tệp Excel"
        extra={<>
          <Segmented value={entity} onChange={(v) => setEntity(String(v))} options={ENTITIES} />
          <Button type="primary" icon={<PlusOutlined />} onClick={() => setEdit('new')}>Thêm trường</Button>
        </>} />
      <GridTable gridKey="custom-fields" rowKey="id" size="small" loading={loading} dataSource={data} pagination={false}
        columns={[
          { key: 'label', title: 'Tên trường', dataIndex: 'label' },
          { key: 'key', title: 'Mã', dataIndex: 'key', width: 160, render: (v) => <code>{v}</code> },
          { key: 'type', title: 'Kiểu', dataIndex: 'type', width: 120, render: (t: CustomFieldDef['type']) => FIELD_TYPE_LABEL[t] },
          { key: 'options', title: 'Lựa chọn', dataIndex: 'options', render: (o: string[]) => o.map((x) => <Tag key={x}>{x}</Tag>) },
          { key: 'required', title: 'Bắt buộc', dataIndex: 'required', width: 90, render: (v) => (v ? 'Có' : '') },
          ...(entity === 'contact' ? [{ key: 'sensitive', title: 'Nhạy cảm', dataIndex: 'sensitive', width: 100, render: (v: boolean) => (v ? <Tag color="red">Nhạy cảm</Tag> : '') }] : []),
          { key: 'position', title: 'Thứ tự', dataIndex: 'position', width: 80, align: 'right' },
          { key: 'act', width: 100, render: (_, r: CustomFieldDef) => <Space>
            <Button size="small" icon={<EditOutlined />} onClick={() => setEdit(r)} />
            <Popconfirm title={`Xóa trường "${r.label}"?`} description="Dữ liệu đã nhập không mất nhưng sẽ không hiện nữa." okText="Xóa" cancelText="Hủy"
              onConfirm={() => call(api.delete(`/admin/custom-fields/${r.id}`), 'Đã xóa trường').then(reload)}>
              <Button size="small" danger icon={<DeleteOutlined />} />
            </Popconfirm>
          </Space> },
        ]} />
      <FormDrawer form={form} open={!!edit} title={isNew ? 'Thêm trường' : 'Sửa trường'} onClose={() => setEdit(null)}
        initialValues={edit && edit !== 'new' ? edit : { type: 'text', options: [], required: false, sensitive: false, position: (data?.length ?? 0) + 1 }}
        onSubmit={async (v: any) => { await api.put('/admin/custom-fields', { ...v, entity, options: v.options ?? [] }); void reload() }}>
        <Form.Item name="label" label="Tên trường" rules={[{ required: true, message: 'Nhập tên trường' }]}>
          <Input autoFocus onChange={(e) => { if (isNew) form.setFieldValue('key', toKey(e.target.value)) }} />
        </Form.Item>
        <Form.Item name="key" label="Mã (dùng trong API, không đổi được)" rules={[{ required: true, pattern: /^[a-z][a-z0-9_]{0,39}$/, message: 'Chữ thường không dấu, số, gạch dưới' }]}>
          <Input disabled={!isNew} />
        </Form.Item>
        <Form.Item name="type" label="Kiểu" extra={!isNew ? 'Không đổi kiểu của trường đã tạo' : undefined}>
          <Select disabled={!isNew} options={Object.entries(FIELD_TYPE_LABEL).map(([value, label]) => ({ value, label }))} />
        </Form.Item>
        {(type === 'select' || type === 'multiselect') && (
          <Form.Item name="options" label="Các lựa chọn" rules={[{ required: true, message: 'Nhập ít nhất một lựa chọn' }]}>
            <Select mode="tags" tokenSeparators={[',']} placeholder="Gõ rồi Enter" />
          </Form.Item>
        )}
        <Form.Item name="required" label="Bắt buộc khi nhân viên tạo mới" valuePropName="checked"><Switch /></Form.Item>
        {entity === 'contact' && <Form.Item name="sensitive" label="Nhạy cảm (sức khỏe, dị ứng)" valuePropName="checked"
          extra="Chỉ vai trò có quyền xem trường nhạy cảm mới thấy; mỗi lần xem được ghi nhật ký; không xuất Excel và không gửi cho AI.">
          <Switch />
        </Form.Item>}
        <Form.Item name="position" label="Thứ tự hiển thị"><InputNumber min={0} max={1000} /></Form.Item>
      </FormDrawer>
    </>
  )
}
