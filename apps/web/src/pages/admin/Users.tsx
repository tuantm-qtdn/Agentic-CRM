import { useState } from 'react'
import { OnDutyDot } from '../../presence'
import { Alert, Button, Descriptions, Dropdown, Form, Input, Modal, Select, Space, Spin } from 'antd'
import { LockOutlined, MailOutlined, MoreOutlined, PlusOutlined, UnlockOutlined, UserDeleteOutlined } from '@ant-design/icons'
import { api, call } from '../../api'
import { useAuth } from '../../auth'
import { PageTitle } from '../../components/common'
import { GridTable } from '../../components/GridTable'
import { dt, num, StatusTag } from '../../format'
import { USER_STATUS } from '../../permissions'
import { useLoad } from '../../useLoad'

type User = {
  onDuty?: boolean
  id: string; email: string; full_name: string; phone: string | null; role: string; branch_id: string | null; team_id: string | null
  status: string; last_login_at: string | null; invited_at: string | null; invite_expires_at: string | null; left_at: string | null
}
type Team = { id: string; branch_id: string; name: string; leader_id: string | null; userCount: number }
type Handover = { contacts: number; leads: number; deals: number; tasks: number; conversations: number }

const HANDOVER_LABEL: [keyof Handover, string][] = [
  ['contacts', 'Khách hàng'], ['leads', 'Lead đang mở'], ['deals', 'Cơ hội đang mở'], ['tasks', 'Việc chưa xong'], ['conversations', 'Hội thoại đang gán'],
]

