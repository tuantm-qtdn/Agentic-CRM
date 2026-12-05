import { useState } from 'react'
import { Button, Form, Input, InputNumber, Select, Space, Switch, Tag } from 'antd'
import { EditOutlined, PlusOutlined } from '@ant-design/icons'
import { api } from '../../api'
import { PageTitle } from '../../components/common'
import { GridTable } from '../../components/GridTable'
import { FormDrawer } from '../../templates'
import { useLoad } from '../../useLoad'
import type { TaskType } from '../tasks/shared'

const COLORS = ['default', 'blue', 'cyan', 'green', 'gold', 'orange', 'red', 'magenta', 'purple', 'geekblue']
const lines = (s?: string) => String(s ?? '').split('\n').map((x) => x.trim()).filter(Boolean)

/** Loại việc của cửa hàng (T01): nạp sẵn theo ngành, cửa hàng sửa tên, kết quả khi xong, danh sách kiểm, nhắc trước hạn. */
export default function TaskTypes() {
  const { data, loading, reload } = useLoad<TaskType[]>('/tasks/types', { all: 'true' })
  const [edit, setEdit] = useState<TaskType | 'new' | null>(null)
  const cur = edit && edit !== 'new' ? edit : null
  return (
    <>
      <PageTitle title="Loại việc" sub="Dùng khi tạo việc và lịch hẹn. Kết quả khi xong giúp báo cáo tỉ lệ gọi được, khách đến."
        extra={<Button type="primary" icon={<PlusOutlined />} onClick={() => setEdit('new')}>Thêm loại</Button>} />
      <GridTable gridKey="task-types" rowKey="id" size="small" loading={loading} dataSource={data} pagination={false}
        columns={[
          { key: 'name', title: 'Tên', dataIndex: 'name', render: (v, r: TaskType) => <Tag color={r.color === 'default' ? undefined : r.color}>{v}</Tag> },
          { key: 'code', title: 'Mã', dataIndex: 'code', width: 150, render: (v) => <code>{v}</code> },
          { key: 'is_appointment', title: 'Lịch hẹn', dataIndex: 'is_appointment', width: 90, render: (v) => (v ? 'Có' : '') },
          { key: 'outcomes', title: 'Kết quả khi xong', dataIndex: 'outcomes', render: (o: string[]) => o.map((x) => <Tag key={x}>{x}</Tag>) },
          { key: 'checklist', title: 'Bước', dataIndex: 'checklist', width: 70, align: 'right', render: (c: string[]) => c.length || '' },
          { key: 'remind_before', title: 'Nhắc trước (phút)', dataIndex: 'remind_before', width: 130, render: (r: number[]) => r.join(', ') },
          { key: 'active', title: 'Dùng', dataIndex: 'active', width: 70, render: (v) => (v ? 'Bật' : <Tag>Tắt</Tag>) },
          { key: 'act', width: 60, render: (_, r: TaskType) => <Button size="small" icon={<EditOutlined />} onClick={() => setEdit(r)} /> },
        ]} />
      <FormDrawer open={!!edit} title={cur ? `Sửa loại việc: ${cur.name}` : 'Thêm loại việc'} onClose={() => setEdit(null)}
        initialValues={cur ? { ...cur, outcomes: cur.outcomes.join('\n'), checklist: cur.checklist.join('\n'), remind_before: cur.remind_before.map(String) } : { color: 'blue', active: true, is_appointment: false, remind_before: [] }}
        onSubmit={async (v: any) => {
          const body = {
            name: v.name, color: v.color, isAppointment: !!v.is_appointment, defaultMinutes: v.default_minutes ?? null, outcomes: lines(v.outcomes), checklist: lines(v.checklist),
            remindBefore: (v.remind_before ?? []).map(Number).filter((n: number) => Number.isFinite(n)), escalateAfterMinutes: v.escalate_after_minutes ?? null, active: !!v.active,
          }
          if (cur) await api.patch(`/tasks/types/${cur.id}`, body)
          else await api.post('/tasks/types', body)
          void reload()
        }}>
        <Form.Item name="name" label="Tên loại" rules={[{ required: true, message: 'Nhập tên' }]}><Input autoFocus maxLength={60} /></Form.Item>
        <Form.Item name="color" label="Màu"><Select options={COLORS.map((c) => ({ value: c, label: <Tag color={c === 'default' ? undefined : c}>{c}</Tag> }))} /></Form.Item>
        <Space>
          <Form.Item name="is_appointment" label="Là lịch hẹn với khách" valuePropName="checked"><Switch /></Form.Item>
          <Form.Item name="default_minutes" label="Thời lượng mặc định (phút)"><InputNumber min={5} max={1440} /></Form.Item>
        </Space>
        <Form.Item name="outcomes" label="Kết quả khi xong (mỗi dòng một kết quả; để trống thì không bắt chọn)"><Input.TextArea rows={3} placeholder={'Nghe máy\nKhông nghe máy'} /></Form.Item>
        <Form.Item name="checklist" label="Danh sách kiểm mẫu (mỗi dòng một bước)"><Input.TextArea rows={2} /></Form.Item>
        <Form.Item name="remind_before" label="Nhắc trước hạn (phút)" extra="Dùng cho nhắc việc, lịch hẹn ở bước sau">
          <Select mode="tags" tokenSeparators={[',', ' ']} options={['15', '30', '60', '120', '1440'].map((n) => ({ value: n, label: n }))} />
        </Form.Item>
        <Form.Item name="escalate_after_minutes" label="Báo trưởng nhóm khi trễ quá (phút làm việc)"><InputNumber min={5} max={20160} /></Form.Item>
        <Form.Item name="active" label="Đang dùng" valuePropName="checked"><Switch /></Form.Item>
      </FormDrawer>
    </>
  )
}
