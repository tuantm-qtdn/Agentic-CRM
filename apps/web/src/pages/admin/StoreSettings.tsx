import { useEffect } from 'react'
import { Button, Card, Checkbox, Descriptions, Form, Input, Popconfirm, Select, Space, Switch, TimePicker, Typography } from 'antd'
import dayjs from 'dayjs'
import { api, call } from '../../api'
import { useAuth } from '../../auth'
import { PageTitle } from '../../components/common'
import { d } from '../../format'
import { useLoad } from '../../useLoad'
import { SampleCard } from '../../sample'

const DAYS = [['mon', 'Thứ 2'], ['tue', 'Thứ 3'], ['wed', 'Thứ 4'], ['thu', 'Thứ 5'], ['fri', 'Thứ 6'], ['sat', 'Thứ 7'], ['sun', 'Chủ nhật']] as const
type Day = (typeof DAYS)[number][0]
const TIMEZONES = ['Asia/Ho_Chi_Minh', 'Asia/Bangkok', 'Asia/Singapore', 'Asia/Tokyo', 'Europe/London', 'America/New_York', 'UTC']
const PLAN_LABEL: Record<string, string> = { trial: 'Dùng thử', starter: 'Cơ bản', pro: 'Chuyên nghiệp', enterprise: 'Doanh nghiệp' }
const FMT = 'HH:mm'

type Settings = {
  id: string; slug: string; name: string; plan: string; status: string; industry: string; phone: string | null; address: string | null
  timezone: string; business_hours: Partial<Record<Day, [string, string]>>; trial_ends_at: string | null; created_at: string
  auto_merge_duplicates: boolean
}

export type IndustryInfo = {
  industry: string; name: string; description: string; version: number; appliedVersion: number | null; appliedAt: string | null; updateAvailable: boolean
  labels: Partial<Record<'products' | 'deals' | 'orders' | 'contacts' | 'leads', string>>; ui: { home: string }
}

/** Ngành chọn lúc đăng ký là cố định (Q3); chỉ áp bổ sung khi gói của chính ngành đó có phiên bản mới. */
function IndustryCard() {
  const { data, reload } = useLoad<IndustryInfo>('/settings/industry')
  if (!data) return null
  return (
    <Card size="small" title="Ngành" style={{ marginBottom: 16 }} className="industry-card">
      <Descriptions size="small" column={1} items={[
        { key: 'n', label: 'Ngành', children: <b className="industry-name">{data.name}</b> },
        { key: 'v', label: 'Gói cấu hình', children: `Phiên bản ${data.appliedVersion ?? '-'}${data.appliedAt ? `, áp ngày ${d(data.appliedAt)}` : ''}` },
      ]} />
      <Typography.Paragraph type="secondary" style={{ marginBottom: 8 }}>
        Ngành được chọn khi đăng ký và không đổi được. Pipeline, loại lý do, trường thông tin, mẫu trả lời... của gói chỉ là điểm khởi đầu, cửa hàng sửa thoải mái.
      </Typography.Paragraph>
      {data.updateAvailable && <Popconfirm title={`Áp bổ sung gói phiên bản ${data.version}?`} description="Chỉ thêm phần còn thiếu, không sửa hay xóa cấu hình đang có." okText="Áp bổ sung" cancelText="Hủy"
        onConfirm={async () => { if (await call(api.post('/settings/industry/upgrade'), 'Đã áp bổ sung gói ngành')) void reload() }}>
        <Button>Áp bổ sung phiên bản {data.version}</Button>
      </Popconfirm>}
    </Card>
  )
}

