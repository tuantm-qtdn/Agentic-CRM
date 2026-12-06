import { useState } from 'react'
import { Button, Input, Segmented, Space, Table, Tag } from 'antd'
import { PlusOutlined, BgColorsOutlined, CalculatorOutlined } from '@ant-design/icons'
import { Link, useNavigate } from 'react-router-dom'
import { api } from '../../api'
import { can, useAuth } from '../../auth'
import { PageTitle } from '../../components/common'
import { message } from '../../feedback'
import { num, vnd } from '../../format'
import { FormDrawer } from '../../templates'
import { useLoad } from '../../useLoad'
import { CreateCustomInputs, customForCreate } from '../../data/customFields'
import { PROJECT_STATUS, PROPERTY_TYPES, ProjectFields, projectFromForm, type Project } from './shared'
import { UnitStatusesModal } from './UnitStatuses'

/** BĐS 2: danh sách dự án, số căn theo trạng thái và giá trị hàng còn bán. */
export default function Projects() {
  const { me } = useAuth()
  const manage = can(me, 'product:manage')
  const nav = useNavigate()
  const [status, setStatus] = useState<string>('selling')
  const [q, setQ] = useState('')
  const list = useLoad<Project[]>('/re/projects', { status, q: q || undefined })
  const [creating, setCreating] = useState(false)
  const [statusesOpen, setStatusesOpen] = useState(false)
  return <>
    <PageTitle title="Dự án" sub="Mỗi dự án có block hoặc phân khu, bảng hàng dạng lưới theo tầng, phiên bản giá theo đợt mở bán"
      extra={<>
        <Link to="/projects/price-sheets"><Button icon={<CalculatorOutlined />} className="open-price-sheets">Phiếu tính giá</Button></Link>
        {manage && <Button icon={<BgColorsOutlined />} onClick={() => setStatusesOpen(true)} className="open-unit-statuses">Trạng thái căn</Button>}
        {manage && <Button type="primary" icon={<PlusOutlined />} onClick={() => setCreating(true)}>Thêm dự án</Button>}
      </>} />
    <Space style={{ marginBottom: 12 }} wrap>
      <Segmented value={status} onChange={(v) => setStatus(v as string)} options={[{ value: 'selling', label: 'Đang bán' }, { value: 'upcoming', label: 'Sắp mở bán' }, { value: 'closed', label: 'Đã đóng' }, { value: 'all', label: 'Tất cả' }]} />
      <Input.Search allowClear placeholder="Tên hoặc mã dự án" onSearch={setQ} style={{ width: 240 }} />
    </Space>
    <Table<Project> rowKey="id" loading={list.loading} dataSource={list.data} pagination={false} className="projects-table" scroll={{ x: 1000 }}
      onRow={(r) => ({ onClick: () => nav(`/projects/${r.id}`), style: { cursor: 'pointer' } })}
      locale={{ emptyText: manage ? 'Chưa có dự án. Bấm "Thêm dự án" rồi nhập bảng hàng từ Excel của chủ đầu tư.' : 'Chưa có dự án' }}
      columns={[
        { title: 'Mã', dataIndex: 'code', width: 80 },
        { title: 'Dự án', dataIndex: 'name', render: (v, r) => <><Link to={`/projects/${r.id}`} onClick={(e) => e.stopPropagation()}>{v}</Link>
          <div style={{ fontSize: 12, color: 'var(--muted)' }}>{[r.developer, r.location].filter(Boolean).join(' · ')}</div></> },
        { title: 'Loại hình', dataIndex: 'property_type', width: 110, render: (v) => PROPERTY_TYPES[v] ?? v },
        { title: 'Trạng thái', dataIndex: 'status', width: 120, render: (v) => <Tag color={PROJECT_STATUS[v]?.[1]}>{PROJECT_STATUS[v]?.[0] ?? v}</Tag> },
        { title: 'Số căn', dataIndex: 'units', width: 80, align: 'right', render: (v) => num(v) },
        { title: 'Còn', width: 70, align: 'right', render: (_, r) => num(r.byPhase?.open) },
        { title: 'Giữ chỗ', width: 80, align: 'right', render: (_, r) => num(r.byPhase?.held) },
        { title: 'Đã cọc', width: 80, align: 'right', render: (_, r) => num(r.byPhase?.deposited) },
        { title: 'Đã bán', width: 80, align: 'right', render: (_, r) => num(r.byPhase?.sold) },
        { title: 'Giá trị còn bán', dataIndex: 'availableValueVnd', width: 170, align: 'right', render: vnd },
      ]} />
    <FormDrawer title="Thêm dự án" open={creating} onClose={() => setCreating(false)} width={600} initialValues={{ propertyType: 'apartment', status: 'selling' }}
      onSubmit={async (v: any) => {
        const r = (await api.post('/re/projects', { ...projectFromForm(v), custom: customForCreate(v.custom) })).data
        message.success('Đã thêm dự án')
        nav(`/projects/${r.id}`)
      }}>
      <ProjectFields />
      <CreateCustomInputs entity="project" />
    </FormDrawer>
    <UnitStatusesModal open={statusesOpen} onClose={() => setStatusesOpen(false)} />
  </>
}
