import { useEffect, useState } from 'react'
import { Alert, Button, Card, DatePicker, Descriptions, Drawer, Form, Input, Modal, Popconfirm, Progress, Radio, Segmented, Select, Slider, Space, Statistic, Table, Tag, Typography } from 'antd'
import { PlusOutlined, SendOutlined, StopOutlined } from '@ant-design/icons'
import { Link } from 'react-router-dom'
import dayjs, { type Dayjs } from 'dayjs'
import { api, call } from '../api'
import { PageTitle } from '../components/common'
import { GridTable } from '../components/GridTable'
import { dt, num, StatusTag } from '../format'
import { useLoad } from '../useLoad'

type Stats = { recipients: number; pending: number; queued: number; skipped: number; failed: number; sent: number; delivered: number; opened: number; clicked: number }
type Campaign = {
  id: string; name: string; channel: 'sms' | 'email'; status: string; segment_id: string | null; filter: Record<string, unknown>; template_id: string; template_b_id: string | null
  split_b: number; params: Record<string, string>; send_at: string | null; total: number; excluded: { noAddress?: number; noConsent?: number; rehearsal?: boolean }; created_at: string; finished_at: string | null
  stats: Stats; template_name?: string; template_b_name?: string | null; segment_name?: string | null; variants?: (Stats & { variant: string })[]
  winner?: { variant: 'A' | 'B' | null; note: string } | null
}
type Tpl = { id: string; name: string; purpose: string; params: string[] }

