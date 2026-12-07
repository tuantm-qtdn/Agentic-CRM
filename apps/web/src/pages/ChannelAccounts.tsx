import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Alert, Button, Card, Form, Input, InputNumber, Modal, Popconfirm, Select, Space, Switch, Table, Tag, Tooltip, Typography } from 'antd'
import { PlusOutlined, LinkOutlined } from '@ant-design/icons'
import { api, API_URL, call, errorText } from '../api'
import { can, useAuth } from '../auth'
import { message } from '../feedback'
import { FormDrawer } from '../templates'
import { useLoad } from '../useLoad'
import { BrandLogo } from '../components/BrandLogo'
import WhatsAppSignup, { type WhatsAppConfig } from './WhatsAppSignup'

type Settings = { sendWindowHours?: number | null; humanWindowHours?: number | null; greeting?: string; aiEnabled?: boolean; widgetTitle?: string; widgetColor?: string; askPhone?: boolean }
type Account = {
  id: string; channel: string; adapter: string; external_id: string; name: string; branch_id: string | null; branch_name: string | null
  status: 'connected' | 'error' | 'disconnected'; settings: Settings; last_error: string | null; embed?: string
}
const CHANNEL: Record<string, [string, string]> = {
  zalo: ['Zalo OA', 'blue'], messenger: ['Messenger', 'geekblue'], webchat: ['Webchat', 'cyan'], instagram: ['Instagram', 'magenta'], whatsapp: ['WhatsApp', 'green'], telegram: ['Telegram', 'purple'],
}
const STATUS: Record<string, [string, string]> = { connected: ['Đang kết nối', 'green'], error: ['Lỗi, cần kết nối lại', 'red'], disconnected: ['Đã ngắt', 'default'] }
/** Adapter kết nối bằng ủy quyền: địa chỉ callback khai báo trong ứng dụng Zalo/Facebook. */
export const OAUTH_ADAPTERS: Record<string, string> = { 'zalo-oa': 'Zalo OA', facebook: 'Fanpage Facebook', instagram: 'Instagram' }
/** Adapter kết nối bằng thông tin đã nhập ở Tích hợp (token, mã bot): CRM kiểm tra và tự đăng ký webhook nếu được. */
export const DIRECT_ADAPTERS: Record<string, string> = { whatsapp: 'WhatsApp', telegram: 'Telegram' }
const WINDOW_HINT: Record<string, string> = {
  zalo: 'Zalo OA: tin tư vấn trong 7 ngày (168 giờ).', messenger: 'Messenger: 24 giờ.', instagram: 'Instagram: 24 giờ.',
  whatsapp: 'WhatsApp: 24 giờ; ngoài 24 giờ phải dùng mẫu tin đã duyệt.',
}
export const oauthCallback = (adapter: string) => `${API_URL}/api/v1/channels/oauth/${adapter}/callback`

