import { useState } from 'react'
import { Button, Form, Input, Modal, Select, Space, Tooltip } from 'antd'
import { LockOutlined, PlusOutlined, UnlockOutlined } from '@ant-design/icons'
import { api, call } from '../../api'
import { useAuth } from '../../auth'
import { PageTitle } from '../../components/common'
import { GridTable } from '../../components/GridTable'
import { dt, StatusTag } from '../../format'
import { USER_STATUS } from '../../permissions'
import { useLoad } from '../../useLoad'

type User = { id: string; email: string; full_name: string; phone: string | null; role: string; branch_id: string | null; status: string; last_login_at: string | null; invited_at: string | null }

/** Người dùng của cửa hàng: mời nhân viên, đổi vai trò/chi nhánh, khóa và mở khóa. */
export default function Users() {
  const { me } = useAuth()
  const [filter, setFilter] = useState<{ q?: string; role?: string; branchId?: string; status?: string }>({})
  const users = useLoad<User[]>('/admin/users', filter)
  const roles = useLoad<any[]>('/admin/roles')
  const branches = useLoad<any[]>('/admin/branches')
  const [edit, setEdit] = useState<User | 'new' | null>(null)
  const [form] = Form.useForm()
  const roleName = (k: string) => roles.data?.find((r) => r.key === k)?.name ?? k
  const branchName = (id: string | null) => (id ? branches.data?.find((b) => b.id === id)?.name ?? '—' : 'Không thuộc chi nhánh')
  const roleOptions = roles.data?.map((r) => ({ value: r.key, label: r.name }))
  const branchOptions = [{ value: '', label: 'Không thuộc chi nhánh' }, ...(branches.data?.map((b) => ({ value: b.id, label: b.name })) ?? [])]

  const open = (u: User | 'new') => {
    setEdit(u)
    form.setFieldsValue(u === 'new' ? { email: '', fullName: '', phone: '', role: 'sales', branchId: '' } : { email: u.email, fullName: u.full_name, phone: u.phone ?? '', role: u.role, branchId: u.branch_id ?? '' })
  }
  const save = async () => {
    const v = await form.validateFields()
    const body = { fullName: v.fullName, phone: v.phone || null, role: v.role, branchId: v.branchId || null }
    const r = edit === 'new'
      ? await call(api.post('/admin/users', { ...body, email: v.email }), 'Đã gửi lời mời')
      : await call(api.patch(`/admin/users/${(edit as User).id}`, body), 'Đã lưu')
    if (r) { setEdit(null); void users.reload(); void roles.reload(); void branches.reload() }
  }
  const setStatus = (u: User, status: 'active' | 'locked') =>
    Modal.confirm({
      title: status === 'locked' ? `Khóa tài khoản ${u.full_name}?` : `Mở khóa ${u.full_name}?`,
      content: status === 'locked' ? 'Người này sẽ bị đăng xuất và không đăng nhập được nữa (hiệu lực trong vòng 30 giây).' : undefined,
      okText: status === 'locked' ? 'Khóa' : 'Mở khóa', okButtonProps: { danger: status === 'locked' }, cancelText: 'Hủy',
      onOk: () => call(api.patch(`/admin/users/${u.id}`, { status }), 'Đã cập nhật').then(() => users.reload()),
    })

  return (
    <>
      <PageTitle title="Người dùng" sub="Nhân viên được mời sẽ kích hoạt tài khoản ở lần đăng nhập đầu tiên"
        extra={<Button type="primary" icon={<PlusOutlined />} onClick={() => open('new')}>Mời nhân viên</Button>} />
      <Space wrap style={{ marginBottom: 12 }}>
        <Input.Search allowClear placeholder="Tìm tên, email, số điện thoại" style={{ width: 280 }} onSearch={(q) => setFilter({ ...filter, q: q || undefined })} />
        <Select allowClear placeholder="Vai trò" style={{ width: 200 }} options={roleOptions} onChange={(role) => setFilter({ ...filter, role })} />
        <Select allowClear placeholder="Chi nhánh" style={{ width: 200 }} options={branches.data?.map((b) => ({ value: b.id, label: b.name }))} onChange={(branchId) => setFilter({ ...filter, branchId })} />
        <Select allowClear placeholder="Trạng thái" style={{ width: 170 }} options={Object.entries(USER_STATUS).map(([value, [label]]) => ({ value, label }))} onChange={(status) => setFilter({ ...filter, status })} />
      </Space>
      <GridTable gridKey="admin-users" rowKey="id" size="small" loading={users.loading} dataSource={users.data} pagination={{ pageSize: 50, showSizeChanger: false }}
        columns={[
          { key: 'full_name', title: 'Họ tên', dataIndex: 'full_name', render: (v, u: User) => <a onClick={() => open(u)}>{v}</a> },
          { key: 'email', title: 'Email', dataIndex: 'email' },
          { key: 'phone', title: 'Số điện thoại', dataIndex: 'phone', width: 130 },
          { key: 'role', title: 'Vai trò', dataIndex: 'role', width: 180, render: roleName },
          { key: 'branch_id', title: 'Chi nhánh', dataIndex: 'branch_id', width: 180, render: branchName },
          { key: 'status', title: 'Trạng thái', dataIndex: 'status', width: 140, render: (v) => <StatusTag map={USER_STATUS} value={v} /> },
          { key: 'last_login_at', title: 'Đăng nhập gần nhất', dataIndex: 'last_login_at', width: 160, render: dt },
          { key: 'act', width: 60, render: (_, u: User) => u.id !== me?.userId && (u.status === 'locked'
            ? <Tooltip title="Mở khóa"><Button size="small" icon={<UnlockOutlined />} onClick={() => setStatus(u, 'active')} /></Tooltip>
            : <Tooltip title="Khóa tài khoản"><Button size="small" danger icon={<LockOutlined />} onClick={() => setStatus(u, 'locked')} /></Tooltip>) },
        ]} />
      <Modal title={edit === 'new' ? 'Mời nhân viên' : 'Sửa người dùng'} open={!!edit} onOk={save} okText={edit === 'new' ? 'Gửi lời mời' : 'Lưu'} onCancel={() => setEdit(null)} cancelText="Hủy" destroyOnHidden forceRender>
        <Form form={form} layout="vertical">
          <Form.Item name="email" label="Email" rules={[{ required: true, type: 'email', message: 'Nhập email hợp lệ' }]}><Input disabled={edit !== 'new'} /></Form.Item>
          <Form.Item name="fullName" label="Họ tên" rules={[{ required: true, message: 'Nhập họ tên' }]}><Input /></Form.Item>
          <Form.Item name="phone" label="Số điện thoại"><Input /></Form.Item>
          <Form.Item name="role" label="Vai trò" rules={[{ required: true }]}><Select options={roleOptions} disabled={edit !== 'new' && (edit as User)?.id === me?.userId} /></Form.Item>
          <Form.Item name="branchId" label="Chi nhánh"><Select options={branchOptions} /></Form.Item>
        </Form>
      </Modal>
    </>
  )
}
