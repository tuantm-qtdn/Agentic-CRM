import { useState, type ReactNode } from 'react'
import { Alert, Button, Card, Checkbox, Form, Input } from 'antd'
import { CheckCircleFilled, HomeOutlined, MedicineBoxOutlined, ShopOutlined, SkinOutlined, TableOutlined } from '@ant-design/icons'
import { api, call, switchTenant } from '../api'
import { PageTitle } from '../components/common'
import { useLoad } from '../useLoad'
import { useAuth } from '../auth'
import { lacksName } from '../components/NamePrompt'

type Industry = { key: string; name: string; description: string; version: number }
const ICON: Record<string, ReactNode> = { spa: <SkinOutlined />, real_estate: <HomeOutlined />, retail: <ShopOutlined />, furniture: <TableOutlined />, clinic: <MedicineBoxOutlined /> }

/**
 * Tạo cửa hàng mới: chọn ngành dạng thẻ (5 ngành và "Khác" dùng gói bán lẻ). Ngành chọn rồi không đổi được (Q3);
 * cửa hàng được khởi tạo sẵn pipeline, lý do, trường thông tin, mẫu trả lời... của ngành.
 */
export default function NewStore() {
  const { data: industries } = useLoad<Industry[]>('/auth/industries')
  const [industry, setIndustry] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [form] = Form.useForm()
  const { me } = useAuth()
  const create = async () => {
    const v = await form.validateFields()
    setBusy(true)
    const r = await call(api.post('/auth/signup', { name: v.name, ownerName: v.ownerName.trim(), phone: v.phone || null, industry: industry === 'other' ? 'retail' : industry, withSample: !!v.withSample }), 'Đã tạo cửa hàng')
    setBusy(false)
    // Vào cửa hàng mới, tải lại từ trang chủ để không còn dữ liệu của cửa hàng cũ
    if (r?.tenant?.id) { switchTenant(r.tenant.id); window.location.href = '/' }
  }
  const cards = [...(industries ?? []), { key: 'other', name: 'Ngành khác', description: 'Dùng cấu hình bán lẻ chung, chỉnh lại sau.', version: 0 }]
  return (
    <div style={{ maxWidth: 880 }}>
      <PageTitle title="Tạo cửa hàng mới" sub="Chọn ngành để cửa hàng có sẵn quy trình bán hàng, trường thông tin và mẫu trả lời phù hợp" />
      <div className="industry-cards" role="radiogroup" aria-label="Ngành" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(250px, 1fr))', gap: 12, marginBottom: 16 }}>
        {cards.map((c) => {
          const on = industry === c.key
          return (
            <Card key={c.key} size="small" hoverable role="radio" aria-checked={on} className={`industry-card-${c.key}`} onClick={() => setIndustry(c.key)}
              style={{ borderColor: on ? 'var(--p)' : undefined, boxShadow: on ? '0 0 0 1px var(--p)' : undefined }}>
              <div style={{ display: 'flex', gap: 10, alignItems: 'flex-start' }}>
                <span style={{ fontSize: 22, color: 'var(--p)' }}>{ICON[c.key] ?? <ShopOutlined />}</span>
                <div style={{ flex: 1 }}>
                  <b>{c.name}</b> {on && <CheckCircleFilled style={{ color: 'var(--p)' }} />}
                  <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 4 }}>{c.description}</div>
                </div>
              </div>
            </Card>
          )
        })}
      </div>
      <Alert type="info" showIcon style={{ marginBottom: 16 }} title="Ngành chọn rồi không đổi được. Mọi cấu hình của ngành chỉ là điểm khởi đầu, cửa hàng sửa thoải mái sau khi tạo." />
      <Card size="small">
        <Form form={form} layout="vertical" style={{ maxWidth: 480 }} initialValues={{ ownerName: me && !lacksName(me.full_name, me.email) ? me.full_name : '' }}>
          <Form.Item name="ownerName" label="Tên của bạn" extra="Hiện trên công việc, đơn hàng và tin nhắn của cửa hàng mới" rules={[{ required: true, min: 2, message: 'Nhập tên từ 2 ký tự' }]}><Input maxLength={120} /></Form.Item>
          <Form.Item name="name" label="Tên cửa hàng" rules={[{ required: true, min: 2, message: 'Nhập tên từ 2 ký tự' }]}><Input maxLength={80} /></Form.Item>
          <Form.Item name="phone" label="Số điện thoại"><Input maxLength={20} /></Form.Item>
          <Form.Item name="withSample" valuePropName="checked" initialValue={true}
            extra="Khách, đơn, hội thoại, lịch hẹn giả theo ngành để thử ngay. Xóa sạch bằng một nút khi bắt đầu dùng thật.">
            <Checkbox>Dùng thử với dữ liệu mẫu</Checkbox>
          </Form.Item>
          <Button type="primary" disabled={!industry} loading={busy} onClick={create}>Tạo cửa hàng</Button>
        </Form>
      </Card>
    </div>
  )
}