export const CAMPAIGN_STATUS: Record<string, [string, string]> = {
  draft: ['Nháp', 'default'], scheduled: ['Đã lên lịch', 'processing'], sending: ['Đang gửi', 'blue'], done: ['Đã gửi xong', 'success'], cancelled: ['Đã hủy', 'error'],
}
const CHANNEL: Record<string, string> = { sms: 'SMS', email: 'Email' }
const AUTO = new Set(['shop', 'name'])
const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 1000) / 10}%` : '—')

/** M10: chiến dịch SMS/email theo phân khúc, chia A/B, lên lịch gửi. */
export default function Campaigns() {
  const [status, setStatus] = useState<string>()
  const { data, loading, reload } = useLoad<Campaign[]>('/campaigns', { status })
  const [edit, setEdit] = useState<Campaign | 'new' | null>(null)
  const [open, setOpen] = useState<string>()
  return (
    <>
      <PageTitle title="Chiến dịch" sub="Gửi SMS, email chăm sóc hoặc quảng cáo cho một phân khúc khách. Chỉ khách đang đồng ý nhận tin mới được gửi, trong khung 8h–21h."
        extra={<Button type="primary" icon={<PlusOutlined />} onClick={() => setEdit('new')}>Tạo chiến dịch</Button>} />
      <Space style={{ marginBottom: 12 }}>
        <Select aria-label="Lọc trạng thái" allowClear placeholder="Trạng thái" style={{ width: 160 }} value={status} onChange={setStatus}
          options={Object.entries(CAMPAIGN_STATUS).map(([value, [label]]) => ({ value, label }))} />
      </Space>
      <GridTable gridKey="campaigns" rowKey="id" size="small" loading={loading} dataSource={data} pagination={{ pageSize: 50, showSizeChanger: false }}
        locale={{ emptyText: 'Chưa có chiến dịch' }}
        onRow={(c: Campaign) => ({ onClick: () => (c.status === 'draft' ? setEdit(c) : setOpen(c.id)), style: { cursor: 'pointer' } })}
        columns={[
          { key: 'name', title: 'Chiến dịch', dataIndex: 'name', render: (v, c: Campaign) => <><b>{v}</b>{c.template_b_id && <Tag color="purple" style={{ marginLeft: 6 }}>A/B</Tag>}</> },
          { key: 'channel', title: 'Kênh', dataIndex: 'channel', width: 80, render: (v) => CHANNEL[v] },
          { key: 'status', title: 'Trạng thái', dataIndex: 'status', width: 130, render: (v) => <StatusTag map={CAMPAIGN_STATUS} value={v} /> },
          { key: 'send_at', title: 'Gửi lúc', dataIndex: 'send_at', width: 150, render: dt },
          { key: 'total', title: 'Người nhận', dataIndex: 'total', width: 110, align: 'right', render: (v) => num(v) },
          { key: 'sent', title: 'Đã gửi', width: 160, render: (_, c: Campaign) => c.total ? <Progress size="small" percent={Math.round(((c.total - c.stats.pending) / c.total) * 100)} format={() => num(c.stats.sent + c.stats.queued)} /> : '—' },
          { key: 'rate', title: 'Hiệu quả', width: 170, render: (_, c: Campaign) => c.channel === 'email'
            ? <span>Mở {pct(c.stats.opened, c.stats.sent)} · Bấm {pct(c.stats.clicked, c.stats.sent)}</span>
            : <span>Đến máy {pct(c.stats.delivered, c.stats.sent)}</span> },
        ]} />
      <EditDrawer value={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); void reload() }} />
      <DetailDrawer id={open} onClose={() => setOpen(undefined)} onChanged={() => void reload()} />
    </>
  )
}

function EditDrawer({ value, onClose, onSaved }: { value: Campaign | 'new' | null; onClose: () => void; onSaved: () => void }) {
  const [form] = Form.useForm()
  const isNew = value === 'new'
  const channel: 'sms' | 'email' = Form.useWatch('channel', form) ?? 'sms'
  const templateId = Form.useWatch('templateId', form)
  const templateBId = Form.useWatch('templateBId', form)
  const segmentId = Form.useWatch('segmentId', form)
  const tpls = useLoad<Tpl[]>(value ? `/${channel}/templates` : null)
  const segments = useLoad<{ id: string; name: string }[]>(value ? '/segments' : null)
  const [aud, setAud] = useState<{ segment: number; reachable: number; eligible: number; sampleEligible?: number; purpose: string }>()
  const [launching, setLaunching] = useState<string>()
  const usable = (tpls.data ?? []).filter((t) => t.purpose !== 'transactional')
  const need = [...new Set([templateId, templateBId].flatMap((id) => usable.find((t) => t.id === id)?.params ?? []))].filter((k) => !AUTO.has(k))

  useEffect(() => {
    if (!value) return
    if (value === 'new') form.setFieldsValue({ channel: 'sms', name: '', segmentId: undefined, templateId: undefined, templateBId: undefined, splitB: 50, params: {} })
    else form.setFieldsValue({ channel: value.channel, name: value.name, segmentId: value.segment_id ?? undefined, templateId: value.template_id, templateBId: value.template_b_id ?? undefined, splitB: value.split_b || 50, params: value.params })
  }, [value, form])
  useEffect(() => {
    if (!value) return
    let live = true
    api.post('/campaigns/audience', { channel, segmentId: segmentId ?? null, templateId }).then((r) => live && setAud(r.data)).catch(() => live && setAud(undefined))
    return () => { live = false }
  }, [value, channel, segmentId, templateId])

  const save = async () => {
    const v = await form.validateFields()
    const body = { name: v.name, channel: v.channel, segmentId: v.segmentId ?? null, templateId: v.templateId, templateBId: v.templateBId ?? null, splitB: v.templateBId ? v.splitB : 0, params: v.params ?? {} }
    return call<Campaign>(isNew ? api.post('/campaigns', body) : api.put(`/campaigns/${(value as Campaign).id}`, body), 'Đã lưu nháp')
  }
  const remove = () => call(api.delete(`/campaigns/${(value as Campaign).id}`), 'Đã xóa').then(onSaved)
  return (
    <Drawer open={!!value} onClose={onClose} size="large" destroyOnHidden title={isNew ? 'Tạo chiến dịch' : 'Chiến dịch nháp'}
      extra={<Space>
        {!isNew && <Popconfirm title="Xóa chiến dịch nháp này?" okText="Xóa" okButtonProps={{ danger: true }} cancelText="Thôi" onConfirm={remove}><Button danger>Xóa</Button></Popconfirm>}
        <Button onClick={async () => { if (await save()) onSaved() }}>Lưu nháp</Button>
        <Button type="primary" icon={<SendOutlined />} disabled={!aud?.eligible && !aud?.sampleEligible} onClick={async () => { const c = await save(); if (c) setLaunching(c.id) }}>Gửi…</Button>
      </Space>}>
      <Form form={form} layout="vertical">
        <Form.Item name="name" label="Tên chiến dịch" rules={[{ required: true, message: 'Nhập tên chiến dịch' }]}><Input maxLength={200} placeholder="Ví dụ: Khuyến mãi cuối tuần tháng 12" /></Form.Item>
        <Form.Item name="channel" label="Kênh">
          <Radio.Group disabled={!isNew} onChange={() => form.setFieldsValue({ templateId: undefined, templateBId: undefined })} options={[{ value: 'sms', label: 'SMS' }, { value: 'email', label: 'Email' }]} optionType="button" />
        </Form.Item>
        <Form.Item name="segmentId" label="Gửi cho" extra="Tạo phân khúc ở trang Khách hàng (lọc rồi bấm Lưu phân khúc). Bỏ trống = mọi khách đang đồng ý nhận tin.">
          <Select aria-label="Phân khúc" allowClear placeholder="Mọi khách đang đồng ý nhận tin" showSearch optionFilterProp="label"
            options={(segments.data ?? []).map((s) => ({ value: s.id, label: s.name }))} />
        </Form.Item>
        {aud && !aud.eligible && !!aud.sampleEligible && <Alert className="campaign-rehearsal" type="info" showIcon style={{ marginBottom: 8 }}
          title={`Chạy thử với ${num(aud.sampleEligible)} khách mẫu`}
          description="Chưa có khách thật nào nhận được nên chiến dịch sẽ chạy thử với khách mẫu: đi đủ các bước, ghi nhận người nhận, nhưng không gửi tin thật." />}
        {aud && <Alert className="campaign-audience" type={aud.eligible ? 'info' : 'warning'} showIcon style={{ marginBottom: 16 }}
          title={`${num(aud.eligible)} khách sẽ nhận tin`}
          description={`Phân khúc có ${num(aud.segment)} khách; ${num(aud.reachable)} có ${channel === 'sms' ? 'SĐT' : 'email'}; ${num(aud.eligible)} đang đồng ý nhận tin ${aud.purpose === 'care' ? 'chăm sóc' : 'quảng cáo'} qua ${CHANNEL[channel]}.`} />}
        <Form.Item name="templateId" label="Mẫu A" rules={[{ required: true, message: 'Chọn mẫu tin' }]} extra="Chỉ dùng mẫu chăm sóc hoặc quảng cáo. Thêm mẫu ở trang SMS hoặc Email.">
          <Select aria-label="Mẫu A" showSearch optionFilterProp="label" placeholder="Chọn mẫu" options={usable.map((t) => ({ value: t.id, label: t.name }))} />
        </Form.Item>
        <Form.Item name="templateBId" label="Mẫu B (thử A/B, không bắt buộc)">
          <Select aria-label="Mẫu B" allowClear showSearch optionFilterProp="label" placeholder="Không thử A/B" options={usable.filter((t) => t.id !== templateId).map((t) => ({ value: t.id, label: t.name }))} />
        </Form.Item>
        {templateBId && <Form.Item name="splitB" label="Tỷ lệ khách nhận mẫu B (%)"><Slider min={10} max={90} step={5} marks={{ 10: '10%', 50: '50%', 90: '90%' }} /></Form.Item>}
        {need.map((k) => (
          <Form.Item key={k} name={['params', k]} label={`Giá trị cho {${k}}`} rules={[{ required: true, message: `Nhập ${k}` }]}><Input aria-label={k} maxLength={500} /></Form.Item>
        ))}
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>{'{shop}'} và {'{name}'} tự điền theo tên cửa hàng và tên từng khách.</Typography.Text>
      </Form>
      <LaunchModal id={launching} eligible={aud?.eligible || aud?.sampleEligible || 0} onClose={() => setLaunching(undefined)} onDone={() => { setLaunching(undefined); onSaved() }} />
    </Drawer>
  )
}

function LaunchModal({ id, eligible, onClose, onDone }: { id?: string; eligible: number; onClose: () => void; onDone: () => void }) {
  const [mode, setMode] = useState<'now' | 'later'>('now')
  const [at, setAt] = useState<Dayjs | null>(null)
  const [busy, setBusy] = useState(false)
  const go = async () => {
    setBusy(true)
    const r = await call(api.post(`/campaigns/${id}/launch`, { sendAt: mode === 'later' && at ? at.toISOString() : null }), mode === 'now' ? 'Đã bắt đầu gửi' : 'Đã lên lịch')
    setBusy(false)
    if (r) onDone()
  }
  return (
    <Modal open={!!id} onCancel={onClose} title="Gửi chiến dịch" okText={mode === 'now' ? `Gửi cho ${num(eligible)} khách` : 'Lên lịch'} cancelText="Thôi"
      okButtonProps={{ loading: busy, disabled: mode === 'later' && !at }} onOk={() => void go()} destroyOnHidden>
      <Space orientation="vertical" style={{ width: '100%' }}>
        <Segmented value={mode} onChange={(v) => setMode(v as 'now' | 'later')} options={[{ value: 'now', label: 'Gửi ngay' }, { value: 'later', label: 'Hẹn giờ' }]} />
        {mode === 'later' && <DatePicker aria-label="Thời điểm gửi" showTime format="DD/MM/YYYY HH:mm" value={at} onChange={setAt} disabledDate={(d) => d.isBefore(dayjs().startOf('day'))} />}
        <Typography.Paragraph type="secondary" style={{ marginBottom: 0 }}>
          Danh sách người nhận được chốt ngay khi bấm. Tin gửi dần theo lô, chỉ từ 8h đến 21h; ngoài giờ sẽ chờ tới sáng. Khách từ chối nhận tin trước lúc gửi sẽ được bỏ qua.
        </Typography.Paragraph>
      </Space>
    </Modal>
  )
}

function DetailDrawer({ id, onClose, onChanged }: { id?: string; onClose: () => void; onChanged: () => void }) {
  const { data: c, reload } = useLoad<Campaign>(id ? `/campaigns/${id}` : null)
  const [rs, setRs] = useState<string>()
  const recips = useLoad<any[]>(id ? `/campaigns/${id}/recipients` : null, { status: rs })
  const cancel = () => call(api.post(`/campaigns/${id}/cancel`), 'Đã hủy chiến dịch').then(() => { void reload(); onChanged() })
  return (
    <Drawer open={!!id} onClose={onClose} size="large" title={c?.name ?? 'Chiến dịch'}
      extra={c && ['scheduled', 'sending'].includes(c.status) && <Popconfirm title="Hủy chiến dịch?" description="Tin đã gửi không thu hồi được; người nhận chưa gửi sẽ được bỏ qua." okText="Hủy chiến dịch" okButtonProps={{ danger: true }} cancelText="Thôi" onConfirm={cancel}>
        <Button danger icon={<StopOutlined />}>Hủy</Button></Popconfirm>}>
      {c && <>
        <Descriptions size="small" column={2} style={{ marginBottom: 12 }} items={[
          { label: 'Trạng thái', children: <StatusTag map={CAMPAIGN_STATUS} value={c.status} /> },
          { label: 'Kênh', children: CHANNEL[c.channel] },
          { label: 'Gửi cho', children: c.segment_name ?? 'Mọi khách đang đồng ý nhận tin' },
          { label: 'Gửi lúc', children: dt(c.send_at) },
          { label: 'Mẫu A', children: c.template_name },
          ...(c.template_b_id ? [{ label: 'Mẫu B', children: `${c.template_b_name} (${c.split_b}% khách)` }] : []),
          ...(c.excluded?.rehearsal ? [{ label: 'Chạy thử', children: 'Gửi cho khách mẫu, không gửi tin thật' }] : []),
          { label: 'Không gửi', children: `${num(c.excluded?.noAddress ?? 0)} thiếu ${c.channel === 'sms' ? 'SĐT' : 'email'}, ${num(c.excluded?.noConsent ?? 0)} chưa đồng ý` },
        ]} />
        <Card size="small" className="campaign-stats" style={{ marginBottom: 12 }}><Space size={28} wrap>
          <Statistic title="Người nhận" value={c.stats.recipients} />
          <Statistic title="Chờ gửi" value={c.stats.pending} />
          <Statistic title="Đã gửi" value={c.stats.sent + c.stats.queued} />
          {c.channel === 'email' ? <>
            <Statistic title="Mở" value={pct(c.stats.opened, c.stats.sent)} />
            <Statistic title="Bấm link" value={pct(c.stats.clicked, c.stats.sent)} />
          </> : <Statistic title="Đến máy" value={pct(c.stats.delivered, c.stats.sent)} />}
          <Statistic title="Bỏ qua / lỗi" value={c.stats.skipped + c.stats.failed} />
        </Space></Card>
        {c.variants && c.variants.length > 1 && <Card size="small" title="So sánh A/B" style={{ marginBottom: 12 }}>
          <Table size="small" rowKey="variant" pagination={false} dataSource={c.variants} columns={[
            { title: 'Mẫu', dataIndex: 'variant', render: (v) => <Tag color={c.winner?.variant === v ? 'green' : undefined}>Mẫu {v}{c.winner?.variant === v ? ' (thắng)' : ''}</Tag> },
            { title: 'Đã gửi', dataIndex: 'sent', align: 'right', render: (v: number) => num(v) },
            ...(c.channel === 'email'
              ? [{ title: 'Mở', align: 'right' as const, render: (_: unknown, r: Stats) => pct(r.opened, r.sent) }, { title: 'Bấm link', align: 'right' as const, render: (_: unknown, r: Stats) => pct(r.clicked, r.sent) }]
              : [{ title: 'Đến máy', align: 'right' as const, render: (_: unknown, r: Stats) => pct(r.delivered, r.sent) }]),
          ]} />
          {c.winner && <Typography.Paragraph style={{ marginTop: 8, marginBottom: 0 }}>{c.winner.note}</Typography.Paragraph>}
        </Card>}
        <Space style={{ marginBottom: 8 }}>
          <Typography.Text strong>Người nhận</Typography.Text>
          <Select size="small" aria-label="Lọc người nhận" allowClear placeholder="Tất cả" style={{ width: 140 }} value={rs} onChange={setRs}
            options={[{ value: 'pending', label: 'Chờ gửi' }, { value: 'queued', label: 'Đã xếp gửi' }, { value: 'skipped', label: 'Bỏ qua' }, { value: 'failed', label: 'Lỗi' }]} />
        </Space>
        <Table size="small" rowKey="id" dataSource={recips.data} loading={recips.loading} pagination={{ pageSize: 20, showSizeChanger: false }} columns={[
          { title: 'Khách', render: (_, r: any) => <Link to={`/contacts/${r.contact_id}`}>{r.full_name}</Link> },
          { title: 'Mẫu', dataIndex: 'variant', width: 60 },
          { title: 'Trạng thái', render: (_, r: any) => <>{r.message_status ?? r.status}{r.error && <div><small style={{ color: 'var(--muted)' }}>{r.error}</small></div>}</> },
          ...(c.channel === 'email' ? [{ title: 'Mở / bấm', width: 90, render: (_: unknown, r: any) => `${r.open_count ?? 0} / ${r.click_count ?? 0}` }] : []),
        ]} />
      </>}
    </Drawer>
  )
}
