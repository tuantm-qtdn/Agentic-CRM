import { useState } from 'react'
import { Badge, Button, Card, Empty, Input, List, Space, Tag, Typography } from 'antd'
import { SendOutlined, ExperimentOutlined } from '@ant-design/icons'
import { Link } from 'react-router-dom'
import { api, call } from '../api'
import { can, useAuth } from '../auth'
import { PageTitle } from '../components/common'
import { CHANNEL_LABEL, CONV_STATUS, dt, StatusTag } from '../format'
import { useLoad } from '../useLoad'
import { useRealtime } from '../realtime'

type Conv = { id: string; channel: string; status: string; last_message_at: string; full_name: string; contact_id: string }
type Msg = { id: string; direction: 'in' | 'out'; sender_type: string; text: string; status: string; created_at: string }
const SENDER: Record<string, string> = { agent: 'AI', user: 'Nhân viên', contact: 'Khách', system: 'Hệ thống' }

/** Hộp thư hợp nhất: AI agent trả lời hoặc soạn nháp, nhân viên duyệt nháp hoặc tiếp quản. */
export default function Inbox() {
  const { me } = useAuth()
  const reply = can(me, 'conversation:reply')
  const convs = useLoad<Conv[]>('/conversations')
  const [sel, setSel] = useState<string>()
  const msgs = useLoad<Msg[]>(sel ? `/conversations/${sel}/messages` : null)
  const [text, setText] = useState('')
  const [sim, setSim] = useState('Shop ơi kem chống nắng giá bao nhiêu?')
  const refresh = () => { void convs.reload(); void msgs.reload() }
  useRealtime((e) => { if (e.type.startsWith('conversation.') || e.type.startsWith('message.')) refresh() })
  const act = (p: Promise<any>, ok?: string) => call(p, ok).then((r) => { setTimeout(refresh, 400); return r })
  const cur = convs.data?.find((c) => c.id === sel)

  return (
    <>
      <PageTitle title="Hộp thư hợp nhất" sub="Zalo OA, Facebook, web chat, tổng đài trong một màn hình"
        extra={reply && <Space.Compact style={{ width: 460 }}>
          <Input value={sim} onChange={(e) => setSim(e.target.value)} prefix={<ExperimentOutlined style={{ color: 'var(--muted)' }} />} />
          <Button onClick={async () => { const r = await act(api.post('/dev/simulate-inbound', { text: sim, displayName: 'Khách demo' })); if (r?.conversationId) setSel(r.conversationId) }}>Giả lập khách nhắn</Button>
        </Space.Compact>} />
      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(260px, 340px) 1fr', gap: 16, minHeight: 'calc(100vh - 220px)' }}>
        <Card size="small" styles={{ body: { padding: 0, maxHeight: 'calc(100vh - 230px)', overflow: 'auto' } }}>
          <List loading={convs.loading && !convs.data} dataSource={convs.data} locale={{ emptyText: 'Chưa có hội thoại. Bấm "Giả lập khách nhắn" để thử.' }}
            renderItem={(c) => (
              <List.Item onClick={() => setSel(c.id)} style={{ cursor: 'pointer', padding: '10px 14px', background: c.id === sel ? 'var(--p50)' : undefined }}>
                <List.Item.Meta
                  title={<Space size={6}>{c.status === 'pending' && <Badge status="warning" />}<span>{c.full_name}</span><Tag style={{ marginInlineEnd: 0 }}>{CHANNEL_LABEL[c.channel] ?? c.channel}</Tag></Space>}
                  description={<small>{CONV_STATUS[c.status]?.[0] ?? c.status} · {dt(c.last_message_at)}</small>} />
              </List.Item>
            )} />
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
                    <div style={{ whiteSpace: 'pre-wrap' }}>{m.text}</div>
                    <div style={{ fontSize: 11, opacity: 0.75, marginTop: 2 }}>{SENDER[m.sender_type] ?? m.sender_type} · {dt(m.created_at)}</div>
                    {draft && reply && <Button size="small" type="primary" style={{ marginTop: 6 }} onClick={() => act(api.post(`/messages/${m.id}/send-draft`, {}), 'Đã gửi')}>Duyệt & gửi</Button>}
                  </div>
                )
              })}
            </div>
            {reply && <Space.Compact style={{ width: '100%' }}>
              <Input value={text} onChange={(e) => setText(e.target.value)} placeholder="Nhập trả lời (AI sẽ nhường 30 phút sau khi nhân viên trả lời)"
                onPressEnter={() => text && act(api.post(`/conversations/${cur.id}/reply`, { text })).then(() => setText(''))} />
              <Button type="primary" icon={<SendOutlined />} disabled={!text} onClick={() => act(api.post(`/conversations/${cur.id}/reply`, { text })).then(() => setText(''))}>Gửi</Button>
            </Space.Compact>}
          </>}
        </Card>
      </div>
    </>
  )
}
