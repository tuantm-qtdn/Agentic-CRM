import { useEffect, useState } from 'react'
import { Button, Result, Spin } from 'antd'
import { api, errorText } from '../api'

/** Trang công khai khách mở từ link hủy nhận tin trong email/SMS; không cần đăng nhập. */
export default function Unsubscribe() {
  const token = new URLSearchParams(location.search).get('t') ?? ''
  const [info, setInfo] = useState<{ store: string; channelName: string }>()
  const [error, setError] = useState<string>()
  const [done, setDone] = useState(false)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (!token) { setError('Link không hợp lệ'); return }
    api.get('/public/unsubscribe', { params: { token } }).then((r) => setInfo(r.data)).catch((e) => setError(errorText(e)))
  }, [token])
  const confirm = async () => {
    setBusy(true)
    try { await api.post('/public/unsubscribe', { token }); setDone(true) } catch (e) { setError(errorText(e)) } finally { setBusy(false) }
  }
  return (
    <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', padding: 24 }}>
      <div style={{ maxWidth: 520, width: '100%' }}>
        {error ? <Result status="warning" title="Không mở được link hủy nhận tin" subTitle={error} />
          : !info ? <div style={{ textAlign: 'center' }}><Spin /></div>
          : done ? <Result status="success" title="Bạn đã hủy nhận tin" subTitle={`${info.store} sẽ không gửi tin chăm sóc, quảng cáo qua ${info.channelName} cho bạn nữa. Tin về đơn hàng của bạn (xác nhận, giao hàng) vẫn được gửi.`} />
          : <Result status="info" title={`Hủy nhận tin từ ${info.store}`} subTitle={`Bạn sẽ không nhận tin chăm sóc, quảng cáo qua ${info.channelName} nữa. Tin về đơn hàng của bạn vẫn được gửi.`}
              extra={<Button type="primary" size="large" loading={busy} onClick={confirm}>Xác nhận hủy nhận tin</Button>} />}
      </div>
    </div>
  )
}
