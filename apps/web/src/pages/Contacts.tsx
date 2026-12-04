import { useState } from 'react'
import { Button, Form, Input, Modal, Tag } from 'antd'
import { PlusOutlined } from '@ant-design/icons'
import { Link } from 'react-router-dom'
import { api, call } from '../api'
import { can, useAuth } from '../auth'
import { PageTitle } from '../components/common'
import { GridTable } from '../components/GridTable'
import { dt } from '../format'
import { useLoad } from '../useLoad'

export default function Contacts() {
  const { me } = useAuth()
  const [q, setQ] = useState('')
  const { data, loading, reload } = useLoad<any[]>('/contacts', q ? { q } : undefined)
  const [open, setOpen] = useState(false)
  const [form] = Form.useForm()
  const create = async () => {
    const v = await form.validateFields()
    const r = await call(api.post('/contacts', { fullName: v.fullName, phone: v.phone || undefined, email: v.email || undefined }), 'Đã thêm khách hàng')
    if (r) { setOpen(false); form.resetFields(); void reload() }
  }
  return (
    <>
      <PageTitle title="Khách hàng" sub="Tìm theo tên (có hoặc không dấu), số điện thoại, email"
        extra={<>
          <Input.Search allowClear placeholder="Tìm khách hàng" style={{ width: 300 }} onSearch={setQ} />
          {can(me, 'contact:write') && <Button type="primary" icon={<PlusOutlined />} onClick={() => setOpen(true)}>Thêm khách</Button>}
        </>} />
      <GridTable gridKey="contacts" rowKey="id" size="small" loading={loading} dataSource={data} pagination={{ pageSize: 50, showSizeChanger: false }}
        columns={[
          { key: 'full_name', title: 'Họ tên', dataIndex: 'full_name', render: (v, r: any) => <Link to={`/contacts/${r.id}`}>{v}</Link> },
          { key: 'phone', title: 'Số điện thoại', dataIndex: 'phone' },
          { key: 'email', title: 'Email', dataIndex: 'email' },
          { key: 'tags', title: 'Nhãn', dataIndex: 'tags', render: (t: string[]) => t?.map((x) => <Tag key={x}>{x}</Tag>) },
          { key: 'created_at', title: 'Ngày tạo', dataIndex: 'created_at', width: 150, render: dt },
        ]} />
      <Modal title="Thêm khách hàng" open={open} onOk={create} okText="Lưu" onCancel={() => setOpen(false)} cancelText="Hủy" destroyOnHidden>
        <Form form={form} layout="vertical">
          <Form.Item name="fullName" label="Họ tên" rules={[{ required: true, message: 'Nhập họ tên' }]}><Input autoFocus /></Form.Item>
          <Form.Item name="phone" label="Số điện thoại"><Input /></Form.Item>
          <Form.Item name="email" label="Email" rules={[{ type: 'email', message: 'Email không hợp lệ' }]}><Input /></Form.Item>
        </Form>
      </Modal>
    </>
  )
}
