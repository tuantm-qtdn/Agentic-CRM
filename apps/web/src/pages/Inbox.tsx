import { useState } from 'react'
import { Alert, Badge, Button, Card, Empty, Image, Input, Space, Spin, Tag, Tooltip, Typography, Upload } from 'antd'
import { SendOutlined, ExperimentOutlined, PaperClipOutlined, ClockCircleOutlined, CheckOutlined, EyeOutlined, ExclamationCircleOutlined, CloseOutlined } from '@ant-design/icons'
import { Link } from 'react-router-dom'
import { api, call } from '../api'
import { can, useAuth } from '../auth'
import { PageTitle } from '../components/common'
import { CHANNEL_LABEL, CONV_STATUS, dt, StatusTag } from '../format'
import { useLoad } from '../useLoad'
import { useRealtime } from '../realtime'

type Conv = { id: string; channel: string; status: string; last_message_at: string; full_name: string; contact_id: string; account_name: string | null }
type Att = { type: string; url?: string; name?: string; size?: number; lat?: number; lng?: number }
type Msg = { id: string; direction: 'in' | 'out'; sender_type: string; text: string; status: string; created_at: string; kind?: string; attachments?: Att[]; error?: string | null }
type Detail = { id: string; window: { open: boolean; until: string | null; humanAgent: boolean }; account: { name: string; status: string; last_error: string | null } | null }
const LABEL: Record<string, string> = { ...CHANNEL_LABEL, webchat: 'Webchat' }

/** Ảnh, tệp, vị trí, sticker trong tin nhắn (link từ kênh hoặc link tệp đã ký của CRM). */
function Attachments({ items }: { items?: Att[] }) {
  if (!items?.length) return null
  return <Space orientation="vertical" size={4} style={{ marginBottom: 4 }}>
    {items.map((a, i) => a.type === 'image' || a.type === 'sticker'
      ? a.url ? <Image key={i} src={a.url} alt={a.name ?? 'Ảnh'} width={180} style={{ borderRadius: 8 }} /> : <i key={i}>[Ảnh]</i>
      : a.type === 'location' && a.lat != null
        ? <a key={i} href={`https://maps.google.com/?q=${a.lat},${a.lng}`} target="_blank" rel="noopener noreferrer" style={{ color: 'inherit' }}>📍 Vị trí</a>
        : <a key={i} href={a.url} target="_blank" rel="noopener noreferrer" style={{ color: 'inherit' }}><PaperClipOutlined /> {a.name ?? 'Tệp'}</a>)}
  </Space>
}

/** Trạng thái tin gửi đi: chờ gửi, đã gửi, đã xem, lỗi (kèm lý do). */
function StatusIcon({ m }: { m: Msg }) {
  if (m.direction !== 'out' || m.status === 'draft') return null
  if (m.status === 'queued') return <Tooltip title="Đang gửi"><ClockCircleOutlined /></Tooltip>
  if (m.status === 'seen') return <Tooltip title="Khách đã xem"><EyeOutlined /></Tooltip>
  if (m.status === 'failed') return <Tooltip title={m.error ?? 'Gửi lỗi'}><ExclamationCircleOutlined style={{ color: '#ff7875' }} /></Tooltip>
  return <Tooltip title="Đã gửi"><CheckOutlined /></Tooltip>
}
const SENDER: Record<string, string> = { agent: 'AI', user: 'Nhân viên', contact: 'Khách', system: 'Hệ thống' }

