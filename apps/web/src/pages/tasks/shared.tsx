import { useEffect, useState } from 'react'
import { App, Button, Checkbox, DatePicker, Descriptions, Drawer, Empty, Form, Input, InputNumber, Modal, Radio, Select, Space, Spin, Switch, Tag, Tooltip } from 'antd'
import { CheckOutlined, CloseOutlined, PlayCircleOutlined, RollbackOutlined, SyncOutlined, UserAddOutlined } from '@ant-design/icons'
import { Link } from 'react-router-dom'
import dayjs from 'dayjs'
import { api, call } from '../../api'
import { useAuth, can } from '../../auth'
import { ContactSelect, FormDrawer } from '../../templates'
import { dt, StatusTag, TASK_PRIORITY, TASK_STATUS } from '../../format'
import { useLoad } from '../../useLoad'
import { CustomFieldsCard } from '../../data/customFields'

export type TaskType = {
  id: string; code: string; name: string; color: string; is_appointment: boolean; default_minutes: number | null; outcomes: string[]; checklist: string[]
  remind_before: number[]; escalate_after_minutes: number | null; position: number; active: boolean
}
export type ChecklistItem = { id: string; text: string; done: boolean }
export type Task = { custom?: Record<string, unknown>;
  id: string; title: string; description: string | null; status: string; priority: string; due_at: string | null; type_id: string | null
  type_name: string | null; type_color: string | null; type_outcomes: string[] | null; contact_id: string | null; contact_name: string | null; contact_phone: string | null
  assignee_id: string | null; assignee_name: string | null; team_id: string | null; team_name: string | null; source: string; outcome: string | null; outcome_note: string | null
  cancel_reason: string | null; checklist: ChecklistItem[]; ref_type: string | null; ref_id: string | null; recurrence_id: string | null; completed_at: string | null; created_at: string
}
export type People = { users: { id: string; full_name: string; team_id: string | null }[]; teams: { id: string; name: string }[] }

export const SOURCE_LABEL: Record<string, string> = { user: 'Nhân viên', workflow: 'Workflow', agent: 'AI', system: 'Hệ thống' }
const REF_LINK: Record<string, (id: string) => [string, string]> = {
  order: (id) => [`/orders?open=${id}`, 'Đơn hàng'], quote: (id) => [`/sales/quotes?open=${id}`, 'Báo giá'], lead: (id) => [`/sales/leads?open=${id}`, 'Lead'],
  deal: (id) => [`/sales/pipeline?open=${id}`, 'Cơ hội'], conversation: (id) => [`/inbox?c=${id}`, 'Hội thoại'], unit_hold: () => ['/products', 'Giữ chỗ'],
}
const REPEAT_LABEL: Record<string, string> = { daily: 'ngày', weekly: 'tuần', monthly: 'tháng', after_done: 'ngày sau khi xong' }

export const isActive = (t: Pick<Task, 'status'>) => t.status === 'open' || t.status === 'in_progress'
export const isOverdue = (t: Pick<Task, 'status' | 'due_at'>) => isActive(t) && !!t.due_at && dayjs(t.due_at).isBefore(dayjs())

/** Loại việc và người để giao, dùng chung cho trang việc, hồ sơ khách. */
export function useTaskMeta() {
  const types = useLoad<TaskType[]>('/tasks/types')
  const people = useLoad<People>('/tasks/people')
  return { types: types.data ?? [], people: people.data ?? { users: [], teams: [] } }
}

export function DueText({ t }: { t: Pick<Task, 'status' | 'due_at'> }) {
  if (!t.due_at) return <span style={{ color: 'var(--subtle)' }}>Không hạn</span>
  return <span className={isOverdue(t) ? 'task-overdue' : undefined} style={{ color: isOverdue(t) ? 'var(--err)' : undefined }}>{dt(t.due_at)}</span>
}

