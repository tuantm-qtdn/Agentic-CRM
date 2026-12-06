import { useState } from 'react'
import { Button, Card, Col, Descriptions, Empty, Form, Input, Popconfirm, Row, Statistic, Table } from 'antd'
import { DeleteOutlined, EditOutlined, PlusOutlined } from '@ant-design/icons'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { api, call } from '../api'
import { can, useAuth } from '../auth'
import { useCrumbTail } from '../crumb'
import { dt, num, vnd } from '../format'
import { DetailPage, FormDrawer, ListPage, useServerList, type ListColumn } from '../templates'
import { useLoad } from '../useLoad'
import { useCustomListParts } from '../data/customFields'
import { CustomFieldsCard } from '../data/customFields'
import { CreateCustomInputs, customForCreate } from '../data/customFields'

type Company = { custom?: Record<string, unknown>;
  id: string; name: string; tax_code: string | null; phone: string | null; email: string | null; address: string | null; industry: string | null
  owner_name: string | null; contact_count: number; created_at: string
}

/** Ô nhập công ty, dùng chung cho thêm và sửa. Tên trường trùng API để gắn lỗi từ server. */
function CompanyFields() {
  return <>
    <Form.Item name="name" label="Tên công ty" rules={[{ required: true, message: 'Nhập tên công ty' }]}><Input autoFocus maxLength={200} /></Form.Item>
    <Form.Item name="taxCode" label="Mã số thuế" rules={[{ pattern: /^\s*\d{10}(-?\d{3})?\s*$/, message: 'Mã số thuế gồm 10 hoặc 13 chữ số' }]}><Input placeholder="0101234567 hoặc 0101234567-001" /></Form.Item>
    <Row gutter={12}>
      <Col span={12}><Form.Item name="phone" label="Số điện thoại"><Input maxLength={20} /></Form.Item></Col>
      <Col span={12}><Form.Item name="email" label="Email" rules={[{ type: 'email', message: 'Email không hợp lệ' }]}><Input /></Form.Item></Col>
    </Row>
    <Form.Item name="industry" label="Ngành nghề"><Input maxLength={80} /></Form.Item>
    <Form.Item name="address" label="Địa chỉ"><Input.TextArea rows={2} maxLength={300} /></Form.Item>
  </>
}
const toApi = (v: any) => ({ name: v.name, taxCode: v.taxCode?.trim() || null, phone: v.phone || null, email: v.email || null, industry: v.industry || null, address: v.address || null })

/** Công ty (B2B, M2-07): một công ty nhiều người liên hệ. */
export default function Companies() {
  const { me } = useAuth()
  const list = useServerList<Company>('/companies', { filters: ['cf'] })
  const cfx = useCustomListParts<Company>('company', list)
  const [open, setOpen] = useState(false)
  const nav = useNavigate()
  const columns: ListColumn<Company>[] = [
    { key: 'name', title: 'Tên công ty', dataIndex: 'name', sortable: true, render: (v, r) => <Link to={`/companies/${r.id}`}>{v}</Link> },
    { key: 'tax_code', title: 'Mã số thuế', dataIndex: 'tax_code', width: 160, render: (v) => v ?? '—' },
    { key: 'industry', title: 'Ngành', dataIndex: 'industry', width: 160, render: (v) => v ?? '—' },
    { key: 'phone', title: 'Số điện thoại', dataIndex: 'phone', width: 140, render: (v) => v ?? '—' },
    { key: 'contact_count', title: 'Người liên hệ', dataIndex: 'contact_count', width: 130, align: 'right', render: (v) => num(v) },
    { key: 'owner_name', title: 'Phụ trách', dataIndex: 'owner_name', width: 160, render: (v) => v ?? '—' },
    { key: 'created_at', title: 'Ngày tạo', dataIndex: 'created_at', width: 150, sortable: true, render: dt },
  ]
  return (
    <>
      <ListPage title="Công ty" sub="Khách doanh nghiệp: một công ty có nhiều người liên hệ" gridKey="companies" list={list} columns={[...columns, ...cfx.columns]} filters={cfx.filter}
        searchPlaceholder="Tìm tên hoặc mã số thuế"
        actions={can(me, 'contact:write') && <Button type="primary" icon={<PlusOutlined />} onClick={() => setOpen(true)}>Thêm công ty</Button>} />
      <FormDrawer title="Thêm công ty" open={open} onClose={() => setOpen(false)}
        onSubmit={async (v: any) => { const r = await api.post('/companies', { ...toApi(v), custom: customForCreate(v.custom) }); nav(`/companies/${r.data.id}`) }}>
        <CompanyFields />
        <CreateCustomInputs entity="company" />
      </FormDrawer>
    </>
  )
}

