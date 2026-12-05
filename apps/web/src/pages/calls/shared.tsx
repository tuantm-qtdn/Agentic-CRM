import { useEffect, useRef, useState } from 'react'
import { Button, Empty, Form, Input, Select, Space, Tag, Tooltip } from 'antd'
import { CloseOutlined, PhoneOutlined } from '@ant-design/icons'
import { Link } from 'react-router-dom'
import { api, call } from '../../api'
import { can, useAuth } from '../../auth'
import { GridTable } from '../../components/GridTable'
import { dt, StatusTag, vnd } from '../../format'
import { message } from '../../feedback'
import { useRealtime } from '../../realtime'
import { useLoad } from '../../useLoad'

export type Call = {
  id: string; direction: 'inbound' | 'outbound'; status: string; adapter: string; external_id: string | null; customer_phone: string; extension: string | null
  user_id: string | null; user_name: string | null; contact_id: string | null; contact_name: string | null; started_at: string; answered_at: string | null; ended_at: string | null
  duration_sec: number | null; recording_url: string | null; outcome: string | null; note: string | null; error: string | null; callback_task_id: string | null
}
export type Setup = { adapter: string; adapterName: string; mock: boolean; extension: string | null }

export const CALL_STATUS: Record<string, [string, string]> = {
  dialing: ['Đang quay số', 'processing'], ringing: ['Đang đổ chuông', 'processing'], answered: ['Đang nói chuyện', 'blue'],
  ended: ['Đã kết thúc', 'success'], missed: ['Nhỡ', 'error'], failed: ['Lỗi', 'error'],
}
export const DIRECTION: Record<string, string> = { inbound: 'Gọi đến', outbound: 'Gọi đi' }
export const CALL_OUTCOMES = ['Nghe máy, đã trao đổi', 'Không nghe máy', 'Hẹn gọi lại', 'Sai số']
const LIVE = ['dialing', 'ringing', 'answered']