export function TypeTag({ t }: { t: Pick<Task, 'type_name' | 'type_color'> }) {
  return t.type_name ? <Tag color={t.type_color && t.type_color !== 'default' ? t.type_color : undefined}>{t.type_name}</Tag> : null
}

/** Form thêm việc: loại, hạn, người làm hoặc hàng chờ nhóm, khách, mô tả, lặp lại. */
export function TaskCreateDrawer({ open, onClose, onDone, contactId, meta }: {
  open: boolean; onClose: () => void; onDone: (t: Task) => void; contactId?: string; meta: ReturnType<typeof useTaskMeta>
}) {
  const { me } = useAuth()
  const [form] = Form.useForm()
  const typeId = Form.useWatch('typeId', form)
  const repeat = Form.useWatch('repeat', form)
  const who = Form.useWatch('who', form)
  useEffect(() => {
    const tt = meta.types.find((x) => x.id === typeId)
    if (tt?.checklist.length && !form.getFieldValue('checklist')) form.setFieldValue('checklist', tt.checklist.join('\n'))
  }, [typeId]) // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <FormDrawer form={form} open={open} title="Thêm việc" onClose={onClose} okText="Lưu"
      initialValues={{ priority: 'normal', who: 'me', contactId, repeat: false, rule: 'weekly', every: 1 }}
      onSubmit={async (v: any) => {
        const body = {
          title: v.title, typeId: v.typeId ?? null, priority: v.priority, description: v.description || null, contactId: contactId ?? v.contactId ?? null,
          dueAt: v.dueAt ? v.dueAt.toISOString() : null,
          assigneeId: v.who === 'me' ? me!.userId : v.who === 'user' ? v.assigneeId : null, teamId: v.who === 'team' ? v.teamId : null,
          checklist: String(v.checklist ?? '').split('\n').map((s: string) => s.trim()).filter(Boolean),
          recurrence: v.repeat ? { rule: v.rule, every: v.every ?? 1, endsAt: v.endsAt ? v.endsAt.toISOString() : null } : null,
        }
        const r = await api.post<Task>('/tasks', body)
        onDone(r.data)
      }}>
      <Form.Item name="title" label="Việc cần làm" rules={[{ required: true, message: 'Nhập việc cần làm' }]}><Input autoFocus maxLength={200} /></Form.Item>
      <Space.Compact block>
        <Form.Item name="typeId" label="Loại việc" style={{ flex: 1 }}>
          <Select allowClear placeholder="Chọn loại" options={meta.types.map((x) => ({ value: x.id, label: x.name }))} />
        </Form.Item>
        <Form.Item name="priority" label="Ưu tiên" style={{ width: 140 }}>
          <Select options={Object.entries(TASK_PRIORITY).map(([value, [label]]) => ({ value, label }))} />
        </Form.Item>
      </Space.Compact>
      <Form.Item name="dueAt" label="Hạn"><DatePicker showTime={{ format: 'HH:mm' }} format="DD/MM/YYYY HH:mm" style={{ width: '100%' }} /></Form.Item>
      <Form.Item name="who" label="Người làm">
        <Radio.Group options={[{ value: 'me', label: 'Tôi' }, ...(can(me, 'task:write') ? [{ value: 'user', label: 'Giao người khác' }, { value: 'team', label: 'Hàng chờ của nhóm' }] : [])]} />
      </Form.Item>
      {who === 'user' && <Form.Item name="assigneeId" label="Giao cho" rules={[{ required: true, message: 'Chọn người làm' }]}>
        <Select showSearch optionFilterProp="label" options={meta.people.users.map((u) => ({ value: u.id, label: u.full_name }))} />
      </Form.Item>}
      {who === 'team' && <Form.Item name="teamId" label="Nhóm" extra="Ai trong nhóm nhận trước thì làm" rules={[{ required: true, message: 'Chọn nhóm' }]}>
        <Select options={meta.people.teams.map((t) => ({ value: t.id, label: t.name }))} />
      </Form.Item>}
      {!contactId && <Form.Item name="contactId" label="Khách hàng"><ContactSelect allowClear placeholder="Tìm tên hoặc SĐT" /></Form.Item>}
      <Form.Item name="description" label="Ghi chú"><Input.TextArea rows={2} maxLength={4000} /></Form.Item>
      <Form.Item name="checklist" label="Danh sách kiểm (mỗi dòng một bước)"><Input.TextArea rows={2} placeholder="Gọi khách trước khi đến" /></Form.Item>
      <Form.Item name="repeat" label="Lặp lại" valuePropName="checked"><Switch /></Form.Item>
      {repeat && <Space wrap>
        <Form.Item name="every" label="Mỗi"><InputNumber min={1} max={365} /></Form.Item>
        <Form.Item name="rule" label="Đơn vị"><Select style={{ width: 190 }} options={Object.entries(REPEAT_LABEL).map(([value, label]) => ({ value, label }))} /></Form.Item>
        <Form.Item name="endsAt" label="Đến ngày"><DatePicker format="DD/MM/YYYY" /></Form.Item>
      </Space>}
    </FormDrawer>
  )
}

