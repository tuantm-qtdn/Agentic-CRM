import { useMemo, useState } from 'react'
import { Button, Input, Mentions, Segmented, Space, Tag, Tooltip, Typography, Upload } from 'antd'
import { BulbOutlined, CloseOutlined, PaperClipOutlined, SendOutlined } from '@ant-design/icons'
import { api, call } from '../../api'
import { message } from '../../feedback'
import type { Canned, Person } from './types'

/**
 * Ô soạn tin: chuyển giữa Trả lời (gửi khách) và Ghi chú (nội bộ, gõ @ để nhắc đồng nghiệp).
 * Gõ "/" ở đầu để chọn trả lời mẫu; biến như {ten_khach} được điền theo hội thoại.
 */
export function Composer({ convId, locked, canned, people, onSent, value, onChange }: {
  convId: string; locked: boolean; canned: Canned[]; people: Person[]; onSent: () => void
  value: string; onChange: (v: string) => void
}) {
  const [mode, setMode] = useState<'reply' | 'note'>('reply')
  const [note, setNote] = useState('')
  const [mentioned, setMentioned] = useState<{ id: string; name: string }[]>([])
  const [files, setFiles] = useState<{ id: string; name: string }[]>([])
  const [busy, setBusy] = useState(false)
  const [suggesting, setSuggesting] = useState(false)
  // AI gợi ý câu trả lời cho tin cuối của khách: chỉ điền vào ô soạn, nhân viên đọc, sửa rồi mới gửi
  const suggest = async () => {
    setSuggesting(true)
    const r = await call(api.post(`/conversations/${convId}/ai-suggest`))
    setSuggesting(false)
    if (r?.text) onChange(r.text)
  }
  const text = value

  // Gõ "/" để lọc mẫu theo phím tắt hoặc tiêu đề
  const slash = mode === 'reply' && text.startsWith('/') ? text.slice(1).toLowerCase() : null
  const matches = useMemo(() => slash === null ? [] : canned.filter((c) => c.shortcut.toLowerCase().includes(slash) || c.title.toLowerCase().includes(slash)).slice(0, 8), [slash, canned])
  const pick = async (c: Canned) => {
    const r = await call(api.post(`/conversations/${convId}/render-canned`, { cannedId: c.id }))
    if (!r) return
    onChange(r.text)
    if (r.missing?.length) message.warning(`Chưa có dữ liệu cho: ${r.missing.join(', ')}. Kiểm tra lại trước khi gửi.`)
  }

  const send = async () => {
    if (busy) return
    if (mode === 'note') {
      if (!note.trim()) return
      setBusy(true)
      const ids = mentioned.filter((m) => note.includes(`@${m.name}`)).map((m) => m.id)
      const r = await call(api.post(`/conversations/${convId}/notes`, { text: note.trim(), mentions: ids }))
      setBusy(false)
      if (r) { setNote(''); setMentioned([]); onSent() }
      return
    }
    if (matches.length && slash !== null) return void pick(matches[0]!)
    if (!text.trim() && !files.length) return
    setBusy(true)
    const r = await call(api.post(`/conversations/${convId}/reply`, { text: text.trim(), attachmentIds: files.map((f) => f.id) }))
    setBusy(false)
    if (r) { onChange(''); setFiles([]); onSent() }
  }

  return (
    <div className="composer">
      <Segmented size="small" value={mode} onChange={(v) => setMode(v as 'reply' | 'note')} style={{ marginBottom: 6 }}
        options={[{ value: 'reply', label: 'Trả lời khách', disabled: locked }, { value: 'note', label: 'Ghi chú nội bộ' }]} />
      {mode === 'note' ? (
        <Space.Compact style={{ width: '100%' }}>
          <Mentions value={note} onChange={setNote} rows={2} placeholder="Ghi chú chỉ nhân viên thấy. Gõ @ để nhắc đồng nghiệp" className="note-input"
            style={{ background: 'var(--warn-bg)' }} autoSize={{ minRows: 1, maxRows: 5 }}
            options={people.map((u) => ({ key: u.id, value: u.full_name, label: u.full_name }))}
            onSelect={(o) => { const u = people.find((x) => x.full_name === o.value); if (u) setMentioned((m) => [...m.filter((x) => x.id !== u.id), { id: u.id, name: u.full_name }]) }}
            onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) void send() }} />
          <Button type="primary" className="note-send" loading={busy} disabled={!note.trim()} onClick={send}>Lưu ghi chú</Button>
        </Space.Compact>
      ) : locked ? null : <>
        {matches.length > 0 && <div className="canned-picker" role="listbox" style={{ border: '1px solid var(--line2)', borderRadius: 8, marginBottom: 6, maxHeight: 220, overflow: 'auto', background: 'var(--bg)' }}>
          {matches.map((c) => (
            <div key={c.id} role="option" aria-selected={false} onClick={() => pick(c)} style={{ padding: '6px 10px', cursor: 'pointer', borderBottom: '1px solid var(--line2)' }}>
              <Typography.Text code>/{c.shortcut}</Typography.Text> <b>{c.title}</b>{c.scope === 'personal' && <Tag style={{ marginLeft: 6 }}>Cá nhân</Tag>}
              <div style={{ fontSize: 12, color: 'var(--muted)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{c.body}</div>
            </div>
          ))}
        </div>}
        {files.length > 0 && <Space wrap style={{ marginBottom: 6 }}>{files.map((f) => <Tag key={f.id} closeIcon={<CloseOutlined />} onClose={() => setFiles((x) => x.filter((y) => y.id !== f.id))}><PaperClipOutlined /> {f.name}</Tag>)}</Space>}
        <Space.Compact style={{ width: '100%' }}>
          <Upload showUploadList={false} multiple customRequest={async ({ file, onSuccess, onError }) => {
            const fd = new FormData(); fd.append('file', file as File); fd.append('entity', 'conversation'); fd.append('entityId', convId)
            const r = await call(api.post('/attachments', fd))
            if (r) { setFiles((x) => [...x, { id: r.id, name: r.file_name }]); onSuccess?.({}) } else onError?.(new Error('upload'))
          }}>
            <Button icon={<PaperClipOutlined />} aria-label="Đính kèm tệp" />
          </Upload>
          <Input.TextArea value={text} onChange={(e) => onChange(e.target.value)} autoSize={{ minRows: 1, maxRows: 6 }} className="reply-input"
            placeholder='Nhập trả lời, gõ "/" để chọn mẫu (Enter gửi, Shift+Enter xuống dòng)'
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send() } }} />
          <Tooltip title="AI gợi ý câu trả lời (anh/chị đọc, sửa rồi mới gửi)">
            <Button icon={<BulbOutlined />} className="ai-suggest-btn" loading={suggesting} onClick={suggest} aria-label="AI gợi ý" />
          </Tooltip>
          <Button type="primary" className="reply-send" icon={<SendOutlined />} loading={busy} disabled={!text.trim() && !files.length} onClick={send}>Gửi</Button>
        </Space.Compact>
      </>}
    </div>
  )
}
