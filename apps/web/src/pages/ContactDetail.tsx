import { useEffect, useState } from 'react'
import { Alert, Button, Card, Col, Descriptions, Dropdown, Empty, Popconfirm, Row, Space, Statistic, Table, Tag, Timeline, Tooltip } from 'antd'
import { ApartmentOutlined, EditOutlined, SafetyOutlined } from '@ant-design/icons'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { CONSENT_CHANNEL, ContactExtraFields, extraToApi, extraToForm, GENDER_LABEL, PURPOSE_LABEL, SOURCE_LABEL } from '../data/contacts'
import { api, call } from '../api'
import { can, useAuth } from '../auth'
import { DetailPage, FormDrawer } from '../templates'
import { ContactFields } from './Contacts'
import { Attachments } from '../data/Attachments'
import { ACTION_LABEL, actorLabel, AuditDrawer, changeSummary } from '../data/audit'
import { customFromForm, customToForm, customValue, useCustomFields } from '../data/customFields'
import { useCrumbTail } from '../crumb'
import { BrandLogo } from '../components/BrandLogo'
import { CHANNEL_LABEL, d, dt, ORDER_STATUS, StatusTag, vnd } from '../format'
import { useLoad } from '../useLoad'
import { message } from '../feedback'
import { ConsentPanel, DsrCreateDrawer } from '../data/privacy'
import { ContactAppointments, ContactTasks } from './tasks/ContactTasks'
import { CallButton, ContactCalls } from './calls/shared'
import { ContactSms, SmsButton } from './sms/shared'
import { ContactEmails, EmailButton } from './email/shared'

const ACTOR: Record<string, string> = { agent: 'AI', user: 'Nhân viên', contact: 'Khách', system: 'Hệ thống', workflow: 'Workflow' }

/** Nút "Chạy workflow": các workflow chạy tay mà vai trò của mình được bấm (WF-04). */
function RunWorkflowButton({ contactId, onDone }: { contactId: string; onDone: () => void }) {
  const { data } = useLoad<{ id: string; name: string }[]>('/workflows/manual')
  if (!data?.length) return null
  const run = (wid: string) => call(api.post(`/workflows/${wid}/run`, { contactId })).then((r: any) => {
    if (!r) return
    if (r.status === 'started') { message.success('Đã chạy workflow'); onDone() } else message.warning(r.reason)
  })
  return (
    <Dropdown trigger={['click']} menu={{ items: data.map((w) => ({ key: w.id, label: w.name, onClick: () => run(w.id) })) }}>
      <Button icon={<ApartmentOutlined />} data-testid="run-workflow">Chạy workflow</Button>
    </Dropdown>
  )
}

/** Hồ sơ 360°: định danh đa kênh, đồng ý nhận tin, dòng thời gian (tin nhắn, đơn, cuộc gọi, thanh toán...). */
export default function ContactDetail() {
  const { id } = useParams<'id'>()
  return id ? <ContactProfile key={id} id={id} /> : <Alert type="error" showIcon title="Thiếu mã khách hàng" />
}