export type Suggestion = { reason: string; input: Record<string, unknown> & { title: string; dueAt?: string | null } } | null

/** Gợi ý việc tiếp theo sau khi xong: hỏi nhân viên có tạo không (không tự tạo). */
export function useOfferNext() {
  const { modal } = App.useApp()
  return (s: Suggestion | undefined, onCreated?: () => void) => {
    if (!s) return
    modal.confirm({
      title: 'Gợi ý việc tiếp theo', okText: 'Tạo việc', cancelText: 'Bỏ qua', className: 'next-task-modal',
      content: <div><div><b>{s.input.title}</b></div>{s.input.dueAt && <div>Hạn {dt(s.input.dueAt)}</div>}<div style={{ color: 'var(--muted)' }}>Vì: {s.reason}</div></div>,
      onOk: () => call(api.post('/tasks', s.input), 'Đã tạo việc tiếp theo').then(() => onCreated?.()),
    })
  }
}

/** Hộp chọn kết quả khi xong (T04) hoặc lý do khi hủy. */
function CloseTaskModal({ task, mode, onClose, onDone }: { task: Task; mode: 'done' | 'cancelled' | null; onClose: () => void; onDone: () => void }) {
  const [form] = Form.useForm()
  const offer = useOfferNext()
  const outcomes = task.type_outcomes ?? []
  const submit = async () => {
    let v: any
    try { v = await form.validateFields() } catch { return } // lỗi nhập đã hiện dưới ô
    const r = await call(api.post(`/tasks/${task.id}/status`, mode === 'done' ? { status: 'done', outcome: v.outcome ?? null, note: v.note || null } : { status: 'cancelled', reason: v.reason }),
      mode === 'done' ? 'Đã xong việc' : 'Đã hủy việc')
    if (r) { onClose(); onDone(); offer((r as any).suggestion, onDone) }
  }
  return (
    <Modal open={!!mode} title={mode === 'done' ? `Xong: ${task.title}` : `Hủy: ${task.title}`} okText={mode === 'done' ? 'Xong' : 'Hủy việc'} cancelText="Đóng"
      onOk={submit} onCancel={onClose} destroyOnHidden>
      <Form form={form} layout="vertical" preserve={false}>
        {mode === 'done' && outcomes.length > 0 && <Form.Item name="outcome" label="Kết quả" rules={[{ required: true, message: 'Chọn kết quả' }]}>
          <Radio.Group className="task-outcomes" options={outcomes.map((o) => ({ value: o, label: o }))} style={{ display: 'flex', flexDirection: 'column', gap: 6 }} />
        </Form.Item>}
        {mode === 'done' && <Form.Item name="note" label="Ghi chú kết quả"><Input.TextArea rows={2} maxLength={2000} /></Form.Item>}
        {mode === 'cancelled' && <Form.Item name="reason" label="Lý do hủy" rules={[{ required: true, message: 'Ghi lý do hủy' }]}><Input.TextArea rows={2} maxLength={500} autoFocus /></Form.Item>}
      </Form>
    </Modal>
  )
}