/** Thông tin cửa hàng (M1-09): tên, ngành, liên hệ, múi giờ, giờ làm việc dùng cho agent và SLA. */
export default function StoreSettings() {
  const { reload: reloadMe } = useAuth()
  const { data, loading, reload } = useLoad<Settings>('/settings/tenant')
  const [form] = Form.useForm()
  useEffect(() => {
    if (!data) return
    form.setFieldsValue({
      name: data.name, autoMergeDuplicates: data.auto_merge_duplicates, phone: data.phone ?? '', address: data.address ?? '', timezone: data.timezone,
      hours: Object.fromEntries(DAYS.map(([k]) => {
        const h = data.business_hours?.[k]
        return [k, { open: !!h, range: h ? [dayjs(h[0], FMT), dayjs(h[1], FMT)] : [dayjs('08:00', FMT), dayjs('17:30', FMT)] }]
      })),
    })
  }, [data])
  const save = async () => {
    const v = await form.validateFields()
    const businessHours = Object.fromEntries(DAYS.filter(([k]) => v.hours[k]?.open && v.hours[k]?.range)
      .map(([k]) => [k, [v.hours[k].range[0].format(FMT), v.hours[k].range[1].format(FMT)]]))
    const r = await call(api.put('/settings/tenant', {
      name: v.name, autoMergeDuplicates: !!v.autoMergeDuplicates, phone: v.phone || null, address: v.address || null, timezone: v.timezone, businessHours,
    }), 'Đã lưu thông tin cửa hàng')
    if (r) { void reload(); reloadMe() }
  }
  return (
    <>
      <PageTitle title="Thông tin cửa hàng" sub="Giờ làm việc dùng để agent trả lời ngoài giờ và tính hạn xử lý"
        extra={<Button type="primary" onClick={save} loading={loading}>Lưu</Button>} />
      {data && <Descriptions size="small" column={{ xs: 1, md: 3 }} style={{ marginBottom: 16 }} items={[
        { key: 'slug', label: 'Mã cửa hàng', children: data.slug },
        { key: 'plan', label: 'Gói', children: `${PLAN_LABEL[data.plan] ?? data.plan}${data.plan === 'trial' && data.trial_ends_at ? ` (đến ${d(data.trial_ends_at)})` : ''}` },
        { key: 'created', label: 'Ngày tạo', children: d(data.created_at) },
      ]} />}
      <Form form={form} layout="vertical" style={{ maxWidth: 760 }}>
        <Card size="small" title="Thông tin chung" style={{ marginBottom: 16 }}>
          <Form.Item name="name" label="Tên cửa hàng" rules={[{ required: true, min: 2, message: 'Nhập tên từ 2 ký tự' }]}><Input maxLength={80} /></Form.Item>
          <Space wrap size={16} style={{ display: 'flex' }}>
            <Form.Item name="phone" label="Số điện thoại" style={{ width: 200 }}><Input maxLength={20} /></Form.Item>
            <Form.Item name="timezone" label="Múi giờ" style={{ width: 240 }}><Select showSearch options={TIMEZONES.map((x) => ({ value: x, label: x }))} /></Form.Item>
          </Space>
          <Form.Item name="address" label="Địa chỉ"><Input.TextArea rows={2} maxLength={300} /></Form.Item>
        </Card>
        <IndustryCard />
        <SampleCard />
        <Card size="small" title="Hồ sơ khách" style={{ marginBottom: 16 }}>
          <Form.Item name="autoMergeDuplicates" valuePropName="checked" style={{ marginBottom: 4 }}
            extra="Bật: hồ sơ trùng số điện thoại hoặc email được gộp tự động khi quét lúc 2 giờ sáng (giữ hồ sơ tạo trước, hoàn tác được trong 7 ngày). Tắt: mọi cặp trùng chờ quản lý duyệt ở màn Gộp hồ sơ trùng.">
            <Switch checkedChildren="Tự gộp" unCheckedChildren="Chờ duyệt" />
          </Form.Item>
        </Card>
        <Card size="small" title="Giờ làm việc">
          {DAYS.map(([k, label]) => (
            <Space key={k} align="baseline" style={{ display: 'flex' }}>
              <Form.Item name={['hours', k, 'open']} valuePropName="checked" style={{ width: 120, marginBottom: 8 }}><Checkbox>{label}</Checkbox></Form.Item>
              <Form.Item noStyle shouldUpdate={(a, b) => a.hours?.[k]?.open !== b.hours?.[k]?.open}>
                {({ getFieldValue }) => getFieldValue(['hours', k, 'open'])
                  ? <Form.Item name={['hours', k, 'range']} style={{ marginBottom: 8 }} rules={[{ required: true, message: 'Chọn giờ' }]}>
                      <TimePicker.RangePicker format={FMT} minuteStep={15} allowClear={false} />
                    </Form.Item>
                  : <span style={{ color: 'var(--muted)' }}>Nghỉ</span>}
              </Form.Item>
            </Space>
          ))}
        </Card>
      </Form>
    </>
  )
}
