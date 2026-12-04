import { useState } from 'react'
import { Button, Form, Input, Select, Tag } from 'antd'
import { DownloadOutlined, PlusOutlined, UploadOutlined } from '@ant-design/icons'
import { Link } from 'react-router-dom'
import { api, download } from '../api'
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
  const list = useServerList<Row>('/contacts', { filters: ['tag'] })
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
    { key: 'full_name', title: 'Họ tên', dataIndex: 'full_name', width: 240, sortable: true, render: (v, r) => <Link to={`/contacts/${r.id}`}>{v}</Link> },
    { key: 'phone', title: 'Số điện thoại', dataIndex: 'phone', width: 140 },
    { key: 'email', title: 'Email', dataIndex: 'email' },
    { key: 'tags', title: 'Nhãn', dataIndex: 'tags', render: (t: string[]) => t?.map((x) => <Tag key={x}>{x}</Tag>) },
    { key: 'owner_name', title: 'Phụ trách', dataIndex: 'owner_name', width: 160, render: (v) => v ?? '—' },
    { key: 'created_at', title: 'Ngày tạo', dataIndex: 'created_at', width: 150, sortable: true, render: dt },
    { key: 'updated_at', title: 'Cập nhật', dataIndex: 'updated_at', width: 150, sortable: true, render: dt },
    ...customColumns<Row>(defs),
  ]
  return (
    <>
      <ListPage title="Khách hàng" sub="Tìm theo tên (có hoặc không dấu), số điện thoại, email" gridKey="contacts" list={list} columns={columns}
        searchPlaceholder="Tìm khách hàng"
        filters={<Input allowClear placeholder="Lọc theo nhãn" style={{ width: 160 }} defaultValue={list.params.tag}
          onPressEnter={(e) => list.set({ tag: (e.target as HTMLInputElement).value.trim() })}
          onChange={(e) => { if (!e.target.value) list.set({ tag: undefined }) }} />}
        actions={<>
          {can(me, 'contact:export') && <Button icon={<DownloadOutlined />} loading={exporting} onClick={exportXlsx}>Xuất Excel</Button>}
          {can(me, 'contact:import') && <Button icon={<UploadOutlined />} onClick={() => setImporting(true)}>Nhập Excel</Button>}
          {can(me, 'contact:write') && <Button type="primary" icon={<PlusOutlined />} onClick={() => setOpen(true)}>Thêm khách</Button>}
        </>} />
      <ImportModal open={importing} onClose={() => setImporting(false)} onDone={() => void list.reload()} />
      <FormDrawer title="Thêm khách hàng" open={open} onClose={() => setOpen(false)}
        onSubmit={async (v: any) => { await api.post('/contacts', { fullName: v.fullName, phone: v.phone || undefined, email: v.email || undefined, tags: v.tags, custom: dropEmpty(customFromForm(defs, v.custom)) }); void list.reload() }}>
        <ContactFields defs={defs} />
      </FormDrawer>
    </>
  )
}

/** Các ô nhập hồ sơ khách, dùng chung cho thêm và sửa. Tên trường trùng tên trường API để gắn lỗi từ server. */
export function ContactFields({ defs }: { defs: CustomFieldDef[] }) {
  return <>
    <Form.Item name="fullName" label="Họ tên" rules={[{ required: true, message: 'Nhập họ tên' }]}><Input autoFocus /></Form.Item>
    <Form.Item name="phone" label="Số điện thoại"><Input /></Form.Item>
    <Form.Item name="email" label="Email" rules={[{ type: 'email', message: 'Email không hợp lệ' }]}><Input /></Form.Item>
    <Form.Item name="tags" label="Nhãn"><Select mode="tags" tokenSeparators={[',']} placeholder="Gõ rồi Enter" /></Form.Item>
    <CustomFieldInputs defs={defs} />
  </>
}

const dropEmpty = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null))
