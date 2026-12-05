import { useEffect, useState } from 'react'
import { Button, Input, Result, Spin, Typography } from 'antd'
import { api, errorText } from '../api'

type Info = { shop: string; question: string; followUp: string; thankYou: string; answered: boolean; score: number | null }

/** Trang khảo sát công khai: khách mở từ link trong SMS/email, chấm 0–10 và góp ý; không cần đăng nhập. */
export default function Survey() {
  const raw = new URLSearchParams(location.search).get('t') ?? ''
  const [tenantId, token] = [raw.slice(0, 36), raw.slice(37)]
  const [info, setInfo] = useState<Info>()
  const [error, setError] = useState<string>()
  const [score, setScore] = useState<number | null>(null)
  const [comment, setComment] = useState('')
  const [done, setDone] = useState(false)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (!tenantId || !token) { setError('Link không hợp lệ'); return }
    api.get(`/public/surveys/${tenantId}/${token}`).then((r) => { setInfo(r.data); setScore(r.data.score) }).catch((e) => setError(errorText(e)))
  }, [tenantId, token])
  const send = async () => {
    if (score === null) return
    setBusy(true)
    try { await api.post(`/public/surveys/${tenantId}/${token}`, { score, comment: comment.trim() || undefined }); setDone(true) } catch (e) { setError(errorText(e)) } finally { setBusy(false) }
  }
  return (
    <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', padding: 16 }}>
      <div style={{ maxWidth: 560, width: '100%' }} className="survey-page">
        {error ? <Result status="warning" title="Không mở được khảo sát" subTitle={error} />
          : !info ? <div style={{ textAlign: 'center' }}><Spin /></div>
          : done ? <Result status="success" title="Cảm ơn bạn!" subTitle={info.thankYou || `${info.shop} đã nhận được đánh giá của bạn.`} />
          : <>
            <Typography.Text type="secondary">{info.shop}</Typography.Text>
            <Typography.Title level={4} style={{ marginTop: 4 }}>{info.question}</Typography.Title>
            <div role="radiogroup" aria-label="Điểm từ 0 đến 10" style={{ display: 'grid', gridTemplateColumns: 'repeat(11, 1fr)', gap: 4, margin: '16px 0 4px' }}>
              {Array.from({ length: 11 }, (_, i) => (
                <Button key={i} role="radio" aria-checked={score === i} aria-label={`${i} điểm`} type={score === i ? 'primary' : 'default'}
                  style={{ padding: 0, height: 44 }} onClick={() => setScore(i)}>{i}</Button>
              ))}
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, color: 'var(--muted, #888)', marginBottom: 16 }}>
              <span>Chắc chắn không</span><span>Chắc chắn có</span>
            </div>
            {info.followUp && <Typography.Paragraph style={{ marginBottom: 6 }}>{info.followUp}</Typography.Paragraph>}
            <Input.TextArea aria-label="Góp ý" rows={4} maxLength={2000} value={comment} onChange={(e) => setComment(e.target.value)} placeholder="Không bắt buộc" />
            <Button type="primary" size="large" block style={{ marginTop: 16 }} disabled={score === null} loading={busy} onClick={() => void send()}>
              {info.answered ? 'Cập nhật đánh giá' : 'Gửi đánh giá'}
            </Button>
          </>}
      </div>
    </div>
  )
}
