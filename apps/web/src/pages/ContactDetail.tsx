import { Button, Card, Col, Descriptions, Empty, Row, Space, Tag, Timeline } from 'antd'
import { useParams } from 'react-router-dom'
import { api, call } from '../api'
import { can, useAuth } from '../auth'
import { PageTitle } from '../components/common'
import { useCrumbTail } from '../crumb'
import { CHANNEL_LABEL, dt } from '../format'
import { useLoad } from '../useLoad'

const ACTOR: Record<string, string> = { agent: 'AI', user: 'Nhân viên', contact: 'Khách', system: 'Hệ thống' }

/** Hồ sơ 360°: định danh đa kênh, đồng ý nhận tin, dòng thời gian (tin nhắn, đơn, cuộc gọi, thanh toán...). */
export default function ContactDetail() {
  const { id } = useParams()
  const { me } = useAuth()
  const { data, reload } = useLoad<any>(`/contacts/${id}`)
  useCrumbTail(data?.full_name)
  const consent = (granted: boolean) => call(api.post(`/contacts/${id}/consents`, { channel: 'sms', purpose: 'marketing', granted }), granted ? 'Đã ghi nhận đồng ý' : 'Đã ghi nhận rút đồng ý').then(reload)
  if (!data) return null
  return (
    <>
      <PageTitle title={data.full_name} sub={data.summary} />
      <Row gutter={[16, 16]}>
        <Col xs={24} lg={9}>
          <Card size="small" title="Thông tin">
            <Descriptions column={1} size="small" items={[
              { label: 'Số điện thoại', children: data.phone ?? '—' },
              { label: 'Email', children: data.email ?? '—' },
              { label: 'Nhãn', children: data.tags?.length ? data.tags.map((t: string) => <Tag key={t}>{t}</Tag>) : '—' },
              { label: 'Ngày tạo', children: dt(data.created_at) },
            ]} />
          </Card>
          <Card size="small" title="Định danh kênh" style={{ marginTop: 16 }}>
            {data.identities.length ? data.identities.map((i: any) => <div key={i.kind + i.value} style={{ marginBottom: 4 }}><Tag color="blue">{CHANNEL_LABEL[i.kind] ?? i.kind}</Tag>{i.value}</div>) : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} />}
          </Card>
          {can(me, 'contact:write') && (
            <Card size="small" title="Đồng ý nhận tin marketing SMS (Luật BVDLCN)" style={{ marginTop: 16 }}>
              <Space wrap><Button onClick={() => consent(true)}>Ghi nhận đồng ý</Button><Button danger onClick={() => consent(false)}>Rút đồng ý</Button></Space>
            </Card>
          )}
        </Col>
        <Col xs={24} lg={15}>
          <Card size="small" title="Dòng thời gian">
            {data.timeline.length ? (
              <Timeline items={data.timeline.map((t: any) => ({
                key: t.id, color: t.actor_type === 'agent' ? 'purple' : 'blue',
                content: <><div>{t.summary}</div><small style={{ color: 'var(--muted)' }}>{dt(t.occurred_at)} · {ACTOR[t.actor_type] ?? t.actor_type}</small></>,
              }))} />
            ) : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="Chưa có hoạt động" />}
          </Card>
        </Col>
      </Row>
    </>
  )
}