export const duration = (s?: number | null) => (s == null ? '—' : s >= 60 ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` : `0:${String(s).padStart(2, '0')}`)

/** Mở popup cho một cuộc gọi (bấm Gọi, hoặc bấm dòng trong lịch sử) */
export const openCallPopup = (c: Call) => window.dispatchEvent(new CustomEvent('crm:call', { detail: c }))

/** Nút Gọi (click-to-call): tổng đài đổ chuông máy nhánh của nhân viên rồi nối sang khách. */
export function CallButton({ contactId, phone, size, label = 'Gọi' }: { contactId?: string; phone?: string | null; size?: 'small' | 'middle'; label?: string }) {
  const { me } = useAuth()
  const [busy, setBusy] = useState(false)
  if (!can(me, 'conversation:reply') || (!contactId && !phone)) return null
  const dial = async () => {
    setBusy(true)
    const c = await call<Call>(api.post('/calls/dial', { contactId, phone: contactId ? undefined : phone }))
    setBusy(false)
    if (!c) return
    if (c.status === 'failed') { message.error(c.error ?? 'Không gọi được'); return }
    openCallPopup(c)
  }
  return <Button size={size} icon={<PhoneOutlined />} loading={busy} onClick={dial} className="call-btn">{label}</Button>
}

type Card = {
  phone: string; contact: null | { id: string; full_name: string; phone: string | null; email: string | null; tags: string[]; summary: string | null; owner_name: string | null }
  deals?: { id: string; title: string; amount_vnd: string }[]; orders?: { id: string; code: string; total_vnd: string; status: string; created_at: string }[]
  tasks?: { id: string; title: string; due_at: string | null }[]; lastCalls?: Call[]; debtVnd?: number
  appointments?: { id: string; title: string; starts_at: string; status: string; staff_name: string | null }[]
}

/**
 * Popup cuộc gọi (góc dưới phải, mọi trang): hiện khi khách gọi đến máy nhánh của mình (hoặc chưa ghép máy nhánh) và khi mình gọi ra.
 * Thông tin khách, đơn, công nợ, việc đang mở; ghi kết quả và ghi chú ngay trong cuộc gọi. Tổng đài giả lập: có nút giả lập nghe máy, kết thúc.
 */
export function CallPopup() {
  const { me } = useAuth()
  const [cur, setCur] = useState<Call | null>(null)
  const [setup, setSetup] = useState<Setup>()
  const curRef = useRef<Call | null>(null)
  curRef.current = cur
  const allowed = can(me, 'conversation:read')
  const refresh = (id: string) => api.get<Call>(`/calls/${id}`).then((r) => setCur(r.data)).catch(() => {})
  useEffect(() => {
    if (!allowed) return
    api.get<Setup>('/calls/setup').then((r) => setSetup(r.data)).catch(() => {})
    // Tải lại trang giữa cuộc gọi: mở lại popup (trừ cuộc đã tự đóng trong phiên này)
    api.get<Call[]>('/calls/live').then((r) => { const c = r.data.find((x) => !dismissed().includes(x.id)); if (c) setCur(c) }).catch(() => {})
    const h = (e: Event) => setCur((e as CustomEvent<Call>).detail)
    window.addEventListener('crm:call', h)
    return () => window.removeEventListener('crm:call', h)
  }, [allowed])
  useRealtime((e) => {
    if (!allowed || !e.type.startsWith('voice.call.')) return
    const d = e.data as { callId: string; userId: string | null; direction: string }
    if (curRef.current?.id === d.callId) { void refresh(d.callId); return }
    // Cuộc gọi mới: của mình, hoặc gọi đến chưa ghép máy nhánh (ai rảnh thì nghe)
    if (e.type === 'voice.call.started.v1' && (d.userId === me?.userId || (!d.userId && d.direction === 'inbound'))) void refresh(d.callId)
  })
  if (!cur || !allowed) return null
  const close = () => { sessionStorage.setItem(DISMISSED, JSON.stringify([...dismissed(), cur.id].slice(-20))); setCur(null) }
  return <PopupBody key={cur.id} c={cur} mock={!!setup?.mock} onClose={close} onChanged={() => refresh(cur.id)} />
}

const DISMISSED = 'crm_calls_dismissed'
const dismissed = (): string[] => { try { return JSON.parse(sessionStorage.getItem(DISMISSED) ?? '[]') } catch { return [] } }

function PopupBody({ c, mock, onClose, onChanged }: { c: Call; mock: boolean; onClose: () => void; onChanged: () => void }) {
  const { data } = useLoad<Card>('/calls/caller', { phone: c.customer_phone })
  const [form] = Form.useForm()
  const [saving, setSaving] = useState(false)
  const live = LIVE.includes(c.status)
  const sim = async (type: 'answered' | 'ended' | 'missed') => {
    const dur = c.answered_at ? Math.max(1, Math.round((Date.now() - new Date(c.answered_at).getTime()) / 1000)) : 0
    if (await call(api.post('/calls/simulate', { phone: c.customer_phone, callId: c.external_id, direction: c.direction, type, durationSec: type === 'ended' ? dur : undefined }))) onChanged()
  }
  const save = async () => {
    const v = form.getFieldsValue()
    setSaving(true)
    const r = await call(api.patch(`/calls/${c.id}/note`, { outcome: v.outcome ?? null, note: v.note || null }), 'Đã lưu ghi chú cuộc gọi')
    setSaving(false)
    if (r) onChanged()
  }
  const k = data?.contact
  return (
    <div className="call-popup" role="dialog" aria-label="Cuộc gọi">
      <div className="call-popup-head">
        <PhoneOutlined className={live ? 'call-ring' : ''} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <b>{DIRECTION[c.direction]}: {c.customer_phone}</b>
          <div><StatusTag map={CALL_STATUS} value={c.status} />{c.duration_sec != null && <small>{duration(c.duration_sec)}</small>}{c.extension && <small> · máy nhánh {c.extension}</small>}</div>
        </div>
        <button className="icon-btn" aria-label="Đóng" onClick={onClose}><CloseOutlined /></button>
      </div>
      <div className="call-popup-body">
        {k ? <>
          <div className="call-who"><Link to={`/contacts/${k.id}`} onClick={() => undefined}>{k.full_name}</Link>{k.owner_name && <small> · phụ trách: {k.owner_name}</small>}</div>
          {!!k.tags?.length && <div>{k.tags.map((t) => <Tag key={t}>{t}</Tag>)}</div>}
          {k.summary && <div className="call-sum">{k.summary}</div>}
          {!!data?.debtVnd && <div className="call-debt">Còn nợ {vnd(data.debtVnd)}</div>}
          {!!data?.orders?.length && <div className="call-sec"><b>Đơn gần đây</b>{data.orders.map((o) => <div key={o.id}><Link to={`/orders?open=${o.id}`}>{o.code}</Link> · {vnd(o.total_vnd)}</div>)}</div>}
          {!!data?.deals?.length && <div className="call-sec"><b>Cơ hội đang mở</b>{data.deals.map((x) => <div key={x.id}>{x.title} · {vnd(x.amount_vnd)}</div>)}</div>}
          {!!data?.appointments?.length && <div className="call-sec call-appts"><b>Lịch hẹn sắp tới</b>{data.appointments.map((a) => <div key={a.id}>{dt(a.starts_at)} · {a.title}{a.staff_name && <small> · {a.staff_name}</small>}</div>)}</div>}
          {!!data?.tasks?.length && <div className="call-sec"><b>Việc đang mở</b>{data.tasks.map((t) => <div key={t.id}>{t.title}{t.due_at && <small> · hạn {dt(t.due_at)}</small>}</div>)}</div>}
          {!!data?.lastCalls?.filter((x) => x.id !== c.id).length && <div className="call-sec"><b>Lần gọi trước</b>{data.lastCalls.filter((x) => x.id !== c.id).slice(0, 2).map((x) => <div key={x.id}>{dt(x.started_at)} · {DIRECTION[x.direction]} · {CALL_STATUS[x.status]?.[0]}{x.note && ` · ${x.note}`}</div>)}</div>}
        </> : data ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="Số chưa có trong danh bạ khách" /> : null}
        <Form form={form} layout="vertical" size="small" initialValues={{ outcome: c.outcome ?? undefined, note: c.note ?? '' }} style={{ marginTop: 8 }}>
          <Form.Item name="outcome" label="Kết quả" style={{ marginBottom: 6 }}><Select allowClear placeholder="Chọn kết quả" options={CALL_OUTCOMES.map((o) => ({ value: o, label: o }))} /></Form.Item>
          <Form.Item name="note" label="Ghi chú" style={{ marginBottom: 6 }}><Input.TextArea rows={2} maxLength={2000} placeholder="Khách hỏi gì, hẹn gì..." /></Form.Item>
          <Button type="primary" size="small" loading={saving} onClick={save}>Lưu ghi chú</Button>
        </Form>
        {mock && live && <div className="call-sim">
          <Tooltip title="Tổng đài đang ở chế độ giả lập: các nút này thay cho thao tác trên điện thoại"><small>Giả lập:</small></Tooltip>
          <Space size={4} wrap>
            {c.status !== 'answered' && <Button size="small" onClick={() => sim('answered')}>Nghe máy</Button>}
            {c.status === 'answered' && <Button size="small" onClick={() => sim('ended')}>Kết thúc</Button>}
            {c.status !== 'answered' && <Button size="small" danger onClick={() => sim('missed')}>Không nghe máy</Button>}
          </Space>
        </div>}
      </div>
    </div>
  )
}

/** Tab Cuộc gọi trong hồ sơ khách */
export function ContactCalls({ contactId }: { contactId: string }) {
  const { data, loading } = useLoad<Call[]>(`/contacts/${contactId}/calls`)
  return (
    <GridTable gridKey="contact-calls" rowKey="id" size="small" loading={loading} dataSource={data} pagination={false}
      onRow={(c: Call) => ({ onClick: () => openCallPopup(c), style: { cursor: 'pointer' } })}
      columns={[
        { key: 'at', title: 'Thời gian', width: 150, render: (_, c: Call) => dt(c.started_at) },
        { key: 'dir', title: 'Chiều', width: 90, render: (_, c: Call) => DIRECTION[c.direction] },
        { key: 'status', title: 'Trạng thái', width: 130, render: (_, c: Call) => <StatusTag map={CALL_STATUS} value={c.status} /> },
        { key: 'dur', title: 'Thời lượng', width: 90, render: (_, c: Call) => duration(c.duration_sec) },
        { key: 'user', title: 'Nhân viên', width: 150, render: (_, c: Call) => c.user_name ?? '—' },
        { key: 'note', title: 'Kết quả, ghi chú', render: (_, c: Call) => [c.outcome, c.note].filter(Boolean).join(': ') || '—' },
        { key: 'rec', title: 'Ghi âm', width: 80, render: (_, c: Call) => c.recording_url ? <a href={c.recording_url} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}>Nghe</a> : '—' },
      ]} />
  )
}