/** Hộp thư hợp nhất: AI agent trả lời hoặc soạn nháp, nhân viên duyệt nháp hoặc tiếp quản. */
export default function Inbox() {
  const { me } = useAuth()
  const reply = can(me, 'conversation:reply')
  const convs = useLoad<Conv[]>('/conversations')
  const [sel, setSel] = useState<string>()
  const msgs = useLoad<Msg[]>(sel ? `/conversations/${sel}/messages` : null)
  const detail = useLoad<Detail>(sel ? `/conversations/${sel}` : null)
  const [text, setText] = useState('')
  const [files, setFiles] = useState<{ id: string; name: string }[]>([])
  const [sending, setSending] = useState(false)
  const [sim, setSim] = useState('Shop ơi kem chống nắng giá bao nhiêu?')
  const refresh = () => { void convs.reload(); void msgs.reload(); void detail.reload() }
  useRealtime((e) => { if (e.type.startsWith('conversation.') || e.type.startsWith('message.')) refresh() })
  const act = (p: Promise<any>, ok?: string) => call(p, ok).then((r) => { setTimeout(refresh, 400); return r })
  const cur = convs.data?.find((c) => c.id === sel)
  const win = detail.data?.id === sel ? detail.data?.window : undefined
  const locked = win ? !win.open : false
  const send = async () => {
    if (!cur || (!text.trim() && !files.length)) return
    setSending(true)
    const r = await act(api.post(`/conversations/${cur.id}/reply`, { text: text.trim(), attachmentIds: files.map((f) => f.id) }))
    setSending(false)
    if (r) { setText(''); setFiles([]) }
  }

  return (
    <>
      <PageTitle title="Hộp thư hợp nhất" sub="Zalo OA, Facebook, web chat, tổng đài trong một màn hình"
        extra={reply && <Space.Compact style={{ width: 460 }}>
          <Input value={sim} onChange={(e) => setSim(e.target.value)} prefix={<ExperimentOutlined style={{ color: 'var(--muted)' }} />} />
          <Button onClick={async () => { const r = await act(api.post('/dev/simulate-inbound', { text: sim, displayName: 'Khách demo' })); if (r?.conversationId) setSel(r.conversationId) }}>Giả lập khách nhắn</Button>
        </Space.Compact>} />
      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(260px, 340px) 1fr', gap: 16, minHeight: 'calc(100vh - 220px)' }}>
        <Card size="small" styles={{ body: { padding: 0, maxHeight: 'calc(100vh - 230px)', overflow: 'auto' } }}>
          {convs.loading && !convs.data ? <Spin style={{ display: 'block', margin: 24 }} />
            : !convs.data?.length ? <Empty style={{ margin: 24 }} description='Chưa có hội thoại. Bấm "Giả lập khách nhắn" để thử.' />
            : <div role="list">{convs.data.map((c) => (
              <div key={c.id} role="listitem" className="conv-item" onClick={() => setSel(c.id)}
                style={{ cursor: 'pointer', padding: '10px 14px', borderBottom: '1px solid var(--line2)', background: c.id === sel ? 'var(--p50)' : undefined }}>
                <Space size={6}>{c.status === 'pending' && <Badge status="warning" />}<b>{c.full_name}</b><Tag style={{ marginInlineEnd: 0 }}>{c.account_name ?? LABEL[c.channel] ?? c.channel}</Tag></Space>
                <div><small style={{ color: 'var(--muted)' }}>{CONV_STATUS[c.status]?.[0] ?? c.status} · {dt(c.last_message_at)}</small></div>
              </div>
            ))}</div>}
        </Card>
        <Card size="small" styles={{ body: { display: 'flex', flexDirection: 'column', height: '100%' } }}
          title={cur && <Space><Link to={`/contacts/${cur.contact_id}`}>{cur.full_name}</Link><StatusTag map={CONV_STATUS} value={cur.status} /></Space>}
          extra={cur && reply && <Space>
            {cur.status !== 'closed' && <Button size="small" onClick={() => act(api.post(`/conversations/${cur.id}/status`, { status: 'closed' }), 'Đã đóng hội thoại')}>Đóng</Button>}
            {cur.status !== 'open' && <Button size="small" onClick={() => act(api.post(`/conversations/${cur.id}/status`, { status: 'open' }), 'Đã mở lại cho AI')}>Mở lại cho AI</Button>}
          </Space>}>
          {!cur ? <Empty style={{ margin: 'auto' }} description="Chọn một hội thoại" /> : <>
            <div style={{ flex: 1, overflow: 'auto', display: 'flex', flexDirection: 'column', gap: 8, padding: '4px 2px 12px', maxHeight: 'calc(100vh - 340px)' }}>
              {msgs.data?.map((m) => {
                const draft = m.status === 'draft'
                const out = m.direction === 'out'
                return (
                  <div key={m.id} style={{ alignSelf: out ? 'flex-end' : 'flex-start', maxWidth: '72%', padding: '8px 12px', borderRadius: 12,
                    background: draft ? 'var(--warn-bg)' : out ? 'var(--p)' : 'var(--bg)', color: out && !draft ? '#fff' : 'var(--text)',
                    border: draft ? '1px dashed #FAAD14' : '1px solid var(--line2)' }}>
                    {draft && <Typography.Text strong style={{ display: 'block', fontSize: 12 }}>Nháp của AI (chưa gửi)</Typography.Text>}
                    <Attachments items={m.attachments} />
                    {m.text && <div style={{ whiteSpace: 'pre-wrap' }}>{m.text}</div>}
                    <div style={{ fontSize: 11, opacity: 0.75, marginTop: 2 }}><Space size={4}>{SENDER[m.sender_type] ?? m.sender_type} · {dt(m.created_at)} <StatusIcon m={m} /></Space></div>
                    {m.status === 'failed' && <div className="msg-failed" style={{ fontSize: 12, marginTop: 4 }}>Không gửi được: {m.error ?? 'lỗi kênh'} {reply && <Button size="small" onClick={() => act(api.post(`/messages/${m.id}/resend`), 'Đã gửi lại')}>Gửi lại</Button>}</div>}
                    {draft && reply && <Button size="small" type="primary" style={{ marginTop: 6 }} onClick={() => act(api.post(`/messages/${m.id}/send-draft`, {}), 'Đã gửi')}>Duyệt & gửi</Button>}
                  </div>
                )
              })}
            </div>
            {detail.data?.account && detail.data.account.status !== 'connected' && <Alert type="error" showIcon style={{ marginBottom: 8 }}
              title={`Kênh ${detail.data.account.name} ${detail.data.account.status === 'error' ? 'đang lỗi' : 'đã ngắt'}: ${detail.data.account.last_error ?? 'kết nối lại ở trang Tích hợp'}`} />}
            {locked && <Alert type="warning" showIcon style={{ marginBottom: 8 }} className="window-closed"
              title="Đã quá thời hạn được nhắn cho khách trên kênh này. Chờ khách nhắn lại, hoặc liên hệ qua SMS, ZNS." />}
            {win?.humanAgent && <Typography.Text type="secondary" style={{ fontSize: 12, marginBottom: 4 }}>Ngoài 24 giờ: tin của nhân viên gửi bằng thẻ HUMAN_AGENT (đến {dt(win.until!)})</Typography.Text>}
            {reply && !locked && <>
              {files.length > 0 && <Space wrap style={{ marginBottom: 6 }}>{files.map((f) => <Tag key={f.id} closeIcon={<CloseOutlined />} onClose={() => setFiles((x) => x.filter((y) => y.id !== f.id))}><PaperClipOutlined /> {f.name}</Tag>)}</Space>}
              <Space.Compact style={{ width: '100%' }}>
                <Upload showUploadList={false} multiple customRequest={async ({ file, onSuccess, onError }) => {
                  const fd = new FormData(); fd.append('file', file as File); fd.append('entity', 'conversation'); fd.append('entityId', cur.id)
                  const r = await call(api.post('/attachments', fd))
                  if (r) { setFiles((x) => [...x, { id: r.id, name: r.file_name }]); onSuccess?.({}) } else onError?.(new Error('upload'))
                }}>
                  <Button icon={<PaperClipOutlined />} aria-label="Đính kèm tệp" />
                </Upload>
                <Input value={text} onChange={(e) => setText(e.target.value)} placeholder="Nhập trả lời (AI sẽ nhường 30 phút sau khi nhân viên trả lời)" onPressEnter={send} />
                <Button type="primary" className="reply-send" icon={<SendOutlined />} loading={sending} disabled={!text.trim() && !files.length} onClick={send}>Gửi</Button>
              </Space.Compact>
            </>}
          </>}
        </Card>
      </div>
    </>
  )
}
