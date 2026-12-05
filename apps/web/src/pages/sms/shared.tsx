import { useEffect, useMemo, useState } from 'react'
import { Alert, Button, Drawer, Form, Input, Segmented, Select, Space, Tag } from 'antd'
import { MessageOutlined } from '@ant-design/icons'
import { api, call } from '../../api'
import { can, useAuth } from '../../auth'
import { GridTable } from '../../components/GridTable'
import { dt, StatusTag } from '../../format'
import { useLoad } from '../../useLoad'
import { message } from '../../feedback'

export type SmsTemplate = { id: string; code: string; name: string; body: string; purpose: string; unicode: boolean; provider_template_id: string | null; active: boolean; params: string[]; segments: number }
export type Sms = {
  id: string; contact_id: string | null; contact_name: string | null; to_phone: string; template_id: string | null; template_name: string | null; text: string; purpose: string
  segments: number; status: string; provider: string | null; error: string | null; source: string; created_at: string; sent_at: string | null; delivered_at: string | null; created_by_name: string | null
}

export const SMS_STATUS: Record<string, [string, string]> = {
  queued: ['Chờ gửi', 'processing'], sent: ['Đã gửi', 'blue'], delivered: ['Đã đến máy', 'success'], failed: ['Lỗi', 'error'], skipped: ['Không gửi', 'default'],
}
export const SMS_PURPOSE: Record<string, [string, string]> = {
  transactional: ['Giao dịch', 'blue'], care: ['Chăm sóc', 'green'], marketing: ['Quảng cáo', 'gold'],
}
/** Tham số tự điền từ hồ sơ khách và cửa hàng */
const AUTO = ['shop', 'name']

/** Nút "Gửi SMS" mở khung soạn tin (theo mẫu hoặc tự soạn) */
export function SmsButton({ contactId, onSent }: { contactId: string; onSent?: () => void }) {
  const { me } = useAuth()
  const [open, setOpen] = useState(false)
  if (!can(me, 'conversation:reply')) return null
  return <>
    <Button icon={<MessageOutlined />} onClick={() => setOpen(true)} className="sms-btn">Gửi SMS</Button>
    <SendSmsDrawer open={open} contactId={contactId} onClose={() => setOpen(false)} onDone={() => { setOpen(false); onSent?.() }} />
  </>
}