function ContactProfile({ id }: { id: string }) {
  const { me } = useAuth()
  const { data, error, loading, reload } = useLoad<any>(`/contacts/${id}`, undefined, 15_000)
  const [edit, setEdit] = useState(false)
  const defs = useCustomFields('contact')
  const nav = useNavigate()
  // Hồ sơ đã gộp: chuyển sang hồ sơ giữ lại (link cũ vẫn dùng được)
  useEffect(() => { if (data?.mergedInto) nav(`/contacts/${data.mergedInto}`, { replace: true }) }, [data?.mergedInto]) // eslint-disable-line react-hooks/exhaustive-deps
  useCrumbTail(data?.full_name ?? 'Chi tiết khách hàng')
  const [dsr, setDsr] = useState(false)
  const anonymized = !!data?.anonymized_at
  const overview = data && !data.mergedInto && (
      <Row gutter={[16, 16]}>
        {anonymized && <Col span={24}><Alert type="warning" showIcon title={`Hồ sơ đã ẩn danh ngày ${d(data.anonymized_at)} theo yêu cầu xóa dữ liệu của khách. Chỉ còn số liệu đơn hàng.`} /></Col>}
        <Col span={24}><ContactHeader data={data} /></Col>
        <Col xs={24} lg={9}>
          <Card size="small" title="Thông tin">
            <Descriptions column={1} size="small" items={[
              { label: 'Số điện thoại', children: data.phone ?? '—' },
              { label: 'Email', children: data.email ?? '—' },
              { label: 'Nhãn', children: data.tags?.length ? data.tags.map((t: string) => <Tag key={t}>{t}</Tag>) : '—' },
              { label: 'Công ty', children: data.company ? <Link to={`/companies/${data.company.id}`}>{data.company.name}</Link> : '—' },
              { label: 'Ngày sinh', children: data.birthday ? d(data.birthday) : '—' },
              { label: 'Giới tính', children: GENDER_LABEL[data.gender] ?? '—' },
              { label: 'Địa chỉ', children: data.address ?? '—' },
              { label: 'Nguồn', children: SOURCE_LABEL[data.source] ?? data.source ?? '—' },
              { label: 'Phụ trách', children: data.owner?.full_name ?? '—' },
              { label: 'Ngày tạo', children: dt(data.created_at) },
              ...defs.map((d) => ({ label: d.label, children: customValue(d, data.custom?.[d.key]) })),
            ]} />
          </Card>
          <Card size="small" title="Định danh kênh" style={{ marginTop: 16 }}>
            {data.identities.length ? data.identities.map((i: any) => <div key={i.kind + i.value} style={{ marginBottom: 4 }}><Tag icon={<BrandLogo id={i.kind} size={13} />}>{CHANNEL_LABEL[i.kind] ?? i.kind}</Tag>{i.value}</div>) : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} />}
          </Card>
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
      <DetailPage title={data?.full_name} sub={data?.summary} loading={loading || !!data?.mergedInto}
        error={error ?? (!loading && !data?.full_name && !data?.mergedInto ? 'Không tải được hồ sơ khách hàng.' : undefined)}
        onRetry={() => { void reload() }}
        actions={data && !anonymized && <Space>
          {data.phone && <CallButton contactId={id} />}
          {data.phone && <SmsButton contactId={id} onSent={reload} />}
          {data.email && <EmailButton contactId={id} onSent={reload} />}
          {can(me, 'workflow:run') && <RunWorkflowButton contactId={id} onDone={reload} />}
          {can(me, 'privacy:handle') && <Button icon={<SafetyOutlined />} onClick={() => setDsr(true)}>Yêu cầu của khách</Button>}
          {can(me, 'contact:write') && <Button icon={<EditOutlined />} onClick={() => setEdit(true)}>Sửa</Button>}
        </Space>}
        tabs={[
          { key: 'overview', label: 'Tổng quan', children: overview },
          { key: 'consents', label: 'Đồng ý nhận tin', children: <ConsentPanel contactId={id} canWrite={can(me, 'contact:write') && !anonymized} onChanged={reload} /> },
          { key: 'orders', label: 'Đơn hàng', children: <ContactOrders contactId={id} /> },
          ...(can(me, 'conversation:read') ? [{ key: 'calls', label: 'Cuộc gọi', children: <ContactCalls contactId={id} /> }, { key: 'sms', label: 'SMS', children: <ContactSms contactId={id} /> }, { key: 'emails', label: 'Email', children: <ContactEmails contactId={id} /> }] : []),
          ...(can(me, 'task:read') ? [{ key: 'tasks', label: 'Việc', children: <ContactTasks contactId={id} /> }, { key: 'appointments', label: 'Lịch hẹn', children: <ContactAppointments contactId={id} /> }] : []),
          { key: 'files', label: 'Tệp đính kèm', children: <Attachments entity="contact" entityId={id} canWrite={can(me, 'contact:write')} /> },
          { key: 'history', label: 'Lịch sử thay đổi', children: <ContactHistory contactId={id} /> },
          { key: 'merges', label: 'Gộp hồ sơ', children: <ContactMerges contactId={id} onUndone={reload} /> },
        ]} />
      {can(me, 'privacy:handle') && <DsrCreateDrawer open={dsr} contactId={id} onClose={() => setDsr(false)} onDone={() => void reload()} />}
      {data && (
        <FormDrawer title="Sửa khách hàng" open={edit} onClose={() => setEdit(false)}
          initialValues={{ fullName: data.full_name, phone: data.phone, email: data.email, tags: data.tags, ...extraToForm(data), custom: customToForm(defs, data.custom) }}
          onSubmit={async (v: any) => { await api.patch(`/contacts/${id}`, { fullName: v.fullName, phone: v.phone || null, email: v.email || null, tags: v.tags ?? [], ...extraToApi(v, true), custom: customFromForm(defs, v.custom) }); void reload() }}>
          <ContactFields defs={defs} />
        </FormDrawer>
      )}
    </>
  )
}

