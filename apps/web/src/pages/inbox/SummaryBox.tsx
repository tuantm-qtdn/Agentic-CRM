import { useState } from 'react'
import { Button, Card, Input, Space, Typography } from 'antd'
import { EditOutlined, RobotOutlined } from '@ant-design/icons'
import { api, call } from '../../api'
import { dt } from '../../format'

/**
 * Tóm tắt hội thoại cho người tiếp nhận: AI tự tóm khi chuyển nhân viên (nếu trợ lý A4 bật), nhân viên bấm tóm lại hoặc sửa tay.
 * Chỉ hiện khi đã có tóm tắt hoặc hội thoại đang do nhân viên xử lý.
 */
export function SummaryBox({ convId, summary, at, handoffReason, canEdit, onSaved }: {
  convId: string; summary: string | null; at: string | null; handoffReason: string | null; canEdit: boolean; onSaved: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [edit, setEdit] = useState<string | null>(null)
  const ai = async () => {
    setBusy(true)
    const r = await call(api.post(`/conversations/${convId}/ai-summary`), 'Đã tóm tắt hội thoại')
    setBusy(false)
    if (r) onSaved()
  }
  const save = async () => {
    if (!edit?.trim()) return
    setBusy(true)
    const r = await call(api.put(`/conversations/${convId}/summary`, { summary: edit.trim() }), 'Đã lưu tóm tắt')
    setBusy(false)
    if (r) { setEdit(null); onSaved() }
  }
  return (
    <Card size="small" className="conv-summary" style={{ marginBottom: 8, background: 'var(--p50)' }} styles={{ body: { padding: '8px 12px' } }}>
      <Space style={{ width: '100%', justifyContent: 'space-between' }} wrap>
        <Typography.Text strong><RobotOutlined /> {handoffReason ? `AI chuyển nhân viên: ${handoffReason}` : 'Tóm tắt hội thoại'}</Typography.Text>
        {canEdit && edit === null && <Space size={4}>
          <Button size="small" className="ai-summary-btn" loading={busy} onClick={ai}>{summary ? 'AI tóm tắt lại' : 'AI tóm tắt'}</Button>
          <Button size="small" icon={<EditOutlined />} aria-label="Sửa tóm tắt" onClick={() => setEdit(summary ?? '')} />
        </Space>}
      </Space>
      {edit !== null ? <div style={{ marginTop: 6 }}>
        <Input.TextArea value={edit} onChange={(e) => setEdit(e.target.value)} autoSize={{ minRows: 2, maxRows: 8 }} maxLength={2000} aria-label="Tóm tắt" />
        <Space style={{ marginTop: 6 }}>
          <Button size="small" type="primary" loading={busy} disabled={!edit.trim()} onClick={save}>Lưu</Button>
          <Button size="small" onClick={() => setEdit(null)}>Hủy</Button>
        </Space>
      </div> : summary
        ? <div className="conv-summary-text" style={{ whiteSpace: 'pre-wrap', marginTop: 4, fontSize: 13 }}>{summary}{at && <div style={{ fontSize: 11, color: 'var(--muted)' }}>Cập nhật {dt(at)}</div>}</div>
        : <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 4 }}>Chưa có tóm tắt. Bấm AI tóm tắt để nắm nhanh khách đang cần gì.</div>}
    </Card>
  )
}
