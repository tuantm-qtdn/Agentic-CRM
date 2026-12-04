import { Alert, Button, Divider, Form, Input, Typography } from 'antd'
import { LoginOutlined, MailOutlined, MessageOutlined, RobotOutlined, ShopOutlined, ThunderboltOutlined } from '@ant-design/icons'
import { devLoginEnabled, oidcEnabled, oidcLogin } from '../oidc'
import { api, call } from '../api'

/** Đăng nhập dev/demo (không mật khẩu). Production chuyển sang Keycloak OIDC. */
export default function Login() {
  const lastError = sessionStorage.getItem('crm_login_error')
  if (lastError) sessionStorage.removeItem('crm_login_error')
  const onFinish = async (v: any) => {
    const r = await call(api.post('/auth/dev-login', v))
    if (r) { localStorage.setItem('crm_token', r.token); location.href = '/' }
  }
  return (
    <div className="login">
      <div className="login-hero">
        <div className="login-grid" />
        <div className="login-brand"><span className="logo-mark">CRM</span><div><b>Agentic CRM</b><span>Bán hàng & chăm sóc khách hàng có AI</span></div></div>
        <h1>Chào mừng đến với<br />Agentic CRM</h1>
        <p>Một nơi quản lý khách hàng, hội thoại đa kênh, cơ hội bán hàng và đơn hàng, với AI Agent hỗ trợ trả lời và chốt đơn.</p>
        <div className="login-feature"><span className="ic"><MessageOutlined /></span> Hộp thư hợp nhất Zalo, Facebook, web chat, tổng đài</div>
        <div className="login-feature"><span className="ic"><RobotOutlined /></span> AI Agent trả lời, tạo đơn, có duyệt theo mức rủi ro</div>
        <div className="login-feature"><span className="ic"><ThunderboltOutlined /></span> Pipeline bán hàng, công việc và chiến dịch SMS/Email</div>
      </div>
      <div className="login-form">
        <div className="login-card">
          <h2>Đăng nhập</h2>
          {lastError && <Alert type="warning" showIcon style={{ marginBottom: 16 }} title={lastError} />}
          {oidcEnabled && <Button type="primary" size="large" block icon={<LoginOutlined />} onClick={() => oidcLogin()}>Đăng nhập bằng tài khoản doanh nghiệp</Button>}
          {oidcEnabled && devLoginEnabled && <Divider plain>hoặc đăng nhập demo</Divider>}
          {devLoginEnabled && <>
          {!oidcEnabled && <Typography.Paragraph type="secondary" style={{ marginBottom: 24 }}>Môi trường demo: đăng nhập bằng mã cửa hàng và email, không cần mật khẩu.</Typography.Paragraph>}
          <Form layout="vertical" onFinish={onFinish} requiredMark={false} initialValues={{ tenantSlug: 'shop-demo', email: 'chu@shop-demo.vn' }}>
            <Form.Item name="tenantSlug" label="Mã cửa hàng" rules={[{ required: true, message: 'Nhập mã cửa hàng' }]}>
              <Input prefix={<ShopOutlined style={{ color: 'var(--muted)' }} />} placeholder="vd shop-demo" />
            </Form.Item>
            <Form.Item name="email" label="Email" rules={[{ required: true, type: 'email', message: 'Nhập email hợp lệ' }]}>
              <Input autoFocus prefix={<MailOutlined style={{ color: 'var(--muted)' }} />} placeholder="ban@cuahang.vn" />
            </Form.Item>
            <Button type={oidcEnabled ? 'default' : 'primary'} htmlType="submit" block style={{ marginTop: 8 }}>Đăng nhập demo</Button>
          </Form>
          </>}
        </div>
      </div>
    </div>
  )
}
