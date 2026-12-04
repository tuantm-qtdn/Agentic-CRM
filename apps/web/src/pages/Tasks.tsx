import { useState } from 'react'
import { Button, DatePicker, Form, Input, Modal, Segmented, Tag } from 'antd'
import { CheckOutlined, PlusOutlined } from '@ant-design/icons'
import { api, call } from '../api'
import { can, useAuth } from '../auth'
import { PageTitle } from '../components/common'
import { GridTable } from '../components/GridTable'
import { dt, StatusTag, TASK_STATUS } from '../format'
import { useLoad } from '../useLoad'
import dayjs from 'dayjs'

export default function Tasks() {
  const { me } = useAuth()
  const [status, setStatus] = useState('open')
  const { data, loading, reload } = useLoad<any[]>('/tasks', { status })
  const [open, setOpen] = useState(false)
  const [form] = Form.useForm()
  const edit = can(me, 'task:write')
  const create = async () => {
    const v = await form.validateFields()
    if (await call(api.post('/tasks', { title: v.title, dueAt: v.dueAt?.toISOString() }), 'Đã thêm việc')) { setOpen(false); form.resetFields(); void reload() }
  }
  return (
    <>
      <PageTitle title="Công việc"
        extra={<>
          <Segmented value={status} onChange={(v) => setStatus(String(v))} options={[{ value: 'open', label: 'Đang mở' }, { value: 'done', label: 'Đã xong' }, { value: 'cancelled', label: 'Đã hủy' }]} />
          {edit && <Button type="primary" icon={<PlusOutlined />} onClick={() => setOpen(true)}>Thêm việc</Button>}
        </>} />
      <GridTable gridKey="tasks" rowKey="id" size="small" loading={loading} dataSource={data} pagination={{ pageSize: 50, showSizeChanger: false }}
        columns={[
          { key: 'title', title: 'Việc cần làm', dataIndex: 'title' },
          { key: 'due_at', title: 'Hạn', dataIndex: 'due_at', width: 150, render: (v) => <span style={{ color: v && status === 'open' && dayjs(v).isBefore(dayjs()) ? 'var(--err)' : undefined }}>{dt(v)}</span> },
          { key: 'status', title: 'Trạng thái', dataIndex: 'status', width: 120, render: (v) => <StatusTag map={TASK_STATUS} value={v} /> },
          { key: 'created_by_type', title: 'Tạo bởi', dataIndex: 'created_by_type', width: 110, render: (v) => v === 'agent' ? <Tag color="purple">AI</Tag> : 'Nhân viên' },
          { key: 'act', width: 90, render: (_, t: any) => edit && t.status === 'open' && <Button size="small" icon={<CheckOutlined />} onClick={() => call(api.post(`/tasks/${t.id}/done`, {}), 'Đã xong').then(reload)}>Xong</Button> },
        ]} />
      <Modal title="Thêm công việc" open={open} onOk={create} okText="Lưu" onCancel={() => setOpen(false)} cancelText="Hủy" destroyOnHidden>
        <Form form={form} layout="vertical">
          <Form.Item name="title" label="Việc cần làm" rules={[{ required: true, message: 'Nhập nội dung' }]}><Input autoFocus /></Form.Item>
          <Form.Item name="dueAt" label="Hạn"><DatePicker showTime format="DD/MM/YYYY HH:mm" style={{ width: '100%' }} /></Form.Item>
        </Form>
      </Modal>
    </>
  )
}
