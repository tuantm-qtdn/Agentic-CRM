import { useState } from 'react'
import { Alert, Button, Card, Form, Input, InputNumber, Popconfirm, Select, Space, Switch, Table, Tabs, Tag, Typography } from 'antd'
import { PlusOutlined } from '@ant-design/icons'
import { api, call } from '../../api'
import { can, useAuth } from '../../auth'
import { PageTitle } from '../../components/common'
import { message } from '../../feedback'
import { FormDrawer } from '../../templates'
import { useLoad } from '../../useLoad'
import type { Canned, People } from './types'

const COLORS = ['blue', 'green', 'gold', 'orange', 'red', 'magenta', 'purple', 'cyan', 'geekblue', 'lime', 'volcano', 'default']
type LabelRow = { id: string; name: string; color: string; position: number; active: boolean }
type Settings = {
  assignment: { mode: 'none' | 'round_robin' | 'least_loaded'; teamId: string | null; preferContactOwner: boolean; ownerEvenIfAway: boolean }
  sla: { enabled: boolean; firstResponseMinutes: number; nextResponseMinutes: number; businessHoursOnly: boolean; remindAssignee: boolean; escalateMultiplier: number; escalateManagers: boolean }
  autoCloseHours: number; reopenDays: number; autoReturnToAiMinutes: number | null
  outOfHours: { enabled: boolean; message: string; onlyWhenNoAi: boolean; repeatHours: number }
}

function Labels() {
  const { me } = useAuth()
  const manage = can(me, 'conversation:manage')
  const list = useLoad<LabelRow[]>('/inbox/labels', { all: '1' })
  const [edit, setEdit] = useState<Partial<LabelRow> | null>(null)
  return (
    <Card size="small" title="Nhãn hội thoại" extra={manage && <Button size="small" icon={<PlusOutlined />} onClick={() => setEdit({ color: 'blue' })}>Thêm nhãn</Button>}>
      <Table size="small" rowKey="id" pagination={false} dataSource={list.data} className="labels-table" locale={{ emptyText: 'Chưa có nhãn (ví dụ Hỏi giá, Khiếu nại, Chờ chuyển khoản)' }}
        columns={[
          { title: 'Nhãn', dataIndex: 'name', render: (v, r) => <Tag color={r.color}>{v}</Tag> },
          { title: 'Dùng', dataIndex: 'active', width: 90, render: (v, r) => <Switch size="small" checked={v} disabled={!manage} onChange={(active) => call(api.patch(`/inbox/labels/${r.id}`, { active })).then(list.reload)} /> },
          { width: 80, render: (_, r) => manage && <Button size="small" onClick={() => setEdit(r)}>Sửa</Button> },
        ]} />
      <FormDrawer title={edit?.id ? 'Sửa nhãn' : 'Thêm nhãn'} open={!!edit} onClose={() => setEdit(null)} initialValues={edit ?? {}}
        onSubmit={async (v: any) => { await (edit?.id ? api.patch(`/inbox/labels/${edit.id}`, v) : api.post('/inbox/labels', v)); message.success('Đã lưu nhãn'); void list.reload() }}>
        <Form.Item name="name" label="Tên nhãn" rules={[{ required: true, message: 'Nhập tên nhãn' }]}><Input maxLength={40} /></Form.Item>
        <Form.Item name="color" label="Màu"><Select options={COLORS.map((c) => ({ value: c, label: <Tag color={c}>{c}</Tag> }))} /></Form.Item>
      </FormDrawer>
    </Card>
  )
}