/** Người dùng của cửa hàng: mời nhân viên, đổi vai trò, chi nhánh, nhóm, khóa và mở khóa, cho nghỉ việc kèm bàn giao. */
export default function Users() {
  const { me } = useAuth()
  const [filter, setFilter] = useState<{ q?: string; role?: string; branchId?: string; teamId?: string; status?: string }>({})
  const users = useLoad<User[]>('/admin/users', filter)
  const roles = useLoad<any[]>('/admin/roles')
  const branches = useLoad<any[]>('/admin/branches')
  const teams = useLoad<Team[]>('/admin/teams')
  const [edit, setEdit] = useState<User | 'new' | null>(null)
  const [leaving, setLeaving] = useState<User | null>(null)
  const [form] = Form.useForm()
  const formBranch = Form.useWatch('branchId', form)
  const roleName = (k: string) => roles.data?.find((r) => r.key === k)?.name ?? k
  const branchName = (id: string | null) => (id ? branches.data?.find((b) => b.id === id)?.name ?? '—' : 'Không thuộc chi nhánh')
  const teamName = (id: string | null) => (id ? teams.data?.find((t) => t.id === id)?.name ?? '—' : '—')
  const roleOptions = roles.data?.filter((r) => r.key !== 'workflow').map((r) => ({ value: r.key, label: r.name }))
  const branchOptions = [{ value: '', label: 'Không thuộc chi nhánh' }, ...(branches.data?.map((b) => ({ value: b.id, label: b.name })) ?? [])]
  // Nhóm luôn nằm trong một chi nhánh: chỉ cho chọn nhóm của chi nhánh đang chọn
  const teamOptions = [{ value: '', label: 'Không thuộc nhóm' }, ...(teams.data?.filter((t) => t.branch_id === formBranch).map((t) => ({ value: t.id, label: t.name })) ?? [])]
  const reloadAll = () => { void users.reload(); void roles.reload(); void branches.reload(); void teams.reload() }

  const open = (u: User | 'new') => {
    setEdit(u)
    form.setFieldsValue(u === 'new'
      ? { email: '', fullName: '', phone: '', role: 'sales', branchId: '', teamId: '' }
      : { email: u.email, fullName: u.full_name, phone: u.phone ?? '', role: u.role, branchId: u.branch_id ?? '', teamId: u.team_id ?? '' })
  }
  const save = async () => {
    const v = await form.validateFields()
    const body = { fullName: v.fullName, phone: v.phone || null, role: v.role, branchId: v.branchId || null, teamId: (v.branchId && v.teamId) || null }
    const r = edit === 'new'
      ? await call(api.post('/admin/users', { ...body, email: v.email }), 'Đã gửi lời mời')
      : await call(api.patch(`/admin/users/${(edit as User).id}`, body), 'Đã lưu')
    if (r) { setEdit(null); reloadAll() }
  }
  const setStatus = (u: User, status: 'active' | 'locked') =>
    Modal.confirm({
      title: status === 'locked' ? `Khóa tài khoản ${u.full_name}?` : `Mở khóa ${u.full_name}?`,
      content: status === 'locked' ? 'Người này sẽ bị đăng xuất và không đăng nhập được nữa (hiệu lực trong vòng 30 giây). Khách và việc vẫn giữ nguyên; nếu nhân viên nghỉ hẳn, dùng "Cho nghỉ việc" để bàn giao.' : undefined,
      okText: status === 'locked' ? 'Khóa' : 'Mở khóa', okButtonProps: { danger: status === 'locked' }, cancelText: 'Hủy',
      onOk: () => call(api.patch(`/admin/users/${u.id}`, { status }), 'Đã cập nhật').then(() => users.reload()),
    })
  const resend = (u: User) => call(api.post(`/admin/users/${u.id}/resend-invite`), 'Đã gửi lại lời mời, hạn thêm 7 ngày').then(() => users.reload())

  const actions = (u: User) => {
    if (u.id === me?.userId || u.status === 'left') return null
    const items = [
      ...(u.status === 'invited' || u.status === 'expired' ? [{ key: 'resend', icon: <MailOutlined />, label: 'Gửi lại lời mời', onClick: () => resend(u) }] : []),
      u.status === 'locked'
        ? { key: 'unlock', icon: <UnlockOutlined />, label: 'Mở khóa', onClick: () => setStatus(u, 'active') }
        : { key: 'lock', icon: <LockOutlined />, label: 'Khóa tài khoản', onClick: () => setStatus(u, 'locked') },
      { type: 'divider' as const },
      { key: 'leave', icon: <UserDeleteOutlined />, label: 'Cho nghỉ việc…', danger: true, onClick: () => setLeaving(u) },
    ]
    return <Dropdown trigger={['click']} menu={{ items }}><Button size="small" icon={<MoreOutlined />} aria-label="Thao tác" /></Dropdown>
  }

  return (
    <>
      <PageTitle title="Người dùng" sub="Nhân viên được mời sẽ kích hoạt tài khoản ở lần đăng nhập đầu tiên; lời mời có hạn 7 ngày"
        extra={<Button type="primary" icon={<PlusOutlined />} onClick={() => open('new')}>Mời nhân viên</Button>} />
      <Space wrap style={{ marginBottom: 12 }}>
        <Input.Search allowClear placeholder="Tìm tên, email, số điện thoại" style={{ width: 280 }} onSearch={(q) => setFilter({ ...filter, q: q || undefined })} />
        <Select allowClear placeholder="Vai trò" style={{ width: 180 }} options={roleOptions} onChange={(role) => setFilter({ ...filter, role })} />
        <Select allowClear placeholder="Chi nhánh" style={{ width: 180 }} options={branches.data?.map((b) => ({ value: b.id, label: b.name }))}
          onChange={(branchId) => setFilter({ ...filter, branchId, teamId: undefined })} />
        <Select allowClear placeholder="Nhóm" style={{ width: 180 }} value={filter.teamId}
          options={teams.data?.filter((t) => !filter.branchId || t.branch_id === filter.branchId).map((t) => ({ value: t.id, label: t.name }))}
          onChange={(teamId) => setFilter({ ...filter, teamId })} />
        <Select allowClear placeholder="Trạng thái" style={{ width: 170 }} options={Object.entries(USER_STATUS).map(([value, [label]]) => ({ value, label }))} onChange={(status) => setFilter({ ...filter, status })} />
      </Space>
      <GridTable gridKey="admin-users" rowKey="id" size="small" loading={users.loading} dataSource={users.data} pagination={{ pageSize: 50, showSizeChanger: false }}
        columns={[
          { key: 'full_name', title: 'Họ tên', dataIndex: 'full_name', render: (v, u: User) => u.status === 'left' ? v : <Space size={6}><OnDutyDot on={u.onDuty} /><a onClick={() => open(u)}>{v}</a></Space> },
          { key: 'email', title: 'Email', dataIndex: 'email' },
          { key: 'phone', title: 'Số điện thoại', dataIndex: 'phone', width: 130 },
          { key: 'role', title: 'Vai trò', dataIndex: 'role', width: 170, render: roleName },
          { key: 'branch_id', title: 'Chi nhánh', dataIndex: 'branch_id', width: 170, render: branchName },
          { key: 'team_id', title: 'Nhóm', dataIndex: 'team_id', width: 150, render: teamName },
          { key: 'status', title: 'Trạng thái', dataIndex: 'status', width: 150, render: (v) => <StatusTag map={USER_STATUS} value={v} /> },
          { key: 'last_login_at', title: 'Đăng nhập gần nhất', dataIndex: 'last_login_at', width: 160, render: dt },
          { key: 'act', width: 56, render: (_, u: User) => actions(u) },
        ]} />
      <Modal title={edit === 'new' ? 'Mời nhân viên' : 'Sửa người dùng'} open={!!edit} onOk={save} okText={edit === 'new' ? 'Gửi lời mời' : 'Lưu'} onCancel={() => setEdit(null)} cancelText="Hủy" destroyOnHidden forceRender>
        <Form form={form} layout="vertical" onValuesChange={(c) => { if ('branchId' in c) form.setFieldValue('teamId', '') }}>
          <Form.Item name="email" label="Email" rules={[{ required: true, type: 'email', message: 'Nhập email hợp lệ' }]}><Input disabled={edit !== 'new'} /></Form.Item>
          <Form.Item name="fullName" label="Họ tên" rules={[{ required: true, message: 'Nhập họ tên' }]}><Input /></Form.Item>
          <Form.Item name="phone" label="Số điện thoại"><Input /></Form.Item>
          <Form.Item name="role" label="Vai trò" rules={[{ required: true }]}><Select options={roleOptions} disabled={edit !== 'new' && (edit as User)?.id === me?.userId} /></Form.Item>
          <Form.Item name="branchId" label="Chi nhánh"><Select options={branchOptions} /></Form.Item>
          <Form.Item name="teamId" label="Nhóm" extra={formBranch ? undefined : 'Chọn chi nhánh trước để xếp vào nhóm'}><Select options={teamOptions} disabled={!formBranch} /></Form.Item>
        </Form>
      </Modal>
      {leaving && <Offboard user={leaving} onClose={(done) => { setLeaving(null); if (done) reloadAll() }} />}
    </>
  )
}

