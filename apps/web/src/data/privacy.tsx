import { useState } from 'react'
import { Alert, Button, Card, Empty, Form, Input, Modal, Popconfirm, Select, Space, Table, Tag, Tooltip, Typography } from 'antd'
import { CopyOutlined, LinkOutlined } from '@ant-design/icons'
import { api, call } from '../api'
import { message } from '../feedback'
import { dt } from '../format'
import { useLoad } from '../useLoad'
import { CONSENT_CHANNEL, PURPOSE_LABEL } from './contacts'
import { ContactSelect as ContactPicker, FormDrawer } from '../templates'

export const CHANNELS = ['sms', 'email', 'zalo', 'messenger', 'call'] as const
export const PURPOSES = ['care', 'marketing'] as const
export const CONSENT_SOURCE_LABEL: Record<string, string> = {
  web_form: 'Form web', chat: 'Chat', call: 'Cuộc gọi', in_person: 'Tại cửa hàng', import: 'Nhập Excel', unsubscribe_link: 'Link hủy nhận tin',
  keyword: 'Khách nhắn từ khóa hủy', staff: 'Nhân viên ghi', merge: 'Gộp hồ sơ', dsr: 'Phiếu yêu cầu', agent: 'AI Agent',
}
/** Nguồn nhân viên chọn được khi ghi thay khách. */
const STAFF_SOURCES = ['call', 'in_person', 'chat', 'web_form', 'staff'] as const

export const DSR_KIND: Record<string, string> = { access: 'Xem dữ liệu', rectify: 'Sửa dữ liệu', erase: 'Xóa dữ liệu', withdraw: 'Rút đồng ý', restrict: 'Hạn chế xử lý' }
export const DSR_KIND_HINT: Record<string, string> = {
  access: 'Hạn 10 ngày. Tải dữ liệu của khách (JSON) rồi gửi cho khách.',
  rectify: 'Hạn 10 ngày. Sửa hồ sơ theo yêu cầu rồi đánh dấu hoàn tất.',
  erase: 'Hạn 20 ngày. Ẩn danh hồ sơ: xóa tên, SĐT, email, nội dung tin nhắn; giữ số liệu đơn hàng cho kế toán. Không khôi phục được.',
  withdraw: 'Làm ngay khi lưu phiếu: rút đồng ý chăm sóc và quảng cáo trên mọi kênh. Tin giao dịch (xác nhận đơn, OTP) vẫn gửi.',
  restrict: 'Hạn 15 ngày. Ngừng dùng dữ liệu cho mục đích khách yêu cầu rồi ghi kết quả.',
}
export const DSR_STATUS: Record<string, [string, string]> = { open: ['Đang mở', 'processing'], completed: ['Đã xong', 'success'], rejected: ['Từ chối', 'default'] }
export const RECEIVED_VIA: Record<string, string> = { phone: 'Điện thoại', email: 'Email', chat: 'Chat', in_person: 'Tại cửa hàng', letter: 'Văn bản', web: 'Trang web' }
const opts = (m: Record<string, string>) => Object.entries(m).map(([value, label]) => ({ value, label }))

/** Còn bao lâu đến hạn xử lý, đỏ khi quá hạn, vàng khi còn dưới 3 ngày. */
export function DueTag({ due, status }: { due: string; status: string }) {
  if (status !== 'open') return <span style={{ color: 'var(--subtle)' }}>{dt(due)}</span>
  const days = Math.ceil((new Date(due).getTime() - Date.now()) / 86_400_000)
  if (days < 0) return <Tooltip title={dt(due)}><Tag color="error">Quá hạn {-days} ngày</Tag></Tooltip>
  return <Tooltip title={dt(due)}><Tag color={days <= 3 ? 'warning' : 'default'}>Còn {days} ngày</Tag></Tooltip>
}

type ConsentRow = { id: string; channel: string; purpose: string; granted: boolean; source: string; evidence: any; recorded_at: string; recorded_by_name: string | null }

/**
 * Tab "Đồng ý nhận tin" (M13-01): bảng kênh × mục đích theo bản ghi mới nhất, ghi đồng ý có bằng chứng,
 * rút đồng ý, lịch sử đầy đủ. Tin giao dịch luôn gửi được nên không hiện trong bảng.
 */
