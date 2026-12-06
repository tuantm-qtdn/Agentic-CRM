import { useState, type ReactNode } from 'react'
import { Alert, Badge, Button, Card, Empty, Input, Segmented, Select, Space, Tag } from 'antd'
import { BarChartOutlined, CalendarOutlined, PlusOutlined, RobotOutlined, SettingOutlined, UserAddOutlined } from '@ant-design/icons'
import { Link, useSearchParams } from 'react-router-dom'
import { api, call } from '../api'
import { can, useAuth } from '../auth'
import { AiOffHint, useAgentOn } from '../components/AiOff'
import { PageTitle } from '../components/common'
import { ListPage, useServerList, type ListColumn } from '../templates'
import { dt, StatusTag, TASK_PRIORITY, TASK_STATUS } from '../format'
import { useLoad } from '../useLoad'
import { message } from '../feedback'
import { DoneButton, DueText, isActive, SOURCE_LABEL, TaskCreateDrawer, TaskDetailDrawer, TypeTag, useTaskMeta, type Task } from './tasks/shared'
import { useCustomListParts } from '../data/customFields'

type MyAppt = { id: string; title: string; starts_at: string; ends_at: string; status: string; contact_name: string | null; type_name: string | null; type_color: string | null }
type Mine = { overdue: Task[]; today: Task[]; upcoming: Task[]; queue: Task[]; doneToday: number; appointments?: MyAppt[] }

/** Công việc (M7): "Việc của tôi" chia quá hạn, hôm nay, sắp tới, hàng chờ nhóm; "Tất cả" là bảng lọc theo phạm vi dữ liệu. */
export default function Tasks() {
  const { me } = useAuth()
  const [sp, setSp] = useSearchParams()
  const view = sp.get('view') === 'all' ? 'all' : 'mine'
  const openId = sp.get('open')
  const setParam = (k: string, v: string | null) => setSp((prev) => { const n = new URLSearchParams(prev); if (v) n.set(k, v); else n.delete(k); return n }, { replace: true })
  const meta = useTaskMeta()
  const [creating, setCreating] = useState(false)
  const [ver, setVer] = useState(0)
  const bump = () => setVer((v) => v + 1)
  const edit = can(me, 'task:write')
  const switcher = <Segmented value={view} onChange={(v) => setSp(v === 'all' ? { view: 'all' } : {}, { replace: true })}
    options={[{ value: 'mine', label: 'Việc của tôi' }, { value: 'all', label: 'Tất cả' }]} />
  const actions = <>
    <Link to="/tasks/report"><Button icon={<BarChartOutlined />}>Báo cáo</Button></Link>
    {can(me, 'settings:manage') && <Link to="/admin/task-types"><Button icon={<SettingOutlined />}>Loại việc</Button></Link>}
    {edit && <Button type="primary" icon={<PlusOutlined />} onClick={() => setCreating(true)}>Thêm việc</Button>}
  </>
  return (
    <>
      {view === 'mine'
        ? <MyTasks key={ver} header={<PageTitle title="Công việc" extra={<>{switcher}{actions}</>} />} onOpen={(id) => setParam('open', id)} edit={edit} />
        : <AllTasks key={ver} filters={switcher} actions={actions} meta={meta} onOpen={(id) => setParam('open', id)} />}
      <TaskCreateDrawer open={creating} meta={meta} onClose={() => setCreating(false)} onDone={() => bump()} />
      <TaskDetailDrawer id={openId} meta={meta} onClose={() => setParam('open', null)} onChanged={bump} />
    </>
  )
}

const APPT_STATUS: Record<string, [string, string]> = { booked: ['Đã đặt', 'blue'], confirmed: ['Khách xác nhận', 'cyan'], checked_in: ['Khách đã đến', 'gold'], done: ['Xong', 'green'], no_show: ['Không đến', 'red'] }
const hm = (v: string) => new Date(v).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Ho_Chi_Minh' })

