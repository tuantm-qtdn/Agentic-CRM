import { useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Alert, Button, Card, Col, Collapse, Form, Input, Modal, Row, Select, Space, Switch, Table, Tag, Typography } from 'antd'
import { API_URL, api, call, errorText } from '../api'
import { message } from '../feedback'
import { dt } from '../format'
import { useAuth } from '../auth'
import { PageTitle } from '../components/common'
import { BrandLabel, BrandLogo } from '../components/BrandLogo'
import { FormDrawer } from '../templates'
import { useLoad } from '../useLoad'
import type { WhatsAppConfig } from './WhatsAppSignup'
import ChannelAccounts, { DIRECT_ADAPTERS, OAUTH_ADAPTERS, oauthCallback } from './ChannelAccounts'

type Field = { key: string; label: string; secret?: boolean; required?: boolean; placeholder?: string; options?: { value: string; label: string }[] }
type Adapter = { kind: string; id: string; name: string; fields: Field[] }
type Cfg = { id: string; kind: string; adapter: string; enabled: boolean; settings: Record<string, unknown>; secret_ref: string | null; secret_hint: string | null }
type Status = { kind: string; adapter: string; status: string; label: string; webhooks24h: number; failed24h: number; lastCheck: { ok: boolean; detail: string; at: string } | null }
const STATUS_COLOR: Record<string, string> = { running: 'green', mock: 'default', recent_error: 'red', token_expiring: 'orange', off: 'default' }
const RESULT: Record<string, [string, string]> = { processed: ['Đã xử lý', 'green'], duplicate: ['Trùng', 'default'], bad_signature: ['Sai chữ ký', 'red'], error: ['Lỗi', 'red'] }

/** M12c: nhật ký webhook dùng chung (30 ngày, không lưu nội dung tin hay SĐT) */
function WebhookLogs() {
  const [f, setF] = useState<{ result?: string; kind?: string; page: number }>({ page: 1 })
  const { data, loading, reload } = useLoad<{ items: any[]; total: number }>('/integrations/webhook-logs', { ...f, pageSize: 20 })
  return (
    <Card size="small" title="Nhật ký webhook (30 ngày)" className="webhook-logs" extra={<Space>
      <Select allowClear size="small" placeholder="Kết quả" style={{ width: 140 }} value={f.result} options={Object.entries(RESULT).map(([value, [label]]) => ({ value, label }))} onChange={(result) => setF({ ...f, result, page: 1 })} />
      <Select allowClear size="small" placeholder="Loại" style={{ width: 140 }} value={f.kind} options={Object.entries(KIND).map(([value, label]) => ({ value, label }))} onChange={(kind) => setF({ ...f, kind, page: 1 })} />
      <Button size="small" onClick={() => void reload()}>Làm mới</Button>
    </Space>}>
      <Table size="small" rowKey="id" loading={loading} dataSource={data?.items ?? []} pagination={{ current: f.page, pageSize: 20, total: data?.total ?? 0, onChange: (page) => setF({ ...f, page }) }}
        locale={{ emptyText: 'Chưa có webhook nào trong 30 ngày qua' }}
        columns={[
          { key: 'at', title: 'Thời điểm', dataIndex: 'received_at', width: 150, render: (v) => dt(v) },
          { key: 'kind', title: 'Kênh', dataIndex: 'adapter', render: (v, r: any) => <><BrandLogo id={v} fallback={r.kind} style={{ marginInlineEnd: 6 }} />{KIND[r.kind] ?? r.kind} · <Typography.Text type="secondary">{v}</Typography.Text></> },
          { key: 'event', title: 'Sự kiện', dataIndex: 'event', width: 110 },
          { key: 'result', title: 'Kết quả', dataIndex: 'result', width: 110, render: (v) => <Tag color={RESULT[v]?.[1]}>{RESULT[v]?.[0] ?? v}</Tag> },
          { key: 'detail', title: 'Chi tiết', render: (_, r: any) => r.error ?? <Typography.Text type="secondary">{r.ref}</Typography.Text> },
        ]} />
    </Card>
  )
}

const KIND: Record<string, string> = { messaging: 'Nhắn tin (Zalo, Messenger)', invoice: 'Hoá đơn điện tử', commerce: 'Sàn TMĐT', voice: 'Tổng đài', sms: 'SMS Brandname', email: 'Email marketing', payment: 'Thanh toán' }