/** Trang công ty: thông tin, người liên hệ, tổng đơn và cơ hội đang mở của cả công ty. */
export function CompanyDetail() {
  const { id } = useParams()
  const { me } = useAuth()
  const nav = useNavigate()
  const { data, error, loading, reload } = useLoad<any>(`/companies/${id}`)
  const [edit, setEdit] = useState(false)
  useCrumbTail(data?.name)
  const remove = async () => { if (await call(api.delete(`/companies/${id}`), 'Đã xóa công ty')) nav('/companies') }
  const overview = data && (
    <Row gutter={[16, 16]}>
      <Col span={24}>
        <Card size="small"><Row gutter={[24, 12]}>
          <Col><Statistic title="Người liên hệ" value={data.contacts.length} /></Col>
          <Col><Statistic title="Số đơn" value={data.stats.orderCount} /></Col>
          <Col><Statistic title="Tổng chi tiêu" value={vnd(data.stats.totalSpentVnd)} /></Col>
          <Col><Statistic title="Cơ hội đang mở" value={`${num(data.stats.openDeals)} · ${vnd(data.stats.openDealAmountVnd)}`} /></Col>
        </Row></Card>
      </Col>
      <Col xs={24} lg={9}>
        <Card size="small" title="Thông tin">
          <Descriptions column={1} size="small" items={[
            { label: 'Mã số thuế', children: data.tax_code ?? '—' },
            { label: 'Số điện thoại', children: data.phone ?? '—' },
            { label: 'Email', children: data.email ?? '—' },
            { label: 'Ngành', children: data.industry ?? '—' },
            { label: 'Địa chỉ', children: data.address ?? '—' },
            { label: 'Phụ trách', children: data.owner_name ?? '—' },
            { label: 'Ngày tạo', children: dt(data.created_at) },
          ]} />
          <CustomFieldsCard entity="company" recordId={data.id} values={data.custom} saveUrl={`/companies/${id}`} canWrite={!!(can(me, 'contact:write'))} onSaved={() => { void reload() }} extraBody={{ name: data.name }} />
        </Card>
      </Col>
      <Col xs={24} lg={15}>
        <Card size="small" title="Người liên hệ">
          <Table size="small" rowKey="id" dataSource={data.contacts} pagination={false}
            locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="Chưa có. Gắn khách vào công ty ở form sửa khách." /> }}
            columns={[
              { title: 'Họ tên', dataIndex: 'full_name', render: (v, c: any) => <Link to={`/contacts/${c.id}`}>{v}</Link> },
              { title: 'Số điện thoại', dataIndex: 'phone', width: 140, render: (v) => v ?? '—' },
              { title: 'Email', dataIndex: 'email', render: (v) => v ?? '—' },
            ]} />
        </Card>
      </Col>
    </Row>
  )
  return (
    <>
      <DetailPage title={data?.name} sub={data?.tax_code ? `MST ${data.tax_code}` : undefined} loading={loading} error={error}
        actions={data && <>
          {can(me, 'contact:write') && <Button icon={<EditOutlined />} onClick={() => setEdit(true)}>Sửa</Button>}
          {can(me, 'contact:delete') && <Popconfirm title={`Xóa công ty ${data.name}?`} description="Người liên hệ vẫn giữ nguyên, chỉ bỏ liên kết với công ty." okText="Xóa" cancelText="Hủy" okButtonProps={{ danger: true }} onConfirm={remove}>
            <Button danger icon={<DeleteOutlined />}>Xóa</Button></Popconfirm>}
        </>}
        tabs={[{ key: 'overview', label: 'Tổng quan', children: overview }]} />
      {data && (
        <FormDrawer title="Sửa công ty" open={edit} onClose={() => setEdit(false)}
          initialValues={{ name: data.name, taxCode: data.tax_code, phone: data.phone, email: data.email, industry: data.industry, address: data.address }}
          onSubmit={async (v: any) => { await api.patch(`/companies/${id}`, toApi(v)); void reload() }}>
          <CompanyFields />
        </FormDrawer>
      )}
    </>
  )
}
