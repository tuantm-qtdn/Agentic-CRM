import { useEffect, useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { Alert, Badge, Button, Card, Drawer, Empty, Grid, Image, Input, Popconfirm, Select, Space, Spin, Switch, Tabs, Tag, Tooltip, Typography } from 'antd'
import {
  ArrowLeftOutlined, BarChartOutlined, CheckOutlined, ClockCircleOutlined, ExclamationCircleOutlined, ExperimentOutlined, EyeOutlined, IdcardOutlined, PaperClipOutlined,
  RobotOutlined, SettingOutlined, UserOutlined,
} from '@ant-design/icons'
import { api, call } from '../api'
import { can, useAuth } from '../auth'
import { PageTitle } from '../components/common'
import { BrandLabel, BrandLogo } from '../components/BrandLogo'
import { CHANNEL_LABEL, CONV_STATUS, dt, StatusTag } from '../format'
import { useLoad } from '../useLoad'
import { useRealtime } from '../realtime'
import { Composer } from './inbox/Composer'
import { CustomerPanel } from './inbox/CustomerPanel'
import { SummaryBox } from './inbox/SummaryBox'
import { OnDutyDot, PresenceToggle } from '../presence'
import { AuthFileLink, AuthImage } from '../components/AuthFile'
import type { Att, Canned, Conv, Detail, Label, Msg, People } from './inbox/types'

const SENDER: Record<string, string> = { agent: 'AI', user: 'Nhân viên', contact: 'Khách', system: 'Hệ thống' }
const LABEL: Record<string, string> = { ...CHANNEL_LABEL, webchat: 'Webchat' }

/** Ảnh, tệp, vị trí, sticker trong tin nhắn (link từ kênh hoặc link tệp đã ký của CRM). */
function Attachments({ items, onRetry }: { items?: Att[]; onRetry?: () => void }) {
  if (!items?.length) return null
  return <Space orientation="vertical" size={4} style={{ marginBottom: 4 }}>
    {items.map((a, i) => {
      // M12c: tệp WhatsApp, Telegram tải về kho CRM; lỗi thì cho thử lại, đang chờ thì báo đang tải
      if (a.error) return <span key={i} className="media-failed"><PaperClipOutlined /> Không tải được tệp{onRetry && <>, <a onClick={onRetry}>thử lại</a></>}</span>
      if (!a.url && a.attachmentId) return a.type === 'image' || a.type === 'sticker' ? <AuthImage key={i} id={a.attachmentId} alt={a.name} /> : <AuthFileLink key={i} id={a.attachmentId} name={a.name} />
      if (!a.url && a.mediaId) return <i key={i}>[Đang tải tệp…]</i>
      return a.type === 'image' || a.type === 'sticker'
        ? a.url ? <Image key={i} src={a.url} alt={a.name ?? 'Ảnh'} width={180} style={{ borderRadius: 8 }} /> : <i key={i}>[Ảnh]</i>
        : a.type === 'location' && a.lat != null
          ? <a key={i} href={`https://maps.google.com/?q=${a.lat},${a.lng}`} target="_blank" rel="noopener noreferrer" style={{ color: 'inherit' }}>📍 Vị trí</a>
          : <a key={i} href={a.url} target="_blank" rel="noopener noreferrer" style={{ color: 'inherit' }}><PaperClipOutlined /> {a.name ?? 'Tệp'}</a>
    })}
  </Space>
}

/** Trạng thái tin gửi đi: chờ gửi, đã gửi, đã xem, lỗi (kèm lý do). */
function StatusIcon({ m }: { m: Msg }) {
  if (m.direction !== 'out' || m.status === 'draft' || m.status === 'internal') return null
  if (m.status === 'queued') return <Tooltip title="Đang gửi"><ClockCircleOutlined /></Tooltip>
  if (m.status === 'seen') return <Tooltip title="Khách đã xem"><EyeOutlined /></Tooltip>
  if (m.status === 'failed') return <Tooltip title={m.error ?? 'Gửi lỗi'}><ExclamationCircleOutlined style={{ color: '#ff7875' }} /></Tooltip>
  return <Tooltip title="Đã gửi"><CheckOutlined /></Tooltip>
}

const overdue = (c: { response_due_at: string | null }) => !!c.response_due_at && new Date(c.response_due_at).getTime() <= Date.now()

/**
 * Hộp thư hợp nhất (M4): danh sách có tab Của tôi / Chưa giao / Tất cả và bộ lọc; luồng chat với ghi chú nội bộ, trả lời mẫu, tệp;
 * cột khách bên phải. Trên điện thoại: danh sách và chat là hai màn, cột khách mở thành ngăn kéo.
 */
export default function Inbox() {
  const { me } = useAuth()
  const reply = can(me, 'conversation:reply')
  const manage = can(me, 'conversation:manage')
  const screens = Grid.useBreakpoint()
  const wide = !!screens.xl
  const narrow = !screens.lg
  const [sp, setSp] = useSearchParams()
  const sel = sp.get('c') ?? undefined
  const setSel = (id?: string) => setSp((p) => { const n = new URLSearchParams(p); if (id) n.set('c', id); else n.delete('c'); return n }, { replace: true })

  const [tab, setTab] = useState<'mine' | 'unassigned' | 'all'>('all')
  const [filters, setFilters] = useState<{ status: string; channel?: string; labelId?: string; unread?: boolean; overdue?: boolean; q?: string }>({ status: 'active' })
  const [q, setQ] = useState('')
  const params = useMemo(() => ({ tab, ...filters, unread: filters.unread ? 'true' : undefined, overdue: filters.overdue ? 'true' : undefined }), [tab, filters])
  const convs = useLoad<{ items: Conv[]; nextBefore: string | null }>('/conversations', params)
  const [more, setMore] = useState<Conv[]>([])
  const [moreCursor, setMoreCursor] = useState<string | null>(null)
  useEffect(() => { setMore([]); setMoreCursor(convs.data?.nextBefore ?? null) }, [convs.data])
  const counts = useLoad<{ mineUnread: number; unassigned: number; overdue: number }>('/inbox/counts')
  const labels = useLoad<Label[]>('/inbox/labels')
  const people = useLoad<People>('/inbox/people')
  const canned = useLoad<Canned[]>('/inbox/canned')
  const detail = useLoad<Detail>(sel ? `/conversations/${sel}` : null)
  const msgs = useLoad<Msg[]>(sel ? `/conversations/${sel}/messages` : null)
  const [draft, setDraft] = useState('')
  const [panel, setPanel] = useState(false)
  const [sim, setSim] = useState('Shop ơi kem chống nắng giá bao nhiêu?')

  const refresh = () => { void convs.reload(); void counts.reload(); void msgs.reload(); void detail.reload() }
  useRealtime((e) => { if (e.type.startsWith('conversation.') || e.type.startsWith('message.')) refresh() })
  const act = (p: Promise<any>, ok?: string) => call(p, ok).then((r) => { setTimeout(refresh, 300); return r })

  // Mở hội thoại thì đánh dấu đã đọc (cả khi có tin mới trong lúc đang xem)
  const lastId = msgs.data?.[msgs.data.length - 1]?.id
  useEffect(() => { if (sel && lastId) void api.post(`/conversations/${sel}/read`).then(() => { void counts.reload(); void convs.reload() }).catch(() => undefined) }, [sel, lastId]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setDraft('') }, [sel])

  const list = [...(convs.data?.items ?? []), ...more]
  const cur = detail.data?.id === sel ? detail.data : undefined
  const locked = cur ? !cur.window.open : false
  const loadMore = async () => {
    if (!moreCursor) return
    const r = await call(api.get('/conversations', { params: { ...params, before: moreCursor } }))
    if (r) { setMore((m) => [...m, ...r.items]); setMoreCursor(r.nextBefore) }
  }

  const listCol = (
    <Card size="small" styles={{ body: { padding: 0 } }} className="inbox-list">
      <Tabs size="small" activeKey={tab} onChange={(k) => setTab(k as typeof tab)} style={{ padding: '0 12px' }} items={[
        { key: 'mine', label: <span>Của tôi {counts.data?.mineUnread ? <Badge count={counts.data.mineUnread} size="small" /> : null}</span> },
        { key: 'unassigned', label: <span>Chưa giao {counts.data?.unassigned ? <Badge count={counts.data.unassigned} size="small" color="orange" /> : null}</span> },
        { key: 'all', label: 'Tất cả' },
      ]} />
      <div style={{ padding: '0 12px 8px', display: 'flex', flexDirection: 'column', gap: 6 }}>
        <Input.Search allowClear placeholder="Tên, SĐT, nội dung tin" value={q} onChange={(e) => setQ(e.target.value)} onSearch={(v) => setFilters((f) => ({ ...f, q: v || undefined }))} aria-label="Tìm hội thoại" />
        <Space wrap size={6}>
          <Select size="small" style={{ width: 120 }} value={filters.status} onChange={(status) => setFilters((f) => ({ ...f, status }))} aria-label="Trạng thái"
            options={[{ value: 'active', label: 'Đang xử lý' }, { value: 'open', label: 'Đang mở' }, { value: 'pending', label: 'Chờ nhân viên' }, { value: 'closed', label: 'Đã đóng' }]} />
          <Select size="small" style={{ width: 110 }} allowClear placeholder="Kênh" value={filters.channel} onChange={(channel) => setFilters((f) => ({ ...f, channel }))}
            options={['zalo', 'messenger', 'instagram', 'whatsapp', 'telegram', 'webchat'].map((v) => ({ value: v, label: <BrandLabel id={v} size={14}>{LABEL[v] ?? v}</BrandLabel> }))} />
          {(labels.data?.length ?? 0) > 0 && <Select size="small" style={{ width: 120 }} allowClear placeholder="Nhãn" value={filters.labelId} onChange={(labelId) => setFilters((f) => ({ ...f, labelId }))}
            options={labels.data!.map((l) => ({ value: l.id, label: l.name }))} />}
          <span style={{ fontSize: 12 }}><Switch size="small" checked={!!filters.unread} onChange={(unread) => setFilters((f) => ({ ...f, unread }))} aria-label="Chỉ chưa đọc" /> Chưa đọc</span>
          <span style={{ fontSize: 12 }}><Switch size="small" checked={!!filters.overdue} onChange={(o) => setFilters((f) => ({ ...f, overdue: o }))} aria-label="Chỉ quá hạn" /> Quá hạn{counts.data?.overdue ? ` (${counts.data.overdue})` : ''}</span>
        </Space>
      </div>
      <div style={{ maxHeight: narrow ? undefined : 'calc(100vh - 330px)', overflow: 'auto', borderTop: '1px solid var(--line2)' }}>
        {convs.loading && !convs.data ? <Spin style={{ display: 'block', margin: 24 }} />
          : !list.length ? <Empty style={{ margin: 24 }} description={tab === 'mine' ? 'Chưa có hội thoại nào giao cho bạn' : 'Không có hội thoại'} />
          : <div role="list">{list.map((c) => (
            <div key={c.id} role="listitem" className="conv-item" onClick={() => setSel(c.id)}
              style={{ cursor: 'pointer', padding: '10px 14px', borderBottom: '1px solid var(--line2)', background: c.id === sel ? 'var(--p50)' : undefined }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6 }}>
                <Space size={6} style={{ minWidth: 0 }}>
                  {c.unread > 0 ? <Badge count={c.unread} size="small" className="conv-unread" /> : null}
                  <b style={{ fontWeight: c.unread ? 700 : 500 }}>{c.full_name}</b>
                  <Tag style={{ marginInlineEnd: 0 }} icon={<BrandLogo id={c.channel} size={13} title={LABEL[c.channel]} />} className="conv-channel">{c.account_name ?? LABEL[c.channel] ?? c.channel}</Tag>
                </Space>
                <small style={{ color: 'var(--muted)', whiteSpace: 'nowrap' }}>{dt(c.last_message_at).slice(0, 16)}</small>
              </div>
              <div style={{ fontSize: 13, color: 'var(--muted)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{c.preview ?? ''}</div>
              <Space size={4} wrap style={{ marginTop: 2 }}>
                {c.mode === 'human' ? <Tag icon={<UserOutlined />} color="blue">Nhân viên</Tag> : c.ai_active === false ? <Tag color="orange" className="conv-waiting-staff">Chờ nhân viên</Tag> : <Tag icon={<RobotOutlined />}>AI</Tag>}
                {c.status === 'pending' && <Tag color="warning">Chờ nhân viên</Tag>}
                {overdue(c) && <Tag color="error" className="conv-overdue">Quá hạn</Tag>}
                {c.assignee_name ? <small style={{ color: 'var(--muted)' }}>{c.assignee_name}</small> : <small style={{ color: '#d46b08' }}>Chưa giao</small>}
                {c.labels.map((l) => <Tag key={l.id} color={l.color}>{l.name}</Tag>)}
              </Space>
            </div>
          ))}
          {moreCursor && <Button type="link" block onClick={loadMore}>Tải thêm</Button>}
          </div>}
      </div>
    </Card>
  )

  const chatCol = !sel ? <Card size="small"><Empty style={{ margin: 48 }} description="Chọn một hội thoại" /></Card> : (
    <Card size="small" className="inbox-chat" styles={{ title: { whiteSpace: 'normal', overflow: 'visible' }, body: { display: 'flex', flexDirection: 'column', height: narrow ? 'calc(100vh - 200px)' : 'calc(100vh - 250px)' } }}
      title={cur && <Space wrap size={6}>
        {narrow && <Button size="small" icon={<ArrowLeftOutlined />} onClick={() => setSel()} aria-label="Về danh sách" />}
        <BrandLogo id={cur.channel} size={18} title={LABEL[cur.channel]} />
        <Link to={`/contacts/${cur.contact_id}`}>{list.find((c) => c.id === sel)?.full_name ?? 'Khách'}</Link>
        <StatusTag map={CONV_STATUS} value={cur.status} />
        {cur.mode === 'human' ? <Tag icon={<UserOutlined />} color="blue" className="conv-mode">Nhân viên xử lý</Tag>
          : cur.ai_active === false ? <Tag color="orange" className="conv-mode">Chờ nhân viên (AI đang tắt)</Tag> : <Tag icon={<RobotOutlined />} className="conv-mode">AI xử lý</Tag>}
      </Space>}
      extra={cur && <Space wrap size={6}>
        {!wide && <Button size="small" icon={<IdcardOutlined />} onClick={() => setPanel(true)}>Khách</Button>}
        {reply && <Select size="small" style={{ width: 170 }} className="assignee-select" placeholder="Chưa giao" allowClear value={cur.assignee_id ?? undefined}
          disabled={!manage && !!cur.assignee_id && cur.assignee_id !== me?.userId} aria-label="Người phụ trách"
          options={(people.data?.users ?? []).map((u) => ({ value: u.id, label: u.full_name, title: u.onDuty ? 'Đang trực' : 'Vắng' }))} showSearch optionFilterProp="label"
          optionRender={(o) => <Space size={6}><OnDutyDot on={people.data?.users.find((u) => u.id === o.value)?.onDuty} />{o.label}</Space>}
          onChange={(userId) => act(api.post(`/conversations/${cur.id}/assign`, { userId: userId ?? null }), userId ? 'Đã giao' : 'Đã bỏ giao')} />}
        {reply && !cur.assignee_id && !(cur.mode === 'ai' && cur.ai_active === false && cur.status !== 'closed') && <Button size="small" onClick={() => act(api.post(`/conversations/${cur.id}/claim`), 'Đã nhận hội thoại')}>Nhận</Button>}
        {reply && cur.mode === 'ai' && cur.status !== 'closed' && (cur.ai_active === false
          ? <Button size="small" type="primary" onClick={() => act(api.post(`/conversations/${cur.id}/take-over`), 'Đã nhận xử lý')}>Nhận xử lý</Button>
          : <Button size="small" onClick={() => act(api.post(`/conversations/${cur.id}/take-over`), 'Đã tiếp quản, AI tạm dừng')}>Tiếp quản</Button>)}
        {reply && cur.mode === 'human' && cur.ai_active !== false && <Button size="small" icon={<RobotOutlined />} onClick={() => act(api.post(`/conversations/${cur.id}/return-to-ai`), 'Đã trả lại cho AI')}>Trả lại AI</Button>}
        {reply && cur.status !== 'closed' && <Popconfirm title="Đóng hội thoại?" okText="Đóng" cancelText="Hủy" onConfirm={() => act(api.post(`/conversations/${cur.id}/close`), 'Đã đóng hội thoại')}>
          <Button size="small">Đóng</Button>
        </Popconfirm>}
        {reply && cur.status === 'closed' && <Button size="small" onClick={() => act(api.post(`/conversations/${cur.id}/reopen`), 'Đã mở lại')}>Mở lại</Button>}
      </Space>}>
      {cur && reply && <Select mode="multiple" size="small" placeholder="Gắn nhãn" className="label-select" optionFilterProp="label" style={{ marginBottom: 8 }} value={cur.labels.map((l) => l.id)} aria-label="Nhãn hội thoại"
        options={(labels.data ?? []).map((l) => ({ value: l.id, label: l.name }))} maxTagCount="responsive"
        onChange={(labelIds) => act(api.put(`/conversations/${cur.id}/labels`, { labelIds }))} />}
      {cur && (cur.summary || cur.mode === 'human') && <SummaryBox convId={cur.id} summary={cur.summary} at={cur.summary_at} canEdit={reply}
        handoffReason={cur.mode === 'human' ? cur.handoff_reason : null} onSaved={() => setTimeout(refresh, 300)} />}
      <div style={{ flex: 1, overflow: 'auto', display: 'flex', flexDirection: 'column', gap: 8, padding: '4px 2px 12px' }}>
        {msgs.data?.map((m) => {
          if (m.kind === 'system') return <div key={m.id} className="msg-system" style={{ alignSelf: 'center', fontSize: 12, color: 'var(--muted)' }}>{m.text} · {dt(m.created_at)}</div>
          const note = m.kind === 'note'
          const draftMsg = m.status === 'draft'
          const out = m.direction === 'out'
          return (
            <div key={m.id} className={note ? 'msg-note' : undefined} style={{ alignSelf: out ? 'flex-end' : 'flex-start', maxWidth: '72%', padding: '8px 12px', borderRadius: 12,
              background: note || draftMsg ? 'var(--warn-bg)' : out ? 'var(--p)' : 'var(--bg)', color: out && !draftMsg && !note ? '#fff' : 'var(--text)',
              border: draftMsg ? '1px dashed #FAAD14' : note ? '1px solid #FAAD14' : '1px solid var(--line2)' }}>
              {draftMsg && <Typography.Text strong style={{ display: 'block', fontSize: 12 }}>Nháp của AI (chưa gửi)</Typography.Text>}
              {note && <Typography.Text strong style={{ display: 'block', fontSize: 12 }}>Ghi chú nội bộ (khách không thấy)</Typography.Text>}
              <Attachments items={m.attachments} onRetry={() => act(api.post(`/conversations/${sel}/messages/${m.id}/media/retry`, {}), 'Đã thử tải lại tệp')} />
              {m.text && <div style={{ whiteSpace: 'pre-wrap' }}>{m.text}</div>}
              <div style={{ fontSize: 11, opacity: 0.75, marginTop: 2 }}><Space size={4}>{m.sender_name ?? SENDER[m.sender_type] ?? m.sender_type} · {dt(m.created_at)} <StatusIcon m={m} /></Space></div>
              {m.status === 'failed' && <div className="msg-failed" style={{ fontSize: 12, marginTop: 4 }}>Không gửi được: {m.error ?? 'lỗi kênh'} {reply && <Button size="small" onClick={() => act(api.post(`/messages/${m.id}/resend`), 'Đã gửi lại')}>Gửi lại</Button>}</div>}
              {draftMsg && reply && <Button size="small" type="primary" style={{ marginTop: 6 }} onClick={() => act(api.post(`/messages/${m.id}/send-draft`, {}), 'Đã gửi')}>Duyệt & gửi</Button>}
            </div>
          )
        })}
      </div>
      {cur?.account && cur.account.status !== 'connected' && <Alert type="error" showIcon style={{ marginBottom: 8 }}
        title={`Kênh ${cur.account.name} ${cur.account.status === 'error' ? 'đang lỗi' : 'đã ngắt'}: ${cur.account.last_error ?? 'kết nối lại ở trang Tích hợp'}`} />}
      {locked && <Alert type="warning" showIcon style={{ marginBottom: 8 }} className="window-closed"
        title="Đã quá thời hạn được nhắn cho khách trên kênh này. Chờ khách nhắn lại, hoặc liên hệ qua SMS, ZNS. Vẫn ghi chú nội bộ được." />}
      {cur?.window.humanAgent && <Typography.Text type="secondary" style={{ fontSize: 12, marginBottom: 4 }}>Ngoài 24 giờ: tin của nhân viên gửi bằng thẻ HUMAN_AGENT (đến {dt(cur.window.until!)})</Typography.Text>}
      {reply && cur && <Composer convId={cur.id} locked={locked} canned={canned.data ?? []} people={(people.data?.users ?? []).filter((u) => u.id !== me?.userId)}
        value={draft} onChange={setDraft} onSent={() => setTimeout(refresh, 300)} />}
    </Card>
  )

  const panelBody = cur && <CustomerPanel key={cur.contact_id} contactId={cur.contact_id} channel={cur.channel} conversationId={cur.id} onComposer={(t) => { setDraft(t); setPanel(false) }} />

  return (
    <>
      <PageTitle title="Hộp thư hợp nhất" sub="Zalo OA, Facebook, Instagram, WhatsApp, Telegram, web chat trong một màn hình"
        extra={<Space wrap>
          {reply && <PresenceToggle />}
          {reply && !narrow && <Space.Compact className="inbox-simulate">
            <Input value={sim} title={sim} onChange={(e) => setSim(e.target.value)} prefix={<ExperimentOutlined style={{ color: 'var(--muted)' }} />} aria-label="Tin giả lập" />
            <Button onClick={async () => { const r = await act(api.post('/dev/simulate-inbound', { text: sim, displayName: 'Khách demo' })); if (r?.conversationId) setSel(r.conversationId) }}>Giả lập khách nhắn</Button>
          </Space.Compact>}
          {can(me, 'report:read') && <Link to="/inbox/report"><Button icon={<BarChartOutlined />}>Báo cáo</Button></Link>}
          <Link to="/inbox/settings"><Button icon={<SettingOutlined />}>Cài đặt</Button></Link>
        </Space>} />
      {narrow ? (sel ? chatCol : listCol) : (
        <div style={{ display: 'grid', gridTemplateColumns: wide ? 'minmax(280px, 360px) 1fr 300px' : 'minmax(280px, 340px) 1fr', gap: 16 }}>
          {listCol}
          {chatCol}
          {wide && <Card size="small" title="Khách hàng" styles={{ body: { maxHeight: 'calc(100vh - 290px)', overflow: 'auto' } }}>{panelBody ?? <Empty description="Chọn một hội thoại" />}</Card>}
        </div>
      )}
      <Drawer open={panel && !wide} onClose={() => setPanel(false)} title="Khách hàng" size={narrow ? 340 : 380}>{panelBody}</Drawer>
    </>
  )
}