export function ConsentPanel({ contactId, canWrite, onChanged }: { contactId: string; canWrite: boolean; onChanged?: () => void }) {
  const { data, loading, reload } = useLoad<ConsentRow[]>(`/contacts/${contactId}/consents`)
  const [grant, setGrant] = useState<{ channel?: string; purpose?: string } | null>(null)
  const [link, setLink] = useState<string>()
  const latest = new Map<string, ConsentRow>()
  for (const r of data ?? []) if (!latest.has(`${r.channel}:${r.purpose}`)) latest.set(`${r.channel}:${r.purpose}`, r)
  const done = () => { void reload(); onChanged?.() }
  const withdraw = (channel: string, purpose: string) =>
    call(api.post(`/contacts/${contactId}/consents`, { channel, purpose, granted: false, source: 'staff' }), 'Đã ghi nhận rút đồng ý').then(done)
  const getLink = async (channel: string) => {
    const r = await call(api.get(`/contacts/${contactId}/unsubscribe-link`, { params: { channel } }))
    if (r) setLink(r.url)
  }
  const cell = (channel: string, purpose: string) => {
    const r = latest.get(`${channel}:${purpose}`)
    const tag = !r ? <Tag>Chưa rõ</Tag> : <Tooltip title={`${dt(r.recorded_at)} · ${CONSENT_SOURCE_LABEL[r.source] ?? r.source}${r.recorded_by_name ? ` · ${r.recorded_by_name}` : ''}`}>
      <Tag color={r.granted ? 'success' : 'error'}>{r.granted ? 'Đồng ý' : 'Từ chối'}</Tag></Tooltip>
    if (!canWrite) return tag
    return <Space size={4}>{tag}{r?.granted
      ? <Popconfirm title={`Rút đồng ý ${PURPOSE_LABEL[purpose].toLowerCase()} qua ${CONSENT_CHANNEL[channel]}?`} okText="Rút" cancelText="Hủy" onConfirm={() => withdraw(channel, purpose)}>
          <Button size="small" type="link" danger>Rút</Button></Popconfirm>
      : <Button size="small" type="link" onClick={() => setGrant({ channel, purpose })}>Ghi đồng ý</Button>}</Space>
  }
  return (
    <Space orientation="vertical" size={16} style={{ width: '100%' }}>
      <Card size="small" title="Trạng thái theo kênh" extra={<span style={{ color: 'var(--muted)', fontSize: 12 }}>Tin giao dịch (xác nhận đơn, OTP) luôn gửi được</span>}>
        <Table size="small" rowKey="ch" pagination={false} loading={loading} dataSource={CHANNELS.map((ch) => ({ ch }))}
          columns={[
            { title: 'Kênh', dataIndex: 'ch', width: 120, render: (c) => CONSENT_CHANNEL[c] },
            ...PURPOSES.map((p) => ({ title: PURPOSE_LABEL[p], key: p, render: (_: unknown, r: any) => cell(r.ch, p) })),
            ...(canWrite ? [{ title: '', key: 'link', width: 170, render: (_: unknown, r: any) => r.ch !== 'call' &&
              <Button size="small" icon={<LinkOutlined />} onClick={() => getLink(r.ch)}>Link hủy nhận tin</Button> }] : []),
          ]} />
      </Card>
      <Card size="small" title="Lịch sử">
        <Table size="small" rowKey="id" pagination={{ pageSize: 20, hideOnSinglePage: true }} loading={loading} dataSource={data}
          locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="Chưa ghi nhận lần nào" /> }}
          columns={[
            { title: 'Thời điểm', dataIndex: 'recorded_at', width: 150, render: dt },
            { title: 'Kênh', dataIndex: 'channel', width: 100, render: (c) => CONSENT_CHANNEL[c] ?? c },
            { title: 'Mục đích', dataIndex: 'purpose', width: 110, render: (p) => PURPOSE_LABEL[p] ?? p },
            { title: 'Trạng thái', dataIndex: 'granted', width: 100, render: (g) => <Tag color={g ? 'success' : 'error'}>{g ? 'Đồng ý' : 'Từ chối'}</Tag> },
            { title: 'Nguồn', dataIndex: 'source', width: 150, render: (s) => CONSENT_SOURCE_LABEL[s] ?? s },
            { title: 'Bằng chứng', dataIndex: 'evidence', render: (e) => e?.note ?? e?.text ?? (e?.requestId ? 'Theo phiếu yêu cầu' : '—') },
            { title: 'Người ghi', dataIndex: 'recorded_by_name', width: 150, render: (v) => v ?? 'Hệ thống' },
          ]} />
      </Card>
      <FormDrawer title="Ghi nhận khách đồng ý nhận tin" open={!!grant} onClose={() => setGrant(null)} okText="Ghi nhận"
        initialValues={{ channel: grant?.channel, purpose: grant?.purpose, source: 'call' }}
        onSubmit={async (v: any) => { await api.post(`/contacts/${contactId}/consents`, { ...v, granted: true }); message.success('Đã ghi nhận đồng ý'); done() }}>
        <Alert type="info" showIcon style={{ marginBottom: 16 }} title="Theo Luật Bảo vệ dữ liệu cá nhân, đồng ý phải có bằng chứng: khách đồng ý lúc nào, qua đâu." />
        <Form.Item name="channel" label="Kênh" rules={[{ required: true }]}><Select options={CHANNELS.map((c) => ({ value: c, label: CONSENT_CHANNEL[c] }))} /></Form.Item>
        <Form.Item name="purpose" label="Mục đích" rules={[{ required: true }]}><Select options={PURPOSES.map((p) => ({ value: p, label: PURPOSE_LABEL[p] }))} /></Form.Item>
        <Form.Item name="source" label="Khách đồng ý qua" rules={[{ required: true }]}><Select options={STAFF_SOURCES.map((s) => ({ value: s, label: CONSENT_SOURCE_LABEL[s] }))} /></Form.Item>
        <Form.Item name="evidenceNote" label="Bằng chứng" rules={[{ required: true, min: 5, message: 'Mô tả bằng chứng (ít nhất 5 ký tự)' }]}
          extra="Ví dụ: khách đồng ý qua cuộc gọi 10:15 ngày 04/12, có ghi âm">
          <Input.TextArea rows={3} maxLength={500} />
        </Form.Item>
      </FormDrawer>
      <Modal open={!!link} title="Link hủy nhận tin" onCancel={() => setLink(undefined)} footer={null}>
        <p style={{ color: 'var(--muted)' }}>Gắn link này vào cuối email hoặc tin nhắn gửi khách. Khách bấm là hủy nhận tin chăm sóc, quảng cáo qua kênh đó ngay.</p>
        <Typography.Paragraph copyable={{ icon: <CopyOutlined />, tooltips: ['Sao chép', 'Đã sao chép'] }} style={{ wordBreak: 'break-all' }}>{link}</Typography.Paragraph>
      </Modal>
    </Space>
  )
}

