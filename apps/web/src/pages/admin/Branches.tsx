import { useState } from 'react'
import { Button, Form, Input, Modal, Popconfirm, Space } from 'antd'
import { DeleteOutlined, EditOutlined, PlusOutlined } from '@ant-design/icons'
import { api, call } from '../../api'
import { PageTitle } from '../../components/common'
import { GridTable } from '../../components/GridTable'
import { dt, num } from '../../format'
import { useLoad } from '../../useLoad'

export default function Branches() {
  const { data, loading, reload } = useLoad<any[]>('/admin/branches')
  const [edit, setEdit] = useState<any>(null)
  const [form] = Form.useForm()
  const open = (b: any) => { setEdit(b); form.setFieldsValue({ name: b === 'new' ? '' : b.name }) }
  const save = async () => {
    const v = await form.validateFields()
    const r = edit === 'new' ? await call(api.post('/admin/branches', v), 'Đã thêm chi nhánh') : await call(api.patch(`/admin/branches/${edit.id}`, v), 'Đã lưu')
    if (r) { setEdit(null); void reload() }
  }
  return (
    <>
      <PageTitle title="Chi nhánh" sub="Dùng để giới hạn nhân viên chỉ thấy khách của chi nhánh mình (cấu hình ở Vai trò & quyền)"
        extra={<Button type="primary" icon={<PlusOutlined />} onClick={() => open('new')}>Thêm chi nhánh</Button>} />
      <GridTable gridKey="admin-branches" rowKey="id" size="small" loading={loading} dataSource={data} pagination={false} locale={{ emptyText: 'Chưa có chi nhánh' }}
        columns={[
          { key: 'name', title: 'Tên chi nhánh', dataIndex: 'name' },
          { key: 'userCount', title: 'Nhân viên', dataIndex: 'userCount', width: 120, align: 'right', render: (v) => num(v) },
          { key: 'created_at', title: 'Ngày tạo', dataIndex: 'created_at', width: 160, render: dt },
          { key: 'act', width: 100, render: (_, b: any) => <Space>
            <Button size="small" icon={<EditOutlined />} onClick={() => open(b)} />
            <Popconfirm title={`Xóa chi nhánh ${b.name}?`} okText="Xóa" okButtonProps={{ danger: true }} cancelText="Hủy"
              onConfirm={() => call(api.delete(`/admin/branches/${b.id}`), 'Đã xóa').then(reload)}><Button size="small" danger icon={<DeleteOutlined />} /></Popconfirm>
          </Space> },
        ]} />
      <Modal title={edit === 'new' ? 'Thêm chi nhánh' : 'Sửa chi nhánh'} open={!!edit} onOk={save} okText="Lưu" onCancel={() => setEdit(null)} cancelText="Hủy" destroyOnHidden forceRender>
        <Form form={form} layout="vertical"><Form.Item name="name" label="Tên chi nhánh" rules={[{ required: true, message: 'Nhập tên' }]}><Input autoFocus /></Form.Item></Form>
      </Modal>
    </>
  )
}