function CannedList() {
  const { me } = useAuth()
  const manage = can(me, 'conversation:manage')
  const list = useLoad<Canned[]>('/inbox/canned')
  const [edit, setEdit] = useState<Partial<Canned> | null>(null)
  const mine = (c: Canned) => c.scope === 'personal' ? c.owner_id === me?.userId : manage
  return (
    <Card size="small" title="Trả lời mẫu" extra={<Button size="small" icon={<PlusOutlined />} onClick={() => setEdit({ scope: manage ? 'shared' : 'personal' })}>Thêm mẫu</Button>}>
      <Typography.Paragraph type="secondary">Trong ô trả lời, gõ <code>/phím tắt</code> để chọn mẫu. Biến: <code>{'{ten_khach}'}</code>, <code>{'{ten_nhan_vien}'}</code>, <code>{'{ten_cua_hang}'}</code>, <code>{'{link_thanh_toan}'}</code>.</Typography.Paragraph>
      <Table size="small" rowKey="id" pagination={false} dataSource={list.data} className="canned-table" locale={{ emptyText: 'Chưa có mẫu' }}
        columns={[
          { title: 'Phím tắt', dataIndex: 'shortcut', width: 140, render: (v) => <Typography.Text code>/{v}</Typography.Text> },
          { title: 'Tiêu đề', dataIndex: 'title', width: 200 },
          { title: 'Nội dung', dataIndex: 'body', ellipsis: true },
          { title: 'Phạm vi', dataIndex: 'scope', width: 110, render: (v) => v === 'shared' ? <Tag color="blue">Dùng chung</Tag> : <Tag>Cá nhân</Tag> },
          { width: 150, render: (_, r) => mine(r) && <Space>
            <Button size="small" onClick={() => setEdit(r)}>Sửa</Button>
            <Popconfirm title="Xóa mẫu này?" okText="Xóa" cancelText="Hủy" onConfirm={() => call(api.delete(`/inbox/canned/${r.id}`), 'Đã xóa').then(list.reload)}><Button size="small" danger>Xóa</Button></Popconfirm>
          </Space> },
        ]} />
      <FormDrawer title={edit?.id ? 'Sửa mẫu' : 'Thêm mẫu trả lời'} open={!!edit} onClose={() => setEdit(null)} initialValues={edit ?? {}} width={560}
        onSubmit={async (v: any) => { await (edit?.id ? api.put(`/inbox/canned/${edit.id}`, v) : api.post('/inbox/canned', v)); message.success('Đã lưu mẫu'); void list.reload() }}>
        <Form.Item name="title" label="Tiêu đề" rules={[{ required: true, message: 'Nhập tiêu đề' }]}><Input maxLength={100} /></Form.Item>
        <Form.Item name="shortcut" label="Phím tắt (không dấu cách)" rules={[{ required: true, message: 'Nhập phím tắt' }, { pattern: /^[\p{L}\p{N}_-]+$/u, message: 'Chỉ gồm chữ, số, gạch' }]}><Input maxLength={30} prefix="/" /></Form.Item>
        <Form.Item name="body" label="Nội dung" rules={[{ required: true, message: 'Nhập nội dung' }]}><Input.TextArea rows={5} maxLength={4000} /></Form.Item>
        <Form.Item name="scope" label="Phạm vi"><Select options={[{ value: 'personal', label: 'Cá nhân (chỉ mình tôi)' }, ...(manage ? [{ value: 'shared', label: 'Dùng chung cả cửa hàng' }] : [])]} /></Form.Item>
      </FormDrawer>
    </Card>
  )
}