function MyTasks({ header, onOpen, edit }: { header: ReactNode; onOpen: (id: string) => void; edit: boolean }) {
  const { data, loading, error, reload } = useLoad<Mine>('/tasks/mine')
  const [title, setTitle] = useState('')
  const quickAdd = async () => {
    const t = title.trim()
    if (!t) return
    // Thêm nhanh: hạn cuối ngày hôm nay
    const end = new Date(); end.setHours(17, 30, 0, 0)
    if (await call(api.post('/tasks', { title: t, dueAt: (end > new Date() ? end : new Date(Date.now() + 3_600_000)).toISOString() }), 'Đã thêm việc')) { setTitle(''); void reload() }
  }
  const section = (key: string, label: string, items: Task[] | undefined, tone?: 'err', appts?: MyAppt[]) => (
    <Card key={key} size="small" className={`task-section task-section-${key}`} loading={loading && !data}
      title={<Space>{label}<Badge count={(items?.length ?? 0) + (appts?.length ?? 0)} showZero color={tone === 'err' && items?.length ? 'var(--err)' : '#bfbfbf'} /></Space>} style={{ marginBottom: 12 }}>
      {/* K4: lịch hẹn hôm nay của mình, chỉ xem; bấm mở trang Lịch hẹn */}
      {appts?.map((a) => <Link key={a.id} to={`/calendar?open=${a.id}`} className="my-appt-line"
        style={{ display: 'flex', gap: 10, alignItems: 'center', padding: '6px 0', borderBottom: '1px solid var(--border, #f0f0f0)', color: 'inherit' }}>
        <CalendarOutlined style={{ color: a.type_color ?? 'var(--p)' }} />
        <b style={{ minWidth: 92 }}>{hm(a.starts_at)}–{hm(a.ends_at)}</b>
        <span style={{ flex: 1 }}>{a.title}</span>
        <Tag color={APPT_STATUS[a.status]?.[1]}>{APPT_STATUS[a.status]?.[0] ?? a.status}</Tag>
      </Link>)}
      {items?.length ? items.map((t) => <TaskLine key={t.id} t={t} onOpen={onOpen} onDone={reload} edit={edit} queue={key === 'queue'} />)
        : !appts?.length && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="Không có việc" />}
    </Card>
  )
  return (
    <>
      {header}
      {error && <Alert type="error" showIcon title={error} style={{ marginBottom: 12 }} />}
      {edit && <Input className="task-quick-add" value={title} onChange={(e) => setTitle(e.target.value)} onPressEnter={quickAdd} maxLength={200}
        placeholder="Thêm nhanh việc cho hôm nay rồi nhấn Enter" prefix={<PlusOutlined />} style={{ marginBottom: 12 }} />}
      {edit && <AiTaskInput onDone={reload} />}
      {data && <div style={{ color: 'var(--muted)', marginBottom: 8 }}>Hôm nay đã xong {data.doneToday} việc</div>}
      {section('overdue', 'Quá hạn', data?.overdue, 'err')}
      {section('today', 'Hôm nay', data?.today, undefined, data?.appointments)}
      {section('upcoming', 'Sắp tới, không hạn', data?.upcoming)}
      {!!data?.queue.length && section('queue', 'Chờ nhận trong nhóm', data.queue)}
    </>
  )
}

/** A4: nhờ AI tạo việc bằng câu lệnh (trích việc, khách, hạn, loại, người làm). */
function AiTaskInput({ onDone }: { onDone: () => void }) {
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const on = useAgentOn('copilot')
  const run = async () => {
    if (!on || text.trim().length < 3) return
    setBusy(true)
    const r = await call(api.post('/tasks/ai-draft', { text }))
    setBusy(false)
    if (!r) return
    const notes = [r.contact ? `khách ${r.contact.fullName}` : 'chưa gắn khách', r.droppedDue ? 'hạn đã qua nên bỏ hạn' : '', r.unmatchedAssignee ? 'không rõ người được giao nên giao cho bạn' : ''].filter(Boolean)
    message.success(`Đã tạo việc "${r.task.title}" (${notes.join(', ')})`)
    setText(''); onDone()
  }
  return <>
    {!on && <AiOffHint agent="copilot" extra="Tạm thời tạo việc bằng nút Thêm việc" />}
    <Input.Search className="task-ai-input" value={text} onChange={(e) => setText(e.target.value)} onSearch={run} loading={busy} maxLength={1000} disabled={!on}
      enterButton={<><RobotOutlined /> Nhờ AI tạo</>} placeholder="Ví dụ: gọi lại chị Lan 3h chiều mai về báo giá sofa" style={{ marginBottom: 12 }} />
  </>
}