/** M4: kênh chat của cửa hàng. Kết nối OA/Fanpage bằng nút ủy quyền (không dán token), gán chi nhánh, chỉnh cửa sổ gửi và webchat. */
export default function ChannelAccounts({ ready, platformReady, metaReady, whatsappSignup }: { ready: Record<string, boolean>; platformReady: boolean; metaReady: boolean; whatsappSignup: WhatsAppConfig | null }) {
  const { me } = useAuth()
  const list = useLoad<Account[]>('/channels')
  const branches = useLoad<{ id: string; name: string }[]>(can(me, 'user:manage') ? '/admin/branches' : null)
  const [params, setParams] = useSearchParams()
  const [edit, setEdit] = useState<Account>()
  const [addWeb, setAddWeb] = useState(false)
  const [embed, setEmbed] = useState<string>()
  const [webName, setWebName] = useState('Chat trên web')
  const [connecting, setConnecting] = useState<string>()

  // Quay về từ trang ủy quyền của Zalo/Facebook
  useEffect(() => {
    const st = params.get('channel')
    if (!st) return
    if (st === 'connected') message.success(`Đã kết nối ${params.get('names') ?? 'kênh'}`)
    else message.error(`Kết nối kênh không thành công: ${params.get('message') ?? ''}`)
    setParams({}, { replace: true })
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const connect = async (adapter: string) => {
    setConnecting(adapter)
    try {
      if (DIRECT_ADAPTERS[adapter]) {
        await api.post(`/channels/connect/${adapter}/direct`)
        message.success(`Đã kết nối ${DIRECT_ADAPTERS[adapter]}`)
        void list.reload()
        return
      }
      const meta = adapter === 'facebook' || adapter === 'instagram'
      const { data } = await api.get<{ url: string }>(`/channels/connect/${adapter}`, {
        params: meta ? { app: metaReady ? 'platform' : 'private' } : undefined,
      })
      window.location.assign(data.url)
    } catch (e) {
      message.error(errorText(e))
    } finally {
      setConnecting(undefined)
    }
  }
  const branchOpts = branches.data?.map((b) => ({ value: b.id, label: b.name })) ?? []
  const save = (a: Account, body: Record<string, unknown>, ok = 'Đã lưu') => call(api.patch(`/channels/${a.id}`, body), ok).then(list.reload)

  return (
    <Card size="small" title="Kênh chat của hộp thư" className="channel-accounts"
      extra={<Space wrap>
        <Tooltip title={platformReady ? '' : 'Kết nối Zalo OA đang chờ kích hoạt trên CRM'}>
          <Button size="small" type="primary" icon={<LinkOutlined />} disabled={!platformReady || (!!connecting && connecting !== 'zalo-oa-shared')}
            loading={connecting === 'zalo-oa-shared'} onClick={() => connect('zalo-oa-shared')}>Kết nối Zalo OA</Button>
        </Tooltip>
        {Object.entries({ facebook: 'Messenger', instagram: 'Instagram' }).map(([id, name]) => (
          <Tooltip key={id} title={metaReady || ready[id] ? '' : `Kết nối ${name} đang chờ kích hoạt trên CRM`}>
            <Button size="small" icon={<BrandLogo id={id} size={14} />} disabled={!(metaReady || ready[id]) || (!!connecting && connecting !== id)}
              loading={connecting === id} onClick={() => connect(id)}>Kết nối {name}</Button>
          </Tooltip>
        ))}
        {whatsappSignup && <WhatsAppSignup config={whatsappSignup} disabled={!!connecting} onConnected={() => void list.reload()} />}
        {!whatsappSignup && !ready.whatsapp && <Tooltip title="Kết nối WhatsApp đang chờ kích hoạt trên CRM">
          <Button size="small" icon={<BrandLogo id="whatsapp" size={14} />} disabled>Kết nối WhatsApp</Button>
        </Tooltip>}
        {Object.entries({ 'zalo-oa': 'Zalo bằng App riêng', ...DIRECT_ADAPTERS }).filter(([id]) => ready[id] && !(id === 'whatsapp' && whatsappSignup)).map(([id, name]) => (
          <Button key={id} size="small" icon={<BrandLogo id={id} size={14} />} disabled={!!connecting && connecting !== id}
            loading={connecting === id} onClick={() => connect(id)}>Kết nối {name}</Button>
        ))}
        {!ready.telegram && <Tooltip title="Telegram cần kết nối bot qua cài đặt nâng cao">
          <Button size="small" icon={<BrandLogo id="telegram" size={14} />} disabled>Kết nối Telegram</Button>
        </Tooltip>}
        <Button size="small" icon={<PlusOutlined />} onClick={() => setAddWeb(true)}>Thêm webchat</Button>
      </Space>}>
      <Table size="small" rowKey="id" pagination={false} loading={list.loading && !list.data} dataSource={list.data}
        locale={{ emptyText: 'Chưa có kênh. Kết nối Zalo OA, Fanpage, Instagram, WhatsApp, Telegram hoặc thêm webchat để khách nhắn vào hộp thư.' }}
        columns={[
          { title: 'Kênh', dataIndex: 'name', render: (v, a) => <Space orientation="vertical" size={0}>
            <Space size={6}><Tag icon={<BrandLogo id={a.channel} size={14} />} className="channel-tag">{CHANNEL[a.channel]?.[0] ?? a.channel}</Tag><b>{v}</b>{a.channel === 'zalo' && <Tag>{a.adapter === 'zalo-oa-shared' ? 'App VNPT' : 'App riêng'}</Tag>}</Space>
            {a.status === 'error' && a.last_error && <Typography.Text type="danger" style={{ fontSize: 12 }}>{a.last_error}</Typography.Text>}
          </Space> },
          { title: 'Chi nhánh', dataIndex: 'branch_id', width: 200, render: (v, a) => branchOpts.length
            ? <Select size="small" style={{ width: 180 }} allowClear placeholder="Toàn cửa hàng" value={v ?? undefined} options={branchOpts}
                onChange={(b) => save(a, { branchId: b ?? null }, 'Đã gán chi nhánh')} aria-label={`Chi nhánh của ${a.name}`} />
            : a.branch_name ?? 'Toàn cửa hàng' },
          { title: 'Trạng thái', dataIndex: 'status', width: 170, render: (v) => <Tag color={STATUS[v]?.[1]}>{STATUS[v]?.[0] ?? v}</Tag> },
          { width: 260, align: 'right', render: (_, a) => <Space>
            {a.channel === 'webchat' && a.embed && <Button size="small" onClick={() => setEmbed(a.embed)}>Mã nhúng</Button>}
            {a.status !== 'connected' && !(a.adapter === 'whatsapp' && whatsappSignup) && (a.adapter === 'zalo-oa-shared' || OAUTH_ADAPTERS[a.adapter] || DIRECT_ADAPTERS[a.adapter]) && <Button size="small" type="primary" loading={connecting === a.adapter} disabled={!!connecting && connecting !== a.adapter} onClick={() => connect(a.adapter)}>Kết nối lại</Button>}
            <Button size="small" onClick={() => setEdit(a)}>Tùy chỉnh kênh</Button>
            {a.status !== 'disconnected' && <Popconfirm title={`Ngắt kết nối ${a.name}?`} description="Khách nhắn vào kênh này sẽ không về hộp thư nữa. Lịch sử vẫn giữ." okText="Ngắt"
              onConfirm={() => call(api.post(`/channels/${a.id}/disconnect`), 'Đã ngắt kết nối').then(list.reload)}>
              <Button size="small" danger>Ngắt</Button>
            </Popconfirm>}
          </Space> },
        ]} />

      <Modal title="Thêm webchat" open={addWeb} okText="Tạo" cancelText="Hủy" onCancel={() => setAddWeb(false)}
        onOk={async () => {
          const r = await call(api.post('/channels/webchat', { name: webName }), 'Đã tạo webchat')
          if (r) { setAddWeb(false); setEmbed(r.embed); void list.reload() }
        }}>
        <Typography.Paragraph>Tên để phân biệt khi cửa hàng có nhiều web (vd web chính, trang khuyến mãi).</Typography.Paragraph>
        <Input value={webName} onChange={(e) => setWebName(e.target.value)} maxLength={120} aria-label="Tên webchat" />
      </Modal>

      <Modal title="Mã nhúng webchat" open={!!embed} footer={null} onCancel={() => setEmbed(undefined)} width={640}>
        <Typography.Paragraph>Dán đoạn mã này vào web của cửa hàng, ngay trước thẻ <code>&lt;/body&gt;</code>. Khách nhắn sẽ về hộp thư.</Typography.Paragraph>
        <Typography.Paragraph code copyable className="webchat-embed" style={{ wordBreak: 'break-all' }}>{embed}</Typography.Paragraph>
      </Modal>

      <FormDrawer title={edit ? `Cấu hình ${edit.name}` : ''} open={!!edit} onClose={() => setEdit(undefined)} width={520}
        initialValues={edit ? { name: edit.name, ...edit.settings } : {}}
        onSubmit={async (v: any) => {
          const { name, ...settings } = v
          await api.patch(`/channels/${edit!.id}`, { name, settings })
          message.success('Đã lưu cấu hình kênh')
          void list.reload()
        }}>
        <Form.Item name="name" label="Tên hiển thị" rules={[{ required: true, message: 'Nhập tên' }]}><Input maxLength={120} /></Form.Item>
        {edit && WINDOW_HINT[edit.channel] && <>
          <Form.Item name="sendWindowHours" label="Còn nhắn được cho khách trong (giờ, kể từ tin cuối của khách)"
            extra={`${WINDOW_HINT[edit.channel]} Bỏ trống = theo chính sách kênh.`}>
            <InputNumber min={1} max={8760} style={{ width: 160 }} />
          </Form.Item>
          {(edit.channel === 'messenger' || edit.channel === 'instagram') && <Form.Item name="humanWindowHours" label="Nhân viên còn trả lời được tới (giờ, thẻ HUMAN_AGENT)" extra="Facebook cho phép tối đa 7 ngày (168 giờ).">
            <InputNumber min={1} max={168} style={{ width: 160 }} />
          </Form.Item>}
        </>}
        <Form.Item name="greeting" label="Lời chào khi khách nhắn lần đầu"><Input.TextArea rows={2} maxLength={500} /></Form.Item>
        <Form.Item name="aiEnabled" label="AI trả lời trên kênh này" valuePropName="checked"><Switch /></Form.Item>
        {edit?.channel === 'webchat' && <>
          <Form.Item name="widgetTitle" label="Tiêu đề khung chat"><Input maxLength={60} /></Form.Item>
          <Form.Item name="widgetColor" label="Màu (#RRGGBB)" rules={[{ pattern: /^#[0-9a-fA-F]{6}$/, message: 'Màu dạng #RRGGBB' }]}><Input maxLength={7} style={{ width: 140 }} /></Form.Item>
          <Form.Item name="askPhone" label="Hỏi tên và số điện thoại" valuePropName="checked"><Switch /></Form.Item>
        </>}
        {edit && WINDOW_HINT[edit.channel] && <Alert type="info" showIcon title="Hết thời hạn nhắn thì ô trả lời bị khóa; chờ khách nhắn lại hoặc liên hệ qua SMS, ZNS." />}
      </FormDrawer>
    </Card>
  )
}