/** Nút Xong nhanh: loại việc có kết quả thì mở hộp chọn kết quả. */
export function DoneButton({ task, onDone, size = 'small' }: { task: Task; onDone: () => void; size?: 'small' | 'middle' }) {
  const [mode, setMode] = useState<'done' | null>(null)
  const offer = useOfferNext()
  const done = () => {
    if (task.type_outcomes?.length) return setMode('done')
    void call(api.post(`/tasks/${task.id}/status`, { status: 'done' }), 'Đã xong việc').then((r) => { if (r) { onDone(); offer((r as any).suggestion, onDone) } })
  }
  return <>
    <Tooltip title="Đánh dấu xong"><Button size={size} className="task-done-btn" shape="circle" icon={<CheckOutlined />} onClick={done} /></Tooltip>
    <CloseTaskModal task={task} mode={mode} onClose={() => setMode(null)} onDone={onDone} />
  </>
}

/** Chi tiết việc: đổi trạng thái, giao lại, dời hạn, danh sách kiểm. */
export function TaskDetailDrawer({ id, onClose, onChanged, meta }: { id: string | null; onClose: () => void; onChanged: () => void; meta: ReturnType<typeof useTaskMeta> }) {
  const { me } = useAuth()
  const { data: t, loading, reload } = useLoad<Task>(id ? `/tasks/${id}` : null)
  const [mode, setMode] = useState<'done' | 'cancelled' | null>(null)
  const edit = can(me, 'task:write') && !!t && isActive(t)
  const changed = () => { void reload(); onChanged() }
  const patch = (body: Record<string, unknown>, msg: string) => call(api.patch(`/tasks/${t!.id}`, body), msg).then((r) => r && changed())
  const offer = useOfferNext()
  const status = (s: string, msg: string) => call(api.post(`/tasks/${t!.id}/status`, { status: s }), msg).then((r) => { if (r) { changed(); offer((r as any).suggestion, onChanged) } })
  const ref = t?.ref_type && t.ref_id ? REF_LINK[t.ref_type]?.(t.ref_id) : undefined
  return (
    <Drawer open={!!id} onClose={onClose} size={520} title={t?.title ?? 'Công việc'} destroyOnHidden
      extra={t && can(me, 'task:write') && <Space>
        {t.status === 'open' && <Button icon={<PlayCircleOutlined />} onClick={() => status('in_progress', 'Đã bắt đầu')}>Bắt đầu</Button>}
        {isActive(t) && <Button type="primary" icon={<CheckOutlined />} onClick={() => (t.type_outcomes?.length ? setMode('done') : status('done', 'Đã xong việc'))}>Xong</Button>}
        {isActive(t) && <Button icon={<CloseOutlined />} onClick={() => setMode('cancelled')}>Hủy</Button>}
        {!isActive(t) && <Button icon={<RollbackOutlined />} onClick={() => status('open', 'Đã mở lại')}>Mở lại</Button>}
      </Space>}>
      {loading && !t ? <Spin /> : t ? <>
        <Descriptions column={1} size="small" items={[
          { label: 'Trạng thái', children: <Space><StatusTag map={TASK_STATUS} value={t.status} />{t.outcome && <Tag color="green">{t.outcome}</Tag>}</Space> },
          { label: 'Loại', children: edit ? <Select size="small" style={{ width: 220 }} allowClear value={t.type_id ?? undefined} placeholder="Chưa chọn"
            options={meta.types.map((x) => ({ value: x.id, label: x.name }))} onChange={(v) => patch({ typeId: v ?? null }, 'Đã đổi loại')} /> : <TypeTag t={t} /> },
          { label: 'Ưu tiên', children: edit ? <Select size="small" style={{ width: 140 }} value={t.priority}
            options={Object.entries(TASK_PRIORITY).map(([value, [label]]) => ({ value, label }))} onChange={(v) => patch({ priority: v }, 'Đã đổi ưu tiên')} /> : <StatusTag map={TASK_PRIORITY} value={t.priority} /> },
          { label: 'Hạn', children: edit ? <DatePicker size="small" showTime={{ format: 'HH:mm' }} format="DD/MM/YYYY HH:mm" value={t.due_at ? dayjs(t.due_at) : null}
            onChange={(v) => patch({ dueAt: v ? v.toISOString() : null }, 'Đã dời hạn')} /> : <DueText t={t} /> },
          { label: 'Người làm', children: edit ? <Space>
            <Select size="small" style={{ width: 220 }} showSearch optionFilterProp="label" allowClear value={t.assignee_id ?? undefined}
              placeholder={t.team_name ? `Chờ nhận (${t.team_name})` : 'Chưa giao'} className="task-assignee"
              options={meta.people.users.map((u) => ({ value: u.id, label: u.full_name }))} onChange={(v) => patch({ assigneeId: v ?? null }, 'Đã giao lại')} />
            {!t.assignee_id && <Button size="small" icon={<UserAddOutlined />} onClick={() => call(api.post(`/tasks/${t.id}/claim`), 'Đã nhận việc').then((r) => r && changed())}>Nhận</Button>}
          </Space> : (t.assignee_name ?? (t.team_name ? `Chờ nhận (${t.team_name})` : '—')) },
          { label: 'Khách hàng', children: t.contact_id ? <Link to={`/contacts/${t.contact_id}`}>{t.contact_name}{t.contact_phone ? ` · ${t.contact_phone}` : ''}</Link> : '—' },
          ...(ref ? [{ label: 'Gắn với', children: <Link to={ref[0]}>{ref[1]}</Link> }] : []),
          { label: 'Nguồn', children: SOURCE_LABEL[t.source] ?? t.source },
          ...(t.recurrence_id ? [{ label: 'Lặp lại', children: <Space><SyncOutlined /> Có
            {edit && <Button size="small" type="link" onClick={() => call(api.post(`/tasks/${t.id}/stop-recurrence`), 'Đã dừng lặp lại').then((r) => r && changed())}>Dừng lặp lại</Button>}</Space> }] : []),
          ...(t.description ? [{ label: 'Ghi chú', children: <span style={{ whiteSpace: 'pre-wrap' }}>{t.description}</span> }] : []),
          ...(t.outcome_note ? [{ label: 'Ghi chú kết quả', children: t.outcome_note }] : []),
          ...(t.cancel_reason ? [{ label: 'Lý do hủy', children: t.cancel_reason }] : []),
          { label: 'Tạo lúc', children: dt(t.created_at) },
        ]} />
        <CustomFieldsCard entity="task" recordId={t.id} values={t.custom} saveUrl={`/tasks/${t.id}`} canWrite={!!(can(me, 'task:write'))} onSaved={changed} />
        <h4 style={{ marginTop: 16 }}>Danh sách kiểm</h4>
        {t.checklist.length ? <div className="task-checklist">{t.checklist.map((i) => (
          <div key={i.id}><Checkbox checked={i.done} disabled={!edit}
            onChange={(e) => call(api.post(`/tasks/${t.id}/checklist/${i.id}`, { done: e.target.checked })).then((r) => r && changed())}>{i.text}</Checkbox></div>
        ))}</div> : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="Không có bước nào" />}
        <CloseTaskModal task={t} mode={mode} onClose={() => setMode(null)} onDone={changed} />
      </> : null}
    </Drawer>
  )
}
