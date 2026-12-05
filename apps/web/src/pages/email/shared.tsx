import { useEffect, useMemo, useRef, useState } from 'react'
import { Alert, Button, Drawer, Form, Input, Segmented, Select, Space, Tag } from 'antd'
import { MailOutlined } from '@ant-design/icons'
import { api, call } from '../../api'
import { can, useAuth } from '../../auth'
import { GridTable } from '../../components/GridTable'
import { dt, StatusTag } from '../../format'
import { message } from '../../feedback'
import { useLoad } from '../../useLoad'

export type EmailTemplate = { id: string; code: string; name: string; subject: string; body: string; purpose: string; active: boolean; params: string[] }
export type Email = {
  id: string; contact_id: string | null; contact_name: string | null; to_email: string; template_id: string | null; template_name: string | null; subject: string; purpose: string
  status: string; provider: string | null; error: string | null; source: string; open_count: number; click_count: number; opened_at: string | null; clicked_at: string | null
  created_at: string; sent_at: string | null; delivered_at: string | null; created_by_name: string | null
}

export const EMAIL_STATUS: Record<string, [string, string]> = {
  queued: ['Chờ gửi', 'processing'], sent: ['Đã gửi', 'blue'], delivered: ['Đã đến hộp thư', 'success'], bounced: ['Bị trả lại', 'error'], failed: ['Lỗi', 'error'], skipped: ['Không gửi', 'default'],
}
export const EMAIL_PURPOSE: Record<string, [string, string]> = { transactional: ['Giao dịch', 'blue'], care: ['Chăm sóc', 'green'], marketing: ['Quảng cáo', 'gold'] }
const AUTO = ['shop', 'name']

/** Làm sạch HTML email trước khi hiển thị: bỏ script, style ngoài, iframe, form, thuộc tính on*, link javascript: */
export function sanitizeEmailHtml(html: string): string {
  const doc = new DOMParser().parseFromString(html, 'text/html')
  doc.querySelectorAll('script, iframe, object, embed, form, link, meta, base').forEach((n) => n.remove())
  doc.querySelectorAll('*').forEach((el) => {
    for (const a of [...el.attributes]) {
      const v = a.value.trim().toLowerCase()
      if (a.name.startsWith('on') || ((a.name === 'href' || a.name === 'src') && (v.startsWith('javascript:') || v.startsWith('data:text')))) el.removeAttribute(a.name)
    }
    if (el.tagName === 'A') { el.setAttribute('target', '_blank'); el.setAttribute('rel', 'noopener noreferrer') }
  })
  return doc.body.innerHTML
}

/** Khung xem email: HTML đã làm sạch, đặt trong shadow DOM để kiểu chữ của email không lẫn với trang */
export function EmailFrame({ html, height = 320 }: { html: string; height?: number }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const host = ref.current
    if (!host) return
    const root = host.shadowRoot ?? host.attachShadow({ mode: 'open' })
    root.innerHTML = `<style>:host{all:initial;display:block}.b{font-family:Arial,sans-serif;font-size:14px;color:#222;padding:12px}img{max-width:100%}</style><div class="b">${sanitizeEmailHtml(html)}</div>`
  }, [html])
  return <div ref={ref} className="email-frame" role="document" aria-label="Nội dung email" style={{ height, overflow: 'auto', border: '1px solid var(--border, #e5e7eb)', borderRadius: 8, background: '#fff' }} />
}

export function EmailButton({ contactId, onSent }: { contactId: string; onSent?: () => void }) {
  const { me } = useAuth()
  const [open, setOpen] = useState(false)
  if (!can(me, 'conversation:reply')) return null
  return <>
    <Button icon={<MailOutlined />} onClick={() => setOpen(true)} className="email-btn">Gửi email</Button>
    <SendEmailDrawer open={open} contactId={contactId} onClose={() => setOpen(false)} onDone={() => { setOpen(false); onSent?.() }} />
  </>
}