/**
 * Integration Hub: tổng đài, SMS, email, Zalo/Messenger, thanh toán. Adapter có ô cấu hình thì chủ cửa hàng tự nhập;
 * secret (Client ID, Secret Token...) được mã hóa trên máy chủ, chỉ hiện 4 ký tự cuối, không bao giờ trả lại trình duyệt.
 */
export default function Integrations() {
  const { me } = useAuth()
  const [params] = useSearchParams()
  const adapters = useLoad<Adapter[]>('/integrations/adapters')
  const configs = useLoad<{ secretStorage: boolean; zaloPlatformReady: boolean; metaPlatformReady: boolean; whatsappSignup: WhatsAppConfig | null; items: Cfg[] }>('/integrations')
  const [ask, setAsk] = useState<Adapter>()
  const [edit, setEdit] = useState<Adapter>()
  const [secretRef, setSecretRef] = useState('')
  const statuses = useLoad<Status[]>('/integrations/status')
  const [checking, setChecking] = useState<string>()
  const [connectingMarket, setConnectingMarket] = useState<string>()
  const connectMarket = async (adapter: 'shopee' | 'tiktok-shop') => {
    setConnectingMarket(adapter)
    try {
      const { data } = await api.get<{ url: string }>(`/marketplaces/connect/${adapter}`)
      window.location.assign(data.url)
    } catch (e) {
      message.error(errorText(e))
    } finally {
      setConnectingMarket(undefined)
    }
  }
  const cfg = (a: Adapter) => configs.data?.items.find((c) => c.kind === a.kind && c.adapter === a.id)
  const stOf = (a: Adapter) => statuses.data?.find((x) => x.kind === a.kind && x.adapter === a.id)
  const check = async (a: Adapter) => {
    setChecking(a.id)
    try {
      const r = (await api.post('/integrations/check', { kind: a.kind, adapter: a.id })).data as { ok: boolean | null; detail: string }
      if (r.ok) message.success(r.detail); else if (r.ok === null) message.info(r.detail); else message.error(`Kiểm tra ${a.name}: ${r.detail}`)
      void statuses.reload()
    } catch (e) { message.error(errorText(e)) } finally { setChecking(undefined) }
  }
  const save = (a: Adapter, enabled: boolean, extra: Record<string, unknown> = {}) =>
    call(api.put('/integrations', { kind: a.kind, adapter: a.id, enabled, settings: cfg(a)?.settings ?? {}, ...extra }), enabled ? 'Đã bật' : 'Đã tắt').then(configs.reload)
  const toggle = (a: Adapter, enabled: boolean) => {
    if (!enabled || a.id.startsWith('mock')) return void save(a, enabled)
    if (a.fields.length) return setEdit(a)
    setSecretRef(cfg(a)?.secret_ref ?? ''); setAsk(a)
  }
  const kinds = [...new Set(adapters.data?.map((a) => a.kind))]
  const metaFields: Record<string, string> = { facebook: 'Page: messages, message_reads', instagram: 'Instagram: messages, messaging_seen', whatsapp: 'WhatsApp Business Account: messages' }
  const webhook = (a: Adapter) => `${API_URL}/webhooks/${a.kind}/${metaFields[a.id] ? 'meta' : a.id}/${me?.tenantId ?? '{tenantId}'}`
  const c = edit && cfg(edit)
  return (
    <>
      <PageTitle title="Tích hợp" sub="Kết nối tài khoản của cửa hàng để sử dụng các kênh và dịch vụ trong CRM." />
      <div style={{ marginBottom: 16 }}>
        <ChannelAccounts platformReady={!!configs.data?.zaloPlatformReady} metaReady={!!configs.data?.metaPlatformReady} whatsappSignup={configs.data?.whatsappSignup ?? null} ready={Object.fromEntries([...Object.keys(OAUTH_ADAPTERS), ...Object.keys(DIRECT_ADAPTERS)].map((id) => [id, !!configs.data?.items.find((x) => x.adapter === id && x.enabled)]))} />
      </div>
      <Card size="small" title="Sàn thương mại điện tử" style={{ marginBottom: 16 }}>
        <Space wrap>
          <Button icon={<BrandLogo id="shopee" size={16} />} loading={connectingMarket === 'shopee'} disabled={connectingMarket === 'tiktok-shop'}
            onClick={() => void connectMarket('shopee')}>Kết nối Shopee</Button>
          <Button icon={<BrandLogo id="tiktok" size={16} />} loading={connectingMarket === 'tiktok-shop'} disabled={connectingMarket === 'shopee'}
            onClick={() => void connectMarket('tiktok-shop')}>Kết nối TikTok Shop</Button>
        </Space>
      </Card>
      <Collapse defaultActiveKey={params.get('view') === 'advanced' ? ['advanced'] : []} items={[{ key: 'advanced', label: 'Cài đặt nâng cao và nhật ký webhook', children: <>
      {configs.data && !configs.data.secretStorage && <Alert type="warning" showIcon style={{ marginBottom: 16 }}
        title="Máy chủ chưa bật lưu khóa cho các tích hợp dùng ứng dụng riêng." />}
      <Row gutter={[16, 16]}>
        {kinds.map((k) => (
          <Col key={k} xs={24} xl={12}>
            <Card size="small" title={<BrandLabel id={k}>{KIND[k] ?? k}</BrandLabel>}>
              <Table size="small" rowKey="id" pagination={false} showHeader={false} dataSource={adapters.data?.filter((a) => a.kind === k)} className={`integrations-${k}`}
                columns={[
                  { dataIndex: 'name', render: (v, a) => <><BrandLabel id={a.id} fallback={a.kind} size={18} gap={8}>{a.id === 'zalo-oa' ? 'Zalo OA (App riêng)' : v}</BrandLabel> {stOf(a) && stOf(a)!.status !== 'off' && <Tag color={STATUS_COLOR[stOf(a)!.status]} className="conn-status">{stOf(a)!.label}</Tag>}
                    {cfg(a)?.secret_hint && <div style={{ fontSize: 12, color: 'var(--muted)' }}>Đã lưu {cfg(a)!.secret_hint}</div>}
                    {stOf(a)?.lastCheck && <div style={{ fontSize: 12, color: stOf(a)!.lastCheck!.ok ? 'var(--muted)' : '#cf1322' }}>Kiểm tra {dt(stOf(a)!.lastCheck!.at)}: {stOf(a)!.lastCheck!.detail}</div>}</> },
                  { dataIndex: 'id', width: 90, render: (v) => <Typography.Text type="secondary" style={{ fontSize: 12 }}>{v}</Typography.Text> },
                  { width: 270, align: 'right', render: (_, a) => <Space>
                    {(cfg(a)?.enabled || a.id.startsWith('mock')) && <Button size="small" loading={checking === a.id} onClick={() => check(a)} className="conn-check">Kiểm tra</Button>}
                    {a.fields.length > 0 && <Button size="small" onClick={() => setEdit(a)}>Cấu hình</Button>}
                    <Switch checked={!!cfg(a)?.enabled} checkedChildren="Bật" unCheckedChildren="Tắt" onChange={(v) => toggle(a, v)} aria-label={`Bật ${a.name}`} />
                  </Space> },
                ]} />
            </Card>
          </Col>
        ))}
        <Col span={24}>
          <Card size="small" title="Webhook nhận sự kiện">
            <Typography.Text code copyable>{`POST ${API_URL}/webhooks/{kind}/{adapter}/${me?.tenantId ?? '{tenantId}'}`}</Typography.Text>
            <Typography.Paragraph type="secondary" style={{ marginTop: 8, marginBottom: 0 }}>Ví dụ tổng đài báo cuộc gọi nhỡ, cổng thanh toán báo tiền về, Zalo OA đẩy tin nhắn.</Typography.Paragraph>
          </Card>
        </Col>
        <Col span={24}><WebhookLogs /></Col>
      </Row>
      </> }]} />

      <FormDrawer title={edit ? <BrandLabel id={edit.id} fallback={edit.kind} size={18} gap={8}>Cấu hình {edit.name}</BrandLabel> : ''} open={!!edit} onClose={() => setEdit(undefined)} width={560} okText="Lưu và bật"
        initialValues={edit ? Object.fromEntries(edit.fields.filter((f) => !f.secret).map((f) => [f.key, c?.settings?.[f.key] ?? f.options?.[0]?.value])) : {}}
        onSubmit={async (v: any) => {
          const settings = Object.fromEntries(edit!.fields.filter((f) => !f.secret).map((f) => [f.key, v[f.key] ?? '']))
          const secrets = Object.fromEntries(edit!.fields.filter((f) => f.secret && v[f.key]).map((f) => [f.key, v[f.key]]))
          await api.put('/integrations', { kind: edit!.kind, adapter: edit!.id, enabled: true, settings, ...(Object.keys(secrets).length ? { secrets } : {}) })
          void configs.reload()
        }}>
        {edit && <>
          {edit.fields.map((f) => f.secret
            ? <Form.Item key={f.key} name={f.key} label={f.label} rules={[{ required: f.required && !c?.secret_hint?.includes(`${f.key}:`), message: `Nhập ${f.label}` }]}
                extra={c?.secret_hint?.includes(`${f.key}:`) ? 'Đã lưu; bỏ trống để giữ nguyên' : 'Mã hóa trước khi lưu, không hiển thị lại'}>
                <Input.Password autoComplete="new-password" maxLength={4000} />
              </Form.Item>
            : <Form.Item key={f.key} name={f.key} label={f.label} rules={[{ required: f.required, message: `Nhập ${f.label}` }]}>
                {f.options ? <Select options={f.options} /> : <Input placeholder={f.placeholder} maxLength={200} />}
              </Form.Item>)}
          <Typography.Paragraph type="secondary">Địa chỉ webhook khai báo ở {edit.name}:</Typography.Paragraph>
          <Typography.Text code copyable className="webhook-url">{webhook(edit)}</Typography.Text>
          {metaFields[edit.id] && <Typography.Paragraph type="secondary" style={{ marginTop: 8 }}>
            Lưu cấu hình trong CRM trước. Trong Meta App Dashboard, dùng URL trên và cùng Webhook Verify Token, sau đó đăng ký {metaFields[edit.id]}.
            {edit.id === 'instagram' && ' Dùng tài khoản Instagram chuyên nghiệp đã liên kết với Trang Facebook.'}
          </Typography.Paragraph>}
          {OAUTH_ADAPTERS[edit.id] && <>
            <Typography.Paragraph type="secondary" style={{ marginTop: 12 }}>Địa chỉ callback (Redirect URI) khai báo trong ứng dụng {edit.name}:</Typography.Paragraph>
            <Typography.Text code copyable className="oauth-callback">{oauthCallback(edit.id)}</Typography.Text>
            <Typography.Paragraph type="secondary" style={{ marginTop: 8 }}>Lưu xong, bấm "Kết nối {OAUTH_ADAPTERS[edit.id]}" ở mục Kênh chat để đăng nhập và cấp quyền.</Typography.Paragraph>
          </>}
          {DIRECT_ADAPTERS[edit.id] && <Typography.Paragraph type="secondary" style={{ marginTop: 8 }} className="direct-connect-hint">
            {edit.id === 'telegram'
              ? 'Lưu xong, bấm "Kết nối Telegram" ở mục Kênh chat: CRM kiểm tra mã bot và tự đăng ký webhook.'
              : 'Sau khi cấu hình trên Meta, bấm "Kết nối WhatsApp" ở mục Kênh chat để CRM kiểm tra số và đăng ký WABA.'}
          </Typography.Paragraph>}
        </>}
      </FormDrawer>

      <Modal title={`Bật ${ask?.name ?? ''}`} open={!!ask} okText="Bật" cancelText="Hủy" onCancel={() => setAsk(undefined)}
        onOk={() => { if (ask) void save(ask, true, { secretRef: secretRef || undefined }); setAsk(undefined) }}>
        <Typography.Paragraph>Nhập <b>tên</b> biến môi trường hoặc đường dẫn Vault chứa secret (không nhập secret ở đây).</Typography.Paragraph>
        <Input value={secretRef} onChange={(e) => setSecretRef(e.target.value)} placeholder="vd ZALO_OA_SHOP1" />
        <Tag style={{ marginTop: 8 }}>{ask?.kind}</Tag>
      </Modal>
    </>
  )
}