function SlaSettings() {
  const data = useLoad<{ common: Settings; branches: { branchId: string; settings: Settings }[] }>('/inbox/settings')
  const people = useLoad<People>('/inbox/people')
  const branches = useLoad<{ id: string; name: string }[]>('/admin/branches')
  const [scope, setScope] = useState<string>('common')
  const [form] = Form.useForm()
  const current = scope === 'common' ? data.data?.common : data.data?.branches.find((b) => b.branchId === scope)?.settings ?? data.data?.common
  const own = scope === 'common' || !!data.data?.branches.find((b) => b.branchId === scope)
  const mode = Form.useWatch(['assignment', 'mode'], form)
  if (!data.data) return null
  return (
    <Card size="small" title="Giao hội thoại, hạn phản hồi, tự đóng, ngoài giờ" className="inbox-sla">
      <Space style={{ marginBottom: 12 }} wrap>
        <span>Áp dụng cho:</span>
        <Select style={{ width: 240 }} value={scope} onChange={setScope} aria-label="Phạm vi cấu hình"
          options={[{ value: 'common', label: 'Cả cửa hàng (mặc định)' }, ...(branches.data ?? []).map((b) => ({ value: b.id, label: `Chi nhánh ${b.name}` }))]} />
        {scope !== 'common' && !own && <Tag>Đang dùng cấu hình chung</Tag>}
        {scope !== 'common' && own && <Popconfirm title="Bỏ cấu hình riêng, dùng cấu hình chung?" onConfirm={() => call(api.delete(`/inbox/settings/${scope}`), 'Đã bỏ cấu hình riêng').then(data.reload)}><Button size="small">Dùng cấu hình chung</Button></Popconfirm>}
      </Space>
      <Form key={scope + JSON.stringify(current)} form={form} layout="vertical" name="inbox-sla" initialValues={current} style={{ maxWidth: 640 }}
        onFinish={async (v) => { const r = await call(api.put(`/inbox/settings/${scope}`, { ...current, ...v, assignment: { ...current?.assignment, ...v.assignment }, sla: { ...current?.sla, ...v.sla }, outOfHours: { ...current?.outOfHours, ...v.outOfHours } }), 'Đã lưu cấu hình hộp thư'); if (r) void data.reload() }}>
        <Typography.Title level={5}>Giao hội thoại mới</Typography.Title>
        <Form.Item name={['assignment', 'preferContactOwner']} label="Khách đã có người phụ trách thì giao thẳng cho người đó" valuePropName="checked"><Switch /></Form.Item>
        <Form.Item name={['assignment', 'ownerEvenIfAway']} label="Giao cho người phụ trách khách cả khi họ đang vắng (giữ quan hệ khách quen)" valuePropName="checked"
          extra="Xoay vòng và ít việc nhất chỉ chọn người Đang trực; cả nhóm vắng thì hội thoại để trống chờ nhận."><Switch /></Form.Item>
        <Form.Item name={['assignment', 'mode']} label="Cách giao">
          <Select options={[{ value: 'none', label: 'Không tự giao, nhân viên tự nhận' }, { value: 'round_robin', label: 'Xoay vòng' }, { value: 'least_loaded', label: 'Người đang ít hội thoại nhất' }]} />
        </Form.Item>
        {mode && mode !== 'none' && <Form.Item name={['assignment', 'teamId']} label="Nhóm nhận" extra="Để trống: chia cho nhân viên bán hàng đang trực (cùng chi nhánh). Không ai trực thì hội thoại chờ nhân viên tự nhận.">
          <Select allowClear placeholder="Mọi nhân viên bán hàng đang trực" options={(people.data?.teams ?? []).map((t) => ({ value: t.id, label: t.name }))} />
        </Form.Item>}
        <Typography.Title level={5}>Hạn phản hồi (SLA)</Typography.Title>
        <Form.Item name={['sla', 'enabled']} label="Bật hạn phản hồi" valuePropName="checked"><Switch /></Form.Item>
        <Space wrap>
          <Form.Item name={['sla', 'firstResponseMinutes']} label="Phản hồi đầu trong (phút)"><InputNumber min={1} max={1440} /></Form.Item>
          <Form.Item name={['sla', 'nextResponseMinutes']} label="Trả lời tiếp trong (phút)"><InputNumber min={1} max={1440} /></Form.Item>
          <Form.Item name={['sla', 'escalateMultiplier']} label="Nhắc trưởng nhóm khi quá (lần hạn)"><InputNumber min={1} max={10} step={0.5} /></Form.Item>
        </Space>
        <Form.Item name={['sla', 'businessHoursOnly']} label="Chỉ tính giờ làm việc" valuePropName="checked"><Switch /></Form.Item>
        <Form.Item name={['sla', 'escalateManagers']} label="Nhắc cả quản lý khi quá hạn lâu" valuePropName="checked"><Switch /></Form.Item>
        <Typography.Title level={5}>Đóng, mở lại, trả lại AI</Typography.Title>
        <Space wrap>
          <Form.Item name="autoCloseHours" label="Tự đóng sau (giờ không ai nhắn, 0 = tắt)"><InputNumber min={0} max={720} /></Form.Item>
          <Form.Item name="reopenDays" label="Khách nhắn lại trong (ngày) thì mở lại hội thoại cũ"><InputNumber min={0} max={90} /></Form.Item>
          <Form.Item name="autoReturnToAiMinutes" label="Tự trả lại AI sau (phút nhân viên không trả lời, trống = tắt)"><InputNumber min={5} max={1440} /></Form.Item>
        </Space>
        <Typography.Title level={5}>Tin nhắn ngoài giờ</Typography.Title>
        <Typography.Paragraph type="secondary">Khách nhắn ngoài giờ mở cửa (cài ở Cài đặt cửa hàng) thì gửi tin báo khi nào nhân viên trả lời. Biến: <code>{'{ten_cua_hang}'}</code>, <code>{'{gio_mo_cua}'}</code> (ví dụ "8:00 sáng mai").</Typography.Paragraph>
        <Form.Item name={['outOfHours', 'enabled']} label="Bật tin nhắn ngoài giờ" valuePropName="checked"><Switch /></Form.Item>
        <Form.Item name={['outOfHours', 'message']} label="Nội dung" rules={[{ required: true, message: 'Nhập nội dung' }]}><Input.TextArea rows={3} maxLength={1000} /></Form.Item>
        <Space wrap>
          <Form.Item name={['outOfHours', 'onlyWhenNoAi']} label="Chỉ gửi khi AI không trả lời thay" valuePropName="checked"><Switch /></Form.Item>
          <Form.Item name={['outOfHours', 'repeatHours']} label="Mỗi hội thoại gửi tối đa 1 lần trong (giờ)"><InputNumber min={1} max={72} /></Form.Item>
        </Space>
        <Button type="primary" htmlType="submit">Lưu</Button>
      </Form>
    </Card>
  )
}

/** Cài đặt hộp thư: nhãn, trả lời mẫu, quy tắc giao và SLA theo chi nhánh. */
export default function InboxSettingsPage() {
  const { me } = useAuth()
  const manage = can(me, 'conversation:manage')
  return (
    <>
      <PageTitle title="Cài đặt hộp thư" sub="Nhãn, trả lời mẫu, giao hội thoại và hạn phản hồi" />
      {!manage && <Alert type="info" showIcon style={{ marginBottom: 12 }} title="Bạn tạo được mẫu trả lời cá nhân; nhãn, mẫu dùng chung và quy tắc giao do người điều phối hộp thư cài." />}
      <Tabs items={[
        { key: 'canned', label: 'Trả lời mẫu', children: <CannedList /> },
        { key: 'labels', label: 'Nhãn', children: <Labels /> },
        ...(manage ? [{ key: 'sla', label: 'Giao, hạn phản hồi, ngoài giờ', children: <SlaSettings /> }] : []),
      ]} />
    </>
  )
}