/** Soạn email: theo mẫu (điền tham số) hoặc tự soạn; xem trước tiêu đề và nội dung. */
export function SendEmailDrawer({ open, contactId, email, onClose, onDone }: { open: boolean; contactId?: string; email?: string; onClose: () => void; onDone: () => void }) {
  const { data: templates } = useLoad<EmailTemplate[]>(open ? '/email/templates' : null)
  const [mode, setMode] = useState<'template' | 'free'>('template')
  const [tplId, setTplId] = useState<string>()
  const [params, setParams] = useState<Record<string, string>>({})
  const [subject, setSubject] = useState('')
  const [text, setText] = useState('')
  const [preview, setPreview] = useState<{ subject: string; html: string; error: string | null }>()
  const [busy, setBusy] = useState(false)
  const tpl = templates?.find((t) => t.id === tplId)
  const fields = useMemo(() => (tpl?.params ?? []).filter((k) => !AUTO.includes(k)), [tpl])
  useEffect(() => { if (!open) { setTplId(undefined); setParams({}); setSubject(''); setText(''); setPreview(undefined); setMode('template') } }, [open])
  useEffect(() => {
    if (mode === 'template' && !tpl) { setPreview(undefined); return }
    const h = setTimeout(() => {
      const p = { ...Object.fromEntries(AUTO.map((k) => [k, `{${k}}`])), ...params }
      const body = mode === 'template' ? { subject: tpl!.subject, body: tpl!.body, params: p } : { subject, text, params: {} }
      api.post('/email/preview', body).then((r) => setPreview(r.data)).catch(() => {})
    }, 250)
    return () => clearTimeout(h)
  }, [mode, tpl, params, subject, text])
  const send = async () => {
    setBusy(true)
    const r = await call<Email>(api.post('/email', {
      contactId, email: contactId ? undefined : email,
      ...(mode === 'template' ? { templateId: tplId, params } : { subject, text, purpose: 'transactional' }),
    }))
    setBusy(false)
    if (!r) return
    if (r.status === 'skipped') message.warning(`Không gửi: ${r.error}`)
    else message.success('Đã xếp email vào hàng gửi')
    onDone()
  }
  const ready = mode === 'template' ? !!tpl && fields.every((k) => params[k]?.trim()) : !!subject.trim() && !!text.trim()
  return (
    <Drawer open={open} onClose={onClose} title="Gửi email" size="large" destroyOnHidden
      extra={<Button type="primary" loading={busy} disabled={!ready || (mode === 'template' && !!preview?.error)} onClick={send}>Gửi</Button>}>
      <Segmented block value={mode} onChange={(v) => setMode(v as 'template' | 'free')} style={{ marginBottom: 12 }}
        options={[{ value: 'template', label: 'Theo mẫu' }, { value: 'free', label: 'Tự soạn' }]} />
      {mode === 'template' ? <Form layout="vertical">
        <Form.Item label="Mẫu email"><Select aria-label="Mẫu email" showSearch optionFilterProp="title" value={tplId} onChange={(v) => { setTplId(v); setParams({}) }} placeholder="Chọn mẫu"
          options={(templates ?? []).map((t) => ({ value: t.id, title: t.name, label: <Space>{t.name}<Tag color={EMAIL_PURPOSE[t.purpose]?.[1]}>{EMAIL_PURPOSE[t.purpose]?.[0]}</Tag></Space> }))} /></Form.Item>
        {tpl && tpl.purpose !== 'transactional' && <Alert type="info" showIcon style={{ marginBottom: 12 }} title="Email chăm sóc, quảng cáo chỉ gửi khi khách đã đồng ý nhận email và trong khung 8h đến 21h." />}
        {fields.map((k) => <Form.Item key={k} label={k}><Input aria-label={k} value={params[k] ?? ''} onChange={(e) => setParams((p) => ({ ...p, [k]: e.target.value }))} /></Form.Item>)}
      </Form> : <Form layout="vertical">
        <Form.Item label="Tiêu đề"><Input aria-label="Tiêu đề" value={subject} onChange={(e) => setSubject(e.target.value)} maxLength={200} /></Form.Item>
        <Form.Item label="Nội dung"><Input.TextArea aria-label="Nội dung email" rows={8} value={text} onChange={(e) => setText(e.target.value)} maxLength={20000} /></Form.Item>
      </Form>}
      {preview && <div className="email-preview">
        <div style={{ marginBottom: 6 }}><small style={{ color: 'var(--muted)' }}>Tiêu đề:</small> <b className="email-preview-subject">{preview.subject}</b></div>
        <EmailFrame html={preview.html} height={260} />
        <small style={{ color: 'var(--muted)' }}>Khi gửi, email có thêm chân trang với link hủy nhận email và theo dõi mở, bấm link.</small>
        {preview.error && <Alert type="error" showIcon title={preview.error} style={{ marginTop: 6 }} />}
      </div>}
    </Drawer>
  )
}

