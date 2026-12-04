import { useState } from 'react'
import { Button, Card, Form, Input, Modal, Popconfirm, Select, Space } from 'antd'
import { DeleteOutlined, EditOutlined, PlusOutlined } from '@ant-design/icons'
import { api, call } from '../../api'
import { can, useAuth } from '../../auth'
import { PageTitle } from '../../components/common'
import { GridTable } from '../../components/GridTable'
import { dt, num } from '../../format'
import { useLoad } from '../../useLoad'

type Team = { id: string; branch_id: string; name: string; leader_id: string | null; userCount: number; created_at: string }

/** Chi nhánh và nhóm: dùng để giới hạn nhân viên chỉ thấy khách của chi nhánh hoặc nhóm mình (cấu hình ở Vai trò & quyền). */
export default function Branches() {
  const { me } = useAuth()
  // Sửa chi nhánh cần quyền cài đặt; quản lý nhóm chỉ cần quyền người dùng (quản lý chi nhánh chỉ thấy chi nhánh mình)
  const canBranch = can(me, 'settings:manage')
  const { data, loading, reload } = useLoad<any[]>('/admin/branches')
  const teams = useLoad<Team[]>('/admin/teams')
  const users = useLoad<any[]>('/admin/users')
  const [edit, setEdit] = useState<any>(null)
  const [editTeam, setEditTeam] = useState<Team | 'new' | null>(null)
  const [form] = Form.useForm()
  const [teamForm] = Form.useForm()
  const teamBranch = Form.useWatch('branchId', teamForm)
  const branchName = (id: string) => data?.find((b) => b.id === id)?.name ?? '—'
  const userName = (id: string | null) => (id ? users.data?.find((u) => u.id === id)?.full_name ?? '—' : '—')

  const open = (b: any) => { setEdit(b); form.setFieldsValue({ name: b === 'new' ? '' : b.name }) }
  const save = async () => {
    const v = await form.validateFields()
    const r = edit === 'new' ? await call(api.post('/admin/branches', v), 'Đã thêm chi nhánh') : await call(api.patch(`/admin/branches/${edit.id}`, v), 'Đã lưu')
    if (r) { setEdit(null); void reload() }
  }
  const openTeam = (t: Team | 'new') => {
    setEditTeam(t)
    teamForm.setFieldsValue(t === 'new' ? { name: '', branchId: me?.branch?.id ?? data?.[0]?.id, leaderId: undefined } : { name: t.name, branchId: t.branch_id, leaderId: t.leader_id ?? undefined })
  }
  const saveTeam = async () => {
    const v = await teamForm.validateFields()
    const body = { name: v.name, branchId: v.branchId, leaderId: v.leaderId ?? null }
    const r = editTeam === 'new' ? await call(api.post('/admin/teams', body), 'Đã thêm nhóm') : await call(api.patch(`/admin/teams/${(editTeam as Team).id}`, body), 'Đã lưu')
    if (r) { setEditTeam(null); void teams.reload(); void users.reload() }
  }
  // Trưởng nhóm phải thuộc cùng chi nhánh
  const leaderOptions = users.data?.filter((u) => u.branch_id === teamBranch && (u.status === 'active' || u.status === 'invited')).map((u) => ({ value: u.id, label: u.full_name }))

  return (
    <>
      <PageTitle title="Chi nhánh và nhóm" sub="Dùng để giới hạn nhân viên chỉ thấy khách của chi nhánh hoặc nhóm mình (cấu hình ở Vai trò & quyền)"
        extra={canBranch && <Button type="primary" icon={<PlusOutlined />} onClick={() => open('new')}>Thêm chi nhánh</Button>} />
      <GridTable gridKey="admin-branches" rowKey="id" size="small" loading={loading} dataSource={data} pagination={false} locale={{ emptyText: 'Chưa có chi nhánh' }}
        columns={[
          { key: 'name', title: 'Tên chi nhánh', dataIndex: 'name' },
          { key: 'userCount', title: 'Nhân viên', dataIndex: 'userCount', width: 120, align: 'right', render: (v) => num(v) },
          { key: 'created_at', title: 'Ngày tạo', dataIndex: 'created_at', width: 160, render: dt },
          ...(canBranch ? [{ key: 'act', width: 100, render: (_: any, b: any) => <Space>
            <Button size="small" icon={<EditOutlined />} onClick={() => open(b)} />
            <Popconfirm title={`Xóa chi nhánh ${b.name}?`} okText="Xóa" okButtonProps={{ danger: true }} cancelText="Hủy"
              onConfirm={() => call(api.delete(`/admin/branches/${b.id}`), 'Đã xóa').then(reload)}><Button size="small" danger icon={<DeleteOutlined />} /></Popconfirm>
          </Space> }] : []),
        ]} />

      <Card size="small" title="Nhóm" style={{ marginTop: 20 }} extra={<Button size="small" icon={<PlusOutlined />} disabled={!data?.length} onClick={() => openTeam('new')}>Thêm nhóm</Button>}>
        <GridTable gridKey="admin-teams" rowKey="id" size="small" loading={teams.loading} dataSource={teams.data} pagination={false}
          locale={{ emptyText: 'Chưa có nhóm. Nhóm giúp trưởng nhóm thấy khách của cả nhóm mà không cần thấy toàn chi nhánh.' }}
          columns={[
            { key: 'name', title: 'Tên nhóm', dataIndex: 'name' },
            { key: 'branch_id', title: 'Chi nhánh', dataIndex: 'branch_id', width: 200, render: branchName },
            { key: 'leader_id', title: 'Trưởng nhóm', dataIndex: 'leader_id', width: 200, render: userName },
            { key: 'userCount', title: 'Thành viên', dataIndex: 'userCount', width: 110, align: 'right', render: (v) => num(v) },
            { key: 'act', width: 100, render: (_, t: Team) => <Space>
              <Button size="small" icon={<EditOutlined />} onClick={() => openTeam(t)} />
              <Popconfirm title={`Xóa nhóm ${t.name}?`} description="Thành viên sẽ rời nhóm, khách hàng không đổi người phụ trách." okText="Xóa" okButtonProps={{ danger: true }} cancelText="Hủy"
                onConfirm={() => call(api.delete(`/admin/teams/${t.id}`), 'Đã xóa nhóm').then(() => { void teams.reload(); void users.reload() })}><Button size="small" danger icon={<DeleteOutlined />} /></Popconfirm>
            </Space> },
          ]} />
      </Card>

      <Modal title={edit === 'new' ? 'Thêm chi nhánh' : 'Sửa chi nhánh'} open={!!edit} onOk={save} okText="Lưu" onCancel={() => setEdit(null)} cancelText="Hủy" destroyOnHidden forceRender>
        <Form form={form} name="branch" layout="vertical"><Form.Item name="name" label="Tên chi nhánh" rules={[{ required: true, message: 'Nhập tên' }]}><Input autoFocus /></Form.Item></Form>
      </Modal>
      <Modal title={editTeam === 'new' ? 'Thêm nhóm' : 'Sửa nhóm'} open={!!editTeam} onOk={saveTeam} okText="Lưu" onCancel={() => setEditTeam(null)} cancelText="Hủy" destroyOnHidden forceRender>
        <Form form={teamForm} name="team" layout="vertical" onValuesChange={(c) => { if ('branchId' in c) teamForm.setFieldValue('leaderId', undefined) }}>
          <Form.Item name="name" label="Tên nhóm" rules={[{ required: true, message: 'Nhập tên nhóm' }]}><Input autoFocus maxLength={80} /></Form.Item>
          <Form.Item name="branchId" label="Chi nhánh" rules={[{ required: true, message: 'Chọn chi nhánh' }]}>
            <Select showSearch optionFilterProp="label" options={data?.map((b) => ({ value: b.id, label: b.name }))} disabled={editTeam !== 'new'} />
          </Form.Item>
          <Form.Item name="leaderId" label="Trưởng nhóm" extra="Trưởng nhóm được xếp vào nhóm luôn">
            <Select allowClear showSearch optionFilterProp="label" options={leaderOptions} placeholder="Chưa chọn" />
          </Form.Item>
        </Form>
      </Modal>
    </>
  )
}
