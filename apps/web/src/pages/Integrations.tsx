import { useState } from 'react'
import { Card, Col, Input, Modal, Row, Switch, Table, Tag, Typography } from 'antd'
import { API_URL, api, call } from '../api'
import { PageTitle } from '../components/common'
import { useLoad } from '../useLoad'

type Adapter = { kind: string; id: string; name: string }
type Cfg = { id: string; kind: string; adapter: string; enabled: boolean; secret_ref: string | null }
const KIND: Record<string, string> = { messaging: 'Nhắn tin (Zalo, Messenger)', voice: 'Tổng đài', sms: 'SMS Brandname', email: 'Email marketing', payment: 'Thanh toán' }

/** Integration Hub: tổng đài, SMS, email, Zalo/Messenger, thanh toán. Secret nằm ở Vault/biến môi trường, không lưu trong CRM. */
export default function Integrations() {
  const adapters = useLoad<Adapter[]>('/integrations/adapters')
  const configs = useLoad<Cfg[]>('/integrations')
  const [ask, setAsk] = useState<Adapter>()
  const [secretRef, setSecretRef] = useState('')
  const on = (a: Adapter) => configs.data?.find((c) => c.kind === a.kind && c.adapter === a.id && c.enabled)
  const save = (a: Adapter, enabled: boolean, ref?: string) => call(api.put('/integrations', { kind: a.kind, adapter: a.id, enabled, secretRef: ref }), enabled ? 'Đã bật' : 'Đã tắt').then(configs.reload)
  const toggle = (a: Adapter, enabled: boolean) => {
    if (enabled && !a.id.startsWith('mock')) { setSecretRef(''); setAsk(a) } else void save(a, enabled)
  }
  const kinds = [...new Set(adapters.data?.map((a) => a.kind))]
  return (
    <>
      <PageTitle title="Tích hợp" sub="Mỗi loại có adapter giả lập để chạy demo. Bật adapter thật và khai báo nơi chứa secret khi có hợp đồng với nhà cung cấp." />
      <Row gutter={[16, 16]}>
        {kinds.map((k) => (
          <Col key={k} xs={24} xl={12}>
            <Card size="small" title={KIND[k] ?? k}>
              <Table size="small" rowKey="id" pagination={false} showHeader={false} dataSource={adapters.data?.filter((a) => a.kind === k)}
                columns={[
                  { dataIndex: 'name' },
                  { dataIndex: 'id', render: (v) => <Typography.Text type="secondary" style={{ fontSize: 12 }}>{v}</Typography.Text> },
                  { width: 120, align: 'right', render: (_, a) => <Switch checked={!!on(a)} checkedChildren="Bật" unCheckedChildren="Tắt" onChange={(v) => toggle(a, v)} /> },
                ]} />
            </Card>
          </Col>
        ))}
        <Col span={24}>
          <Card size="small" title="Webhook nhận sự kiện">
            <Typography.Text code copyable>{`POST ${API_URL}/webhooks/{kind}/{adapter}/{tenantId}`}</Typography.Text>
            <Typography.Paragraph type="secondary" style={{ marginTop: 8, marginBottom: 0 }}>Ví dụ tổng đài báo cuộc gọi nhỡ, cổng thanh toán báo đã trả tiền, Zalo OA đẩy tin nhắn.</Typography.Paragraph>
          </Card>
        </Col>
      </Row>
      <Modal title={`Bật ${ask?.name ?? ''}`} open={!!ask} okText="Bật" cancelText="Hủy" onCancel={() => setAsk(undefined)}
        onOk={() => { if (ask) void save(ask, true, secretRef || undefined); setAsk(undefined) }}>
        <Typography.Paragraph>Nhập <b>tên</b> biến môi trường hoặc đường dẫn Vault chứa secret (không nhập secret ở đây).</Typography.Paragraph>
        <Input value={secretRef} onChange={(e) => setSecretRef(e.target.value)} placeholder="vd ZALO_OA_SHOP1" />
        <Tag style={{ marginTop: 8 }}>{ask?.kind}</Tag>
      </Modal>
    </>
  )
}
