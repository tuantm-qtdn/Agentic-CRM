import { useState } from 'react'
import { Button, Form, Input, Select } from 'antd'
import { PlusOutlined } from '@ant-design/icons'
import { Link } from 'react-router-dom'
import { api } from '../api'
import { can, useAuth } from '../auth'
import { dt, LEAD_STATUS, StatusTag } from '../format'
import { ContactSelect, FormDrawer, ListPage, useServerList, type ListColumn } from '../templates'

export default function Leads() {
  const { me } = useAuth()
  const list = useServerList<any>('/leads', { filters: ['status'] })
  const [open, setOpen] = useState(false)
  const columns: ListColumn<any>[] = [
    { key: 'full_name', title: 'Khách hàng', dataIndex: 'full_name', sortable: true, render: (v, r: any) => <Link to={`/contacts/${r.contact_id}`}>{v}</Link> },
    { key: 'source', title: 'Nguồn', dataIndex: 'source', width: 140 },
    { key: 'status', title: 'Trạng thái', dataIndex: 'status', width: 140, render: (v) => <StatusTag map={LEAD_STATUS} value={v} /> },
    { key: 'score', title: 'Điểm', dataIndex: 'score', width: 80, align: 'right', sortable: true, render: (v) => v ?? '—' },
    { key: 'score_reason', title: 'Lý do chấm điểm', dataIndex: 'score_reason', ellipsis: true },
    { key: 'created_at', title: 'Ngày tạo', dataIndex: 'created_at', width: 150, sortable: true, render: dt },
  ]
  return (
    <>
      <ListPage title="Lead" sub="Khách tiềm năng từ các kênh, AI chấm điểm và nêu lý do" gridKey="leads" list={list} columns={columns}
        searchPlaceholder="Tìm theo khách"
        filters={<Select allowClear placeholder="Trạng thái" style={{ width: 150 }} value={list.params.status}
          options={Object.entries(LEAD_STATUS).map(([value, [label]]) => ({ value, label }))}
          onChange={(status) => list.set({ status })} />}
        actions={can(me, 'lead:write') && <Button type="primary" icon={<PlusOutlined />} onClick={() => setOpen(true)}>Thêm lead</Button>} />
      <FormDrawer title="Thêm lead" open={open} onClose={() => setOpen(false)} initialValues={{ source: 'manual' }}
        onSubmit={async (v) => { await api.post('/leads', v); void list.reload() }}>
        <Form.Item name="contactId" label="Khách hàng" rules={[{ required: true, message: 'Chọn khách hàng' }]}><ContactSelect /></Form.Item>
        <Form.Item name="source" label="Nguồn" rules={[{ required: true }]}><Input /></Form.Item>
      </FormDrawer>
    </>
  )
}
