import { useState } from 'react'
import { Button, Card, Col, Descriptions, Empty, Row, Space, Table, Tag, Timeline } from 'antd'
import { EditOutlined } from '@ant-design/icons'
import { useParams } from 'react-router-dom'
import { api, call } from '../api'
import { can, useAuth } from '../auth'
import { DetailPage, FormDrawer } from '../templates'
import { ContactFields } from './Contacts'
import { Attachments } from '../data/Attachments'
import { ACTION_LABEL, actorLabel, AuditDrawer, changeSummary } from '../data/audit'
import { customFromForm, customToForm, customValue, useCustomFields } from '../data/customFields'
import { useCrumbTail } from '../crumb'
import { CHANNEL_LABEL, dt, ORDER_STATUS, StatusTag, vnd } from '../format'
import { useLoad } from '../useLoad'

const ACTOR: Record<string, string> = { agent: 'AI', user: 'Nhân viên', contact: 'Khách', system: 'Hệ thống' }

/** Hồ sơ 360°: định danh đa kênh, đồng ý nhận tin, dòng thời gian (tin nhắn, đơn, cuộc gọi, thanh toán...). */
export default function ContactDetail() {
  const { id } = useParams()
  const { me } = useAuth()
  const { data, error, loading, reload } = useLoad<any>(`/contacts/${id}`)
  const [edit, setEdit] = useState(false)
  const defs = useCustomFields('contact')
  useCrumbTail(data?.full_name)
  const consent = (granted: boolean) => call(api.post(`/contacts/${id}/consents`, { channel: 'sms', purpose: 'marketing', granted }), granted ? 'Đã ghi nhận đồng ý' : 'Đã ghi nhận rút đồng ý').then(reload)
  const overview = data && (
      <Row gutter={[16, 16]}>
        <Col xs={24} lg={9}>
          <Card size="small" title="Thông tin">
            <Descriptions column={1} size="small" items={[
              { label: 'Số điện thoại', children: data.phone ?? '—' },
              { label: 'Email', children: data.email ?? '—' },
              { label: 'Nhãn', children: data.tags?.length ? data.tags.map((t: string) => <Tag key={t}>{t}</Tag>) : '—' },
              { label: 'Ngày tạo', children: dt(data.created_at) },
              ...defs.map((d) => ({ label: d.label, children: customValue(d, data.custom?.[d.key]) })),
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
  )
  return (
    <>
      <DetailPage title={data?.full_name} sub={data?.summary} loading={loading} error={error}
        actions={data && can(me, 'contact:write') && <Button icon={<EditOutlined />} onClick={() => setEdit(true)}>Sửa</Button>}
        tabs={[
          { key: 'overview', label: 'Tổng quan', children: overview },
          { key: 'orders', label: 'Đơn hàng', children: <ContactOrders contactId={id!} /> },
          { key: 'files', label: 'Tệp đính kèm', children: <Attachments entity="contact" entityId={id!} canWrite={can(me, 'contact:write')} /> },
          { key: 'history', label: 'Lịch sử thay đổi', children: <ContactHistory contactId={id!} /> },
        ]} />
      {data && (
        <FormDrawer title="Sửa khách hàng" open={edit} onClose={() => setEdit(false)}
          initialValues={{ fullName: data.full_name, phone: data.phone, email: data.email, tags: data.tags, custom: customToForm(defs, data.custom) }}
          onSubmit={async (v: any) => { await api.patch(`/contacts/${id}`, { fullName: v.fullName, phone: v.phone || null, email: v.email || null, tags: v.tags ?? [], custom: customFromForm(defs, v.custom) }); void reload() }}>
          <ContactFields defs={defs} />
        </FormDrawer>
      )}
    </>
  )
}

function ContactOrders({ contactId }: { contactId: string }) {
  const { data, loading } = useLoad<any>('/orders', { contactId, pageSize: 50 })
  return (
    <Table size="small" rowKey="id" loading={loading} dataSource={data?.items} pagination={false}
      locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="Chưa có đơn" /> }}
      columns={[
        { title: 'Mã đơn', dataIndex: 'code', width: 150 },
        { title: 'Tổng tiền', dataIndex: 'total_vnd', align: 'right', width: 150, render: vnd },
        { title: 'Trạng thái', dataIndex: 'status', width: 140, render: (v) => <StatusTag map={ORDER_STATUS} value={v} /> },
        { title: 'Thời gian', dataIndex: 'created_at', width: 150, render: dt },
      ]} />
  )
}

function ContactHistory({ contactId }: { contactId: string }) {
  const { data, loading } = useLoad<any>(`/contacts/${contactId}/history`, { pageSize: 100 })
  const [row, setRow] = useState<any>(null)
  return (
    <>
      <Table size="small" rowKey="id" loading={loading} dataSource={data?.items} pagination={false}
        onRow={(r) => ({ style: { cursor: 'pointer' }, onClick: () => setRow(r) })}
        locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="Chưa có thay đổi" /> }}
        columns={[
          { title: 'Thời điểm', dataIndex: 'at', width: 160, render: dt },
          { title: 'Người làm', width: 180, render: (_: unknown, r: any) => actorLabel(r) },
          { title: 'Hành động', dataIndex: 'action', width: 160, render: (a) => ACTION_LABEL[a] ?? a },
          { title: 'Trường thay đổi', render: (_: unknown, r: any) => changeSummary(r) },
        ]} />
      <AuditDrawer row={row} onClose={() => setRow(null)} />
    </>
  )
}