function TaskLine({ t, onOpen, onDone, edit, queue }: { t: Task; onOpen: (id: string) => void; onDone: () => void; edit: boolean; queue?: boolean }) {
  const done = t.checklist.filter((i) => i.done).length
  return (
    <div className="task-line" data-testid={`task-${t.id}`} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '6px 0', borderBottom: '1px solid var(--border, #f0f0f0)' }}>
      {edit && !queue && <DoneButton task={t} onDone={onDone} />}
      {edit && queue && <Button size="small" icon={<UserAddOutlined />} onClick={() => call(api.post(`/tasks/${t.id}/claim`), 'Đã nhận việc').then((r) => r && onDone())}>Nhận</Button>}
      <div style={{ flex: 1, minWidth: 0, cursor: 'pointer' }} onClick={() => onOpen(t.id)}>
        <div style={{ fontWeight: 500 }}>{t.title}</div>
        <Space size={4} wrap style={{ fontSize: 12 }}>
          <TypeTag t={t} />
          {t.priority !== 'normal' && <StatusTag map={TASK_PRIORITY} value={t.priority} />}
          {t.status === 'in_progress' && <StatusTag map={TASK_STATUS} value={t.status} />}
          {t.contact_name && <span style={{ color: 'var(--muted)' }}>{t.contact_name}</span>}
          {t.checklist.length > 0 && <Tag>{done}/{t.checklist.length} bước</Tag>}
          {t.source !== 'user' && <Tag color="purple">{SOURCE_LABEL[t.source]}</Tag>}
        </Space>
      </div>
      <div style={{ fontSize: 12, whiteSpace: 'nowrap' }}><DueText t={t} /></div>
    </div>
  )
}

function AllTasks({ filters, actions, meta, onOpen }: { filters: ReactNode; actions: ReactNode; meta: ReturnType<typeof useTaskMeta>; onOpen: (id: string) => void }) {
  const { me } = useAuth()
  const list = useServerList<Task>('/tasks', { filters: ['status', 'assignee', 'typeId', 'due', 'priority', 'cf'] })
  const cfx = useCustomListParts<Task>('task', list)
  const p = list.params
  const columns: ListColumn<Task>[] = [
    { key: 'act', width: 50, render: (_, t) => can(me, 'task:write') && isActive(t) && <DoneButton task={t} onDone={list.reload} /> },
    { key: 'title', title: 'Việc cần làm', dataIndex: 'title', sortable: true, render: (v, t) => <a onClick={() => onOpen(t.id)}>{v}</a> },
    { key: 'type', title: 'Loại', width: 140, render: (_, t) => <TypeTag t={t} /> },
    { key: 'due_at', title: 'Hạn', dataIndex: 'due_at', width: 150, sortable: true, render: (_, t) => <DueText t={t} /> },
    { key: 'priority', title: 'Ưu tiên', dataIndex: 'priority', width: 100, sortable: true, render: (v) => <StatusTag map={TASK_PRIORITY} value={v} /> },
    { key: 'status', title: 'Trạng thái', dataIndex: 'status', width: 110, render: (v, t) => <Space size={4}><StatusTag map={TASK_STATUS} value={v} />{t.outcome && <Tag color="green">{t.outcome}</Tag>}</Space> },
    { key: 'assignee', title: 'Người làm', width: 160, render: (_, t) => t.assignee_name ?? (t.team_name ? <Tag>Chờ nhận: {t.team_name}</Tag> : '—') },
    { key: 'contact', title: 'Khách', width: 180, render: (_, t) => t.contact_id ? <Link to={`/contacts/${t.contact_id}`}>{t.contact_name}</Link> : '—' },
    { key: 'source', title: 'Nguồn', dataIndex: 'source', width: 100, render: (v) => SOURCE_LABEL[v] ?? v },
    { key: 'created_at', title: 'Tạo lúc', dataIndex: 'created_at', width: 150, sortable: true, render: dt },
  ]
  return (
    <ListPage<Task> title="Công việc" gridKey="tasks-all" list={list} columns={[...columns, ...cfx.columns]} searchPlaceholder="Tìm theo nội dung việc" actions={actions}
      filters={<>
          {cfx.filter}
        {filters}
        <Select style={{ width: 130 }} value={p.status ?? 'active'} onChange={(v) => list.set({ status: v === 'active' ? null : v })}
          options={[{ value: 'active', label: 'Chưa xong' }, { value: 'done', label: 'Đã xong' }, { value: 'cancelled', label: 'Đã hủy' }, { value: 'all', label: 'Tất cả' }]} />
        <Select style={{ width: 170 }} allowClear placeholder="Người làm" value={p.assignee} onChange={(v) => list.set({ assignee: v })} showSearch optionFilterProp="label"
          options={[{ value: 'me', label: 'Tôi' }, { value: 'none', label: 'Chưa giao' }, ...meta.people.users.map((u) => ({ value: u.id, label: u.full_name }))]} />
        <Select style={{ width: 150 }} allowClear placeholder="Loại việc" value={p.typeId} onChange={(v) => list.set({ typeId: v })}
          options={meta.types.map((x) => ({ value: x.id, label: x.name }))} />
        <Select style={{ width: 130 }} allowClear placeholder="Hạn" value={p.due} onChange={(v) => list.set({ due: v })}
          options={[{ value: 'overdue', label: 'Quá hạn' }, { value: 'today', label: 'Hôm nay' }, { value: 'week', label: '7 ngày tới' }, { value: 'none', label: 'Không hạn' }]} />
      </>} />
  )
}
