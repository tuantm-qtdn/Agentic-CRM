import { useEffect, useState } from 'react'
import { Alert, Button, Spin } from 'antd'
import { oidcCallback } from '../oidc'

/** Keycloak chuyển về đây sau khi đăng nhập: đổi mã lấy token rồi vào ứng dụng. */
export default function OidcCallback() {
  const [err, setErr] = useState<string>()
  useEffect(() => { oidcCallback().then(() => { location.replace('/') }).catch((e) => setErr(e?.message ?? 'Đăng nhập không thành công')) }, [])
  return err
    ? <div style={{ maxWidth: 480, margin: '80px auto' }}><Alert type="error" showIcon title="Đăng nhập không thành công" description={err} action={<Button href="/login">Thử lại</Button>} /></div>
    : <Spin style={{ display: 'block', margin: 80 }} />
}