/** Soạn SMS: chọn mẫu thì điền tham số, xem trước nội dung (không dấu nếu mẫu không dấu) và số phần tin. */
export function SendSmsDrawer({ open, contactId, phone, onClose, onDone }: { open: boolean; contactId?: string; phone?: string; onClose: () => void; onDone: () => void }) {
  const { data: templates } = useLoad<SmsTemplate[]>(open ? '/sms/templates' : null)
  const [mode, setMode] = useState<'template' | 'free'>('template')
  const [tplId, setTplId] = useState<string>()
  const [params, setParams] = useState<Record<string, string>>({})
  const [text, setText] = useState('')
  const [preview, setPreview] = useState<{ text: string; segments: number; chars: number; error: string | null }>()
  const [busy, setBusy] = useState(false)
  const tpl = templates?.find((t) => t.id === tplId)
  const fields = useMemo(() => (tpl?.params ?? []).filter((k) => !AUTO.includes(k)), [tpl])
  useEffect(() => { if (!open) { setTplId(undefined); setParams({}); setText(''); setPreview(undefined); setMode('template') } }, [open])
  useEffect(() => {
    const body = mode === 'template' ? tpl?.body : text
    if (!body) { setPreview(undefined); return }
    const h = setTimeout(() => {
      // Xem trước: tham số tự điền hiện dạng {shop}, {name}
      const p = { ...Object.fromEntries(AUTO.map((k) => [k, `{${k}}`])), ...params }
      api.post('/sms/preview', { body, params: p, unicode: mode === 'template' ? tpl?.unicode : true }).then((r) => setPreview(r.data)).catch(() => {})
    }, 250)
    return () => clearTimeout(h)
  }, [mode, tpl, text, params])
  const send = async () => {
    setBusy(true)
    const r = await call<Sms>(api.post('/sms', {
      contactId, phone: contactId ? undefined : phone,
      ...(mode === 'template' ? { templateId: tplId, params } : { text, unicode: true, purpose: 'transactional' }),
    }))
    setBusy(false)
    if (!r) return
    if (r.status === 'skipped') { message.warning(`Không gửi: ${r.error}`); onDone(); return }
    message.success('Đã xếp tin vào hàng gửi')
    onDone()
  }
  const ready = mode === 'template' ? !!tpl && fields.every((k) => params[k]?.trim()) : !!text.trim()
  return (
    <Drawer open={open} onClose={onClose} title="Gửi SMS" size="default" destroyOnHidden
      extra={<Button type="primary" loading={busy} disabled={!ready || !!preview?.error} onClick={send}>Gửi</Button>}>
      <Segmented block value={mode} onChange={(v) => setMode(v as 'template' | 'free')} style={{ marginBottom: 12 }}
        options={[{ value: 'template', label: 'Theo mẫu' }, { value: 'free', label: 'Tự soạn' }]} />
      {mode === 'template' ? <Form layout="vertical">
        <Form.Item label="Mẫu tin"><Select aria-label="Mẫu tin" showSearch optionFilterProp="title" value={tplId} onChange={(v) => { setTplId(v); setParams({}) }} placeholder="Chọn mẫu"
          options={(templates ?? []).map((t) => ({ value: t.id, title: t.name, label: <Space>{t.name}<Tag color={SMS_PURPOSE[t.purpose]?.[1]}>{SMS_PURPOSE[t.purpose]?.[0]}</Tag></Space> }))} /></Form.Item>
        {tpl && tpl.purpose !== 'transactional' && <Alert type="info" showIcon style={{ marginBottom: 12 }} title="Tin chăm sóc, quảng cáo chỉ gửi khi khách đã đồng ý nhận SMS và trong khung 8h đến 21h." />}
        {fields.map((k) => <Form.Item key={k} label={k}><Input aria-label={k} value={params[k] ?? ''} onChange={(e) => setParams((p) => ({ ...p, [k]: e.target.value }))} /></Form.Item>)}
      </Form> : <>
        <Alert type="warning" showIcon style={{ marginBottom: 12 }} title="Nhiều nhà mạng chỉ cho gửi brandname theo mẫu đã đăng ký. Tin tự soạn tính là tin giao dịch." />
        <Input.TextArea aria-label="Nội dung SMS" rows={5} value={text} onChange={(e) => setText(e.target.value)} maxLength={1000} />
      </>}
      {preview && <div className="sms-preview">
        <div className="sms-bubble">{preview.text}</div>
        <small>{preview.chars} ký tự · {preview.segments} phần tin{preview.segments > 4 ? ' (tối đa 4)' : ''}</small>
        {preview.error && <Alert type="error" showIcon title={preview.error} style={{ marginTop: 6 }} />}
      </div>}
    </Drawer>
  )
}

/** Tab SMS trong hồ sơ khách */
export function ContactSms({ contactId }: { contactId: string }) {
  const { data, loading, reload } = useLoad<Sms[]>(`/contacts/${contactId}/sms`)
  return <>
    <div style={{ marginBottom: 8 }}><SmsButton contactId={contactId} onSent={() => void reload()} /></div>
    <SmsTable rows={data} loading={loading} gridKey="contact-sms" />
  </>
}

export function SmsTable({ rows, loading, gridKey, contactCol }: { rows?: Sms[]; loading?: boolean; gridKey: string; contactCol?: boolean }) {
  return (
    <GridTable gridKey={gridKey} rowKey="id" size="small" loading={loading} dataSource={rows} pagination={false}
      columns={[
        { key: 'at', title: 'Thời gian', width: 150, render: (_, m: Sms) => dt(m.created_at) },
        ...(contactCol ? [{ key: 'to', title: 'Người nhận', width: 180, render: (_: unknown, m: Sms) => m.contact_name ? `${m.contact_name} (${m.to_phone})` : m.to_phone }] : []),
        { key: 'text', title: 'Nội dung', render: (_, m: Sms) => <><div>{m.text}</div>{m.template_name && <small style={{ color: 'var(--muted)' }}>Mẫu: {m.template_name}</small>}</> },
        { key: 'purpose', title: 'Loại', width: 100, render: (_, m: Sms) => <StatusTag map={SMS_PURPOSE} value={m.purpose} /> },
        { key: 'seg', title: 'Phần', width: 60, render: (_, m: Sms) => m.segments },
        { key: 'status', title: 'Trạng thái', width: 200, render: (_, m: Sms) => <><StatusTag map={SMS_STATUS} value={m.status} />{m.error && <div><small style={{ color: 'var(--muted)' }}>{m.error}</small></div>}</> },
      ]} />
  )
}