/** Đầu trang hồ sơ (M2-01): số đơn, tổng chi tiêu, đơn gần nhất (tính từ bảng đơn) và trạng thái đồng ý từng kênh. */
function ContactHeader({ data }: { data: any }) {
  const marketing = (data.consents ?? []).filter((c: any) => c.purpose !== 'transactional')
  return (
    <Card size="small">
      <Row gutter={[24, 12]} align="middle">
        <Col><Statistic title="Số đơn" value={data.stats?.orderCount ?? 0} /></Col>
        <Col><Statistic title="Tổng chi tiêu" value={vnd(data.stats?.totalSpentVnd ?? 0)} /></Col>
        <Col><Statistic title="Đơn gần nhất" value={data.stats?.lastOrderAt ? d(data.stats.lastOrderAt) : '—'} /></Col>
        <Col flex="auto">
          <div style={{ color: 'var(--muted)', fontSize: 13, marginBottom: 6 }}>Đồng ý nhận tin</div>
          {marketing.length ? <Space wrap size={4}>{marketing.map((c: any) => (
            <Tooltip key={c.channel + c.purpose} title={`${c.granted ? 'Đồng ý' : 'Từ chối'} · ${dt(c.recorded_at)} · nguồn ${c.source}`}>
              <Tag color={c.granted ? 'success' : 'error'}>{CONSENT_CHANNEL[c.channel] ?? c.channel} · {PURPOSE_LABEL[c.purpose] ?? c.purpose}</Tag>
            </Tooltip>))}</Space>
            : <span style={{ color: 'var(--subtle)' }}>Chưa có. Chỉ gửi được tin giao dịch (xác nhận đơn, OTP).</span>}
        </Col>
      </Row>
    </Card>
  )
}

/** Các lần gộp hồ sơ khác vào hồ sơ này; hoàn tác được trong 7 ngày. */
function ContactMerges({ contactId, onUndone }: { contactId: string; onUndone: () => void }) {
  const { me } = useAuth()
  const { data, loading, reload } = useLoad<any[]>(`/contacts/${contactId}/merges`)
  const undo = async (m: any) => {
    const r = await call(api.post(`/merges/${m.id}/undo`), `Đã tách lại hồ sơ ${m.merged_name}`)
    if (r) { void reload(); onUndone() }
  }
  return (
    <Table size="small" rowKey="id" loading={loading} dataSource={data} pagination={false}
      locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="Chưa gộp hồ sơ nào vào đây" /> }}
      columns={[
        { title: 'Hồ sơ đã gộp', dataIndex: 'merged_name', render: (v, m: any) => <Link to={`/contacts/${m.merged_id}`}>{v}</Link> },
        { title: 'Người gộp', dataIndex: 'merged_by_name', width: 180, render: (v) => v ?? 'Hệ thống tự gộp' },
        { title: 'Thời điểm', dataIndex: 'merged_at', width: 160, render: dt },
        { title: '', width: 200, render: (_: unknown, m: any) => m.undone_at ? <Tag>Đã hoàn tác {dt(m.undone_at)}</Tag>
          : new Date(m.undo_until) < new Date() ? <span style={{ color: 'var(--subtle)' }}>Hết hạn hoàn tác</span>
          : can(me, 'contact:merge') && <Popconfirm title={`Tách lại hồ sơ ${m.merged_name}?`} description="Hai hồ sơ trở về như trước khi gộp. Sửa đổi trên hồ sơ này sau khi gộp sẽ mất."
              okText="Hoàn tác" cancelText="Hủy" onConfirm={() => undo(m)}><Button size="small">Hoàn tác (đến {d(m.undo_until)})</Button></Popconfirm> },
      ]} />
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
