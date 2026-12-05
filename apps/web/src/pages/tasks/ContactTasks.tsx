import { useState } from 'react'
import { Button, Space, Tag } from 'antd'
import { PlusOutlined } from '@ant-design/icons'
import { can, useAuth } from '../../auth'
import { GridTable } from '../../components/GridTable'
import { StatusTag, TASK_PRIORITY, TASK_STATUS } from '../../format'
import { useLoad } from '../../useLoad'
import { DoneButton, DueText, isActive, SOURCE_LABEL, TaskCreateDrawer, TaskDetailDrawer, TypeTag, useTaskMeta, type Task } from './shared'

/** Tab Việc trong hồ sơ khách: việc đang mở trước, thêm việc gắn sẵn khách. */
export function ContactTasks({ contactId }: { contactId: string }) {
  const { me } = useAuth()
  const { data, loading, reload } = useLoad<Task[]>(`/contacts/${contactId}/tasks`)
  const meta = useTaskMeta()
  const [creating, setCreating] = useState(false)
  const [open, setOpen] = useState<string | null>(null)
  const edit = can(me, 'task:write')
  return (
    <>
      {edit && <div style={{ marginBottom: 8 }}><Button icon={<PlusOutlined />} onClick={() => setCreating(true)}>Thêm việc</Button></div>}
      <GridTable gridKey="contact-tasks" rowKey="id" size="small" loading={loading} dataSource={data} pagination={false}
        columns={[
          { key: 'act', width: 50, render: (_, t: Task) => edit && isActive(t) && <DoneButton task={t} onDone={reload} /> },
          { key: 'title', title: 'Việc', dataIndex: 'title', render: (v, t: Task) => <a onClick={() => setOpen(t.id)}>{v}</a> },
          { key: 'type', title: 'Loại', width: 130, render: (_, t: Task) => <TypeTag t={t} /> },
          { key: 'due', title: 'Hạn', width: 150, render: (_, t: Task) => <DueText t={t} /> },
          { key: 'status', title: 'Trạng thái', width: 160, render: (_, t: Task) => <Space size={4}><StatusTag map={TASK_STATUS} value={t.status} />{t.outcome && <Tag color="green">{t.outcome}</Tag>}</Space> },
          { key: 'priority', title: 'Ưu tiên', width: 90, render: (_, t: Task) => <StatusTag map={TASK_PRIORITY} value={t.priority} /> },
          { key: 'assignee', title: 'Người làm', width: 150, render: (_, t: Task) => t.assignee_name ?? t.team_name ?? '—' },
          { key: 'source', title: 'Nguồn', width: 100, render: (_, t: Task) => SOURCE_LABEL[t.source] ?? t.source },
        ]} />
      <TaskCreateDrawer open={creating} meta={meta} contactId={contactId} onClose={() => setCreating(false)} onDone={() => void reload()} />
      <TaskDetailDrawer id={open} meta={meta} onClose={() => setOpen(null)} onChanged={() => void reload()} />
    </>
  )
}