/** Tạo phiếu yêu cầu thay khách sau khi đã xác minh danh tính (M13-02). */
export function DsrCreateDrawer({ open, contactId, onClose, onDone }: { open: boolean; contactId?: string; onClose: () => void; onDone: (row: any) => void }) {
  const [form] = Form.useForm()
  const kind = Form.useWatch('kind', form)
  return (
    <FormDrawer form={form} title="Ghi nhận yêu cầu của khách" open={open} onClose={onClose} okText="Tạo phiếu"
      initialValues={{ contactId, receivedVia: 'phone' }}
      onSubmit={async (v: any) => { const r = await api.post('/privacy/requests', v); message.success(`Đã tạo phiếu ${r.data.code}`); onDone(r.data) }}>
      {contactId ? <Form.Item name="contactId" hidden><Input /></Form.Item> : <Form.Item name="contactId" label="Khách hàng" rules={[{ required: true, message: 'Chọn khách hàng' }]}><ContactPicker /></Form.Item>}
      <Form.Item name="kind" label="Khách yêu cầu" rules={[{ required: true, message: 'Chọn loại yêu cầu' }]}><Select options={opts(DSR_KIND)} /></Form.Item>
      {kind && <Alert type={kind === 'erase' ? 'warning' : 'info'} showIcon style={{ marginBottom: 16 }} title={DSR_KIND_HINT[kind]} />}
      <Form.Item name="receivedVia" label="Nhận qua" rules={[{ required: true }]}><Select options={opts(RECEIVED_VIA)} /></Form.Item>
      <Form.Item name="verification" label="Đã xác minh đúng chủ hồ sơ bằng cách" rules={[{ required: true, min: 5, message: 'Ghi rõ cách xác minh danh tính' }]}
        extra="Ví dụ: gọi lại đúng SĐT trong hồ sơ, xem CCCD tại quầy">
        <Input maxLength={300} />
      </Form.Item>
      <Form.Item name="note" label="Ghi chú"><Input.TextArea rows={3} maxLength={1000} /></Form.Item>
    </FormDrawer>
  )
}
