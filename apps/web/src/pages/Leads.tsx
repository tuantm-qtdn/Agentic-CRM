import { useState } from 'react'
import { Button, Form, Input, Modal, Select } from 'antd'
import { PlusOutlined } from '@ant-design/icons'
import { Link } from 'react-router-dom'
import { api, call } from '../api'
import { can, useAuth } from '../auth'
import { PageTitle } from '../components/common'
import { GridTable } from '../components/GridTable'
import { dt, LEAD_STATUS, StatusTag } from '../format'
import { useLoad } from '../useLoad'

export default function Leads() {
  const { me } = useAuth()
  const { data, loading, reload } = useLoad<any[]>('/leads')
  const contacts = useLoad<any[]>('/contacts')
  const [open, setOpen] = useState(false)
  const [form] = Form.useForm()
  const create = async () => {
    const v = await form.validateFields()
    if (await call(api.post('/leads', v), 'Đã tạo lead')) { setOpen(false); form.resetFields(); void reload() }
  }
  return (
    <>
      <PageTitle title="Lead" sub="Khách tiềm năng từ các kênh, AI chấm điểm và nêu lý do"
        extra={can(me, 'lead:write') && <Button type="primary" icon={<PlusOutlined />} onClick={() => setOpen(true)}>Thêm lead</Button>} />
      <GridTable gridKey="leads" rowKey="id" size="small" loading={loading} dataSource={data} pagination={{ pageSize: 50, showSizeChanger: false }}
        columns={[
          { key: 'full_name', title: 'Khách hàng', dataIndex: 'full_name', render: (v, r: any) => <Link to={`/contacts/${r.contact_id}`}>{v}</Link> },
          { key: 'source', title: 'Nguồn', dataIndex: 'source', width: 140 },
          { key: 'status', title: 'Trạng thái', dataIndex: 'status', width: 140, render: (v) => <StatusTag map={LEAD_STATUS} value={v} /> },
          { key: 'score', title: 'Điểm', dataIndex: 'score', width: 80, align: 'right', render: (v) => v ?? '—' },
          { key: 'score_reason', title: 'Lý do chấm điểm', dataIndex: 'score_reason', ellipsis: true },
          { key: 'created_at', title: 'Ngày tạo', dataIndex: 'created_at', width: 150, render: dt },
        ]} />
      <Modal title="Thêm lead" open={open} onOk={create} okText="Lưu" onCancel={() => setOpen(false)} cancelText="Hủy" destroyOnHidden>
        <Form form={form} layout="vertical" initialValues={{ source: 'manual' }}>
          <Form.Item name="contactId" label="Khách hàng" rules={[{ required: true, message: 'Chọn khách hàng' }]}>
            <Select showSearch optionFilterProp="label" options={contacts.data?.map((c) => ({ value: c.id, label: c.full_name }))} />
          </Form.Item>
          <Form.Item name="source" label="Nguồn" rules={[{ required: true }]}><Input /></Form.Item>
        </Form>
      </Modal>
    </>
  )
}