/** Cho nhân viên nghỉ việc: xem trước số bản ghi, chọn người nhận, chuyển hết trong một lần rồi khóa vĩnh viễn. */
function Offboard({ user, onClose }: { user: User; onClose: (done: boolean) => void }) {
  const all = useLoad<User[]>('/admin/users')
  const preview = useLoad<Handover>(`/admin/users/${user.id}/handover`)
  const [to, setTo] = useState<string>()
  const [busy, setBusy] = useState(false)
  const receivers = (all.data ?? []).filter((u) => u.id !== user.id && (u.status === 'active' || u.status === 'invited'))
    // Ưu tiên người cùng nhóm, rồi cùng chi nhánh
    .sort((a, b) => Number(b.team_id === user.team_id && !!user.team_id) - Number(a.team_id === user.team_id && !!user.team_id)
      || Number(b.branch_id === user.branch_id) - Number(a.branch_id === user.branch_id) || a.full_name.localeCompare(b.full_name, 'vi'))
  const submit = async () => {
    if (!to) return
    setBusy(true)
    const r = await call(api.post(`/admin/users/${user.id}/offboard`, { handoverTo: to }), `${user.full_name} đã nghỉ việc, dữ liệu đã bàn giao`)
    setBusy(false)
    if (r) onClose(true)
  }
  return (
    <Modal open title={`Cho ${user.full_name} nghỉ việc`} okText="Bàn giao và cho nghỉ" okButtonProps={{ danger: true, disabled: !to, loading: busy }}
      cancelText="Hủy" onOk={submit} onCancel={() => onClose(false)}>
      <Alert type="warning" showIcon style={{ marginBottom: 12 }}
        title="Tài khoản sẽ bị khóa vĩnh viễn ở cửa hàng này. Lịch sử cũ vẫn giữ tên người này; có thể mời lại sau nếu cần." />
      <div style={{ marginBottom: 6 }}>Sẽ chuyển sang người nhận:</div>
      {preview.loading || !preview.data ? <Spin /> : (
        <Descriptions size="small" bordered column={1} style={{ marginBottom: 12 }}
          items={HANDOVER_LABEL.map(([k, label]) => ({ key: k, label, children: num(preview.data![k]) }))} />
      )}
      <Select showSearch optionFilterProp="label" placeholder="Chọn người nhận bàn giao" style={{ width: '100%' }} value={to} onChange={setTo}
        options={receivers.map((u) => ({ value: u.id, label: `${u.full_name} (${u.email})` }))} />
    </Modal>
  )
}