/** Xem lại một email đã gửi */
export function EmailViewDrawer({ id, onClose }: { id: string | null; onClose: () => void }) {
  const { data } = useLoad<Email & { html: string }>(id ? `/email/${id}` : null)
  return (
    <Drawer open={!!id} onClose={onClose} title={data?.subject ?? 'Email'} size="large" destroyOnHidden>
      {data && <>
        <Space wrap style={{ marginBottom: 8 }}>
          <span>Tới: <b>{data.contact_name ? `${data.contact_name} <${data.to_email}>` : data.to_email}</b></span>
          <StatusTag map={EMAIL_STATUS} value={data.status} />
          {data.opened_at && <Tag color="green">Đã mở {data.open_count} lần</Tag>}
          {!!data.click_count && <Tag color="purple">Bấm link {data.click_count} lần</Tag>}
        </Space>
        {data.error && <Alert type="warning" showIcon title={data.error} style={{ marginBottom: 8 }} />}
        <EmailFrame html={data.html} height={460} />
      </>}
    </Drawer>
  )
}

export function EmailTable({ rows, loading, gridKey, onOpen }: { rows?: Email[]; loading?: boolean; gridKey: string; onOpen: (id: string) => void }) {
  return (
    <GridTable gridKey={gridKey} rowKey="id" size="small" loading={loading} dataSource={rows} pagination={false}
      onRow={(m: Email) => ({ onClick: () => onOpen(m.id), style: { cursor: 'pointer' } })}
      columns={[
        { key: 'at', title: 'Thời gian', width: 150, render: (_, m: Email) => dt(m.created_at) },
        { key: 'subject', title: 'Tiêu đề', render: (_, m: Email) => <><div>{m.subject}</div>{m.template_name && <small style={{ color: 'var(--muted)' }}>Mẫu: {m.template_name}</small>}</> },
        { key: 'purpose', title: 'Loại', width: 100, render: (_, m: Email) => <StatusTag map={EMAIL_PURPOSE} value={m.purpose} /> },
        { key: 'status', title: 'Trạng thái', width: 200, render: (_, m: Email) => <EmailStatus m={m} /> },
      ]} />
  )
}

export function EmailStatus({ m }: { m: Email }) {
  return <>
    <StatusTag map={EMAIL_STATUS} value={m.status} />
    {m.opened_at && <Tag color="green">Đã mở</Tag>}
    {!!m.click_count && <Tag color="purple">Bấm link</Tag>}
    {m.error && <div><small style={{ color: 'var(--muted)' }}>{m.error}</small></div>}
  </>
}

/** Tab Email trong hồ sơ khách */
export function ContactEmails({ contactId }: { contactId: string }) {
  const { data, loading, reload } = useLoad<Email[]>(`/contacts/${contactId}/emails`)
  const [open, setOpen] = useState<string | null>(null)
  return <>
    <div style={{ marginBottom: 8 }}><EmailButton contactId={contactId} onSent={() => void reload()} /></div>
    <EmailTable rows={data} loading={loading} gridKey="contact-emails" onOpen={setOpen} />
    <EmailViewDrawer id={open} onClose={() => setOpen(null)} />
  </>
}
