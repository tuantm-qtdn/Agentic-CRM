import { useState } from 'react'
import { Alert, Button, Card, Drawer, Form, Input, Segmented, Space, Statistic, Switch, Table, Tag, Typography } from 'antd'
import { EditOutlined, PlusOutlined } from '@ant-design/icons'
import { Link } from 'react-router-dom'
import { api, call } from '../api'
import { can, useAuth } from '../auth'
import { PageTitle } from '../components/common'
import { GridTable } from '../components/GridTable'
import { dt, num } from '../format'
import { useLoad } from '../useLoad'

type Nps = { sent: number; responses: number; promoters: number; passives: number; detractors: number; nps: number | null; responseRate: number | null }
type Survey = Nps & { id: string; name: string; question: string; follow_up: string; thank_you: string; invite_text: string; detractor_task: boolean; active: boolean }
type Report = Nps & { weekly: (Nps & { week: string })[]; comments: { id: string; contact_id: string; full_name: string; score: number; comment: string | null; answered_at: string }[] }

const scoreColor = (s: number) => (s >= 9 ? 'green' : s >= 7 ? 'gold' : 'red')
const npsText = (v: number | null) => (v === null ? '—' : v > 0 ? `+${v}` : String(v))

/** M10 khảo sát NPS: điểm NPS, tỷ lệ trả lời, góp ý; sửa câu hỏi và lời mời. Gửi lời mời từ hành trình workflow hoặc hồ sơ khách. */
export default function Surveys() {
  const { me } = useAuth()
  const { data, loading, reload } = useLoad<Survey[]>('/surveys')
  const [edit, setEdit] = useState<Survey | 'new' | null>(null)
  const [open, setOpen] = useState<Survey>()
  const manage = can(me, 'campaign:manage')
  return (
    <>
      <PageTitle title="Khảo sát hài lòng (NPS)" sub="NPS = % khách chấm 9–10 trừ % khách chấm 0–6. Khách chấm 0–6 được tạo việc gọi lại cho người phụ trách."
        extra={manage && <Button type="primary" icon={<PlusOutlined />} onClick={() => setEdit('new')}>Tạo khảo sát</Button>} />
      <Alert type="info" showIcon style={{ marginBottom: 12 }}
        title={<>Gửi khảo sát tự động: trong <Link to="/automation">Tự động hóa</Link>, thêm bước "Gửi khảo sát hài lòng (NPS)" sau khi đơn hoàn tất vài ngày.</>} />
      <GridTable gridKey="surveys" rowKey="id" size="small" loading={loading} dataSource={data} pagination={false}
        onRow={(s: Survey) => ({ onClick: () => setOpen(s), style: { cursor: 'pointer' } })}
        columns={[
          { key: 'name', title: 'Khảo sát', dataIndex: 'name', render: (v, s: Survey) => <><b>{v}</b>{!s.active && <Tag style={{ marginLeft: 6 }}>Tắt</Tag>}<div><small style={{ color: 'var(--muted)' }}>{s.question}</small></div></> },
          { key: 'nps', title: 'NPS', dataIndex: 'nps', width: 90, align: 'right', render: (v) => <b>{npsText(v)}</b> },
          { key: 'sent', title: 'Đã mời', dataIndex: 'sent', width: 90, align: 'right', render: (v) => num(v) },
          { key: 'responses', title: 'Trả lời', dataIndex: 'responses', width: 90, align: 'right', render: (v) => num(v) },
          { key: 'rate', title: 'Tỷ lệ trả lời', dataIndex: 'responseRate', width: 120, align: 'right', render: (v) => (v === null ? '—' : `${v}%`) },
          ...(manage ? [{ key: 'act', width: 60, render: (_: unknown, s: Survey) => <Button size="small" type="text" aria-label="Sửa" icon={<EditOutlined />} onClick={(e) => { e.stopPropagation(); setEdit(s) }} /> }] : []),
        ]} />
      <EditDrawer value={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); void reload() }} />
      <ReportDrawer survey={open} onClose={() => setOpen(undefined)} />
    </>
  )
}

function EditDrawer({ value, onClose, onSaved }: { value: Survey | 'new' | null; onClose: () => void; onSaved: () => void }) {
  const [form] = Form.useForm()
  const isNew = value === 'new'
  const save = async () => {
    const v = await form.validateFields()
    const r = await call(isNew ? api.post('/surveys', v) : api.put(`/surveys/${(value as Survey).id}`, v), 'Đã lưu')
    if (r) onSaved()
  }
  const init = value && value !== 'new'
    ? { name: value.name, question: value.question, followUp: value.follow_up, thankYou: value.thank_you, inviteText: value.invite_text, detractorTask: value.detractor_task, active: value.active }
    : { question: 'Anh/chị có sẵn lòng giới thiệu {shop} cho bạn bè, người thân không?', followUp: 'Điều gì khiến anh/chị chấm điểm này?', thankYou: 'Cảm ơn anh/chị đã góp ý.', inviteText: '{shop} cam on {name}. Moi ban danh gia 1 phut: {link}', detractorTask: true, active: true }
  return (
    <Drawer open={!!value} onClose={onClose} size="large" destroyOnHidden title={isNew ? 'Tạo khảo sát' : 'Sửa khảo sát'} extra={<Button type="primary" onClick={() => void save()}>Lưu</Button>}>
      <Form form={form} layout="vertical" initialValues={init}>
        <Form.Item name="name" label="Tên khảo sát" rules={[{ required: true, message: 'Nhập tên' }]}><Input maxLength={200} /></Form.Item>
        <Form.Item name="question" label="Câu hỏi chấm 0–10" rules={[{ required: true, message: 'Nhập câu hỏi' }]} extra="{shop} được thay bằng tên cửa hàng"><Input maxLength={300} /></Form.Item>
        <Form.Item name="followUp" label="Câu hỏi góp ý thêm"><Input maxLength={300} /></Form.Item>
        <Form.Item name="thankYou" label="Lời cảm ơn sau khi gửi"><Input maxLength={300} /></Form.Item>
        <Form.Item name="inviteText" label="Lời mời gửi kèm link" rules={[{ required: true, message: 'Nhập lời mời' }]}
          extra="Bắt buộc có {link}. SMS không dấu để rẻ hơn. {shop}, {name} tự điền."><Input.TextArea rows={3} maxLength={500} showCount /></Form.Item>
        <Space size={32}>
          <Form.Item name="detractorTask" label="Khách chấm 0–6 thì tạo việc gọi lại" valuePropName="checked"><Switch /></Form.Item>
          <Form.Item name="active" label="Đang dùng" valuePropName="checked"><Switch /></Form.Item>
        </Space>
      </Form>
    </Drawer>
  )
}

function ReportDrawer({ survey, onClose }: { survey?: Survey; onClose: () => void }) {
  const [days, setDays] = useState(90)
  const { data } = useLoad<Report>(survey ? `/surveys/${survey.id}/report` : null, { days })
  return (
    <Drawer open={!!survey} onClose={onClose} size="large" title={survey?.name}
      extra={<Segmented value={days} onChange={(v) => setDays(v as number)} options={[{ value: 30, label: '30 ngày' }, { value: 90, label: '90 ngày' }, { value: 365, label: '1 năm' }]} />}>
      {data && <>
        <Card size="small" className="nps-stats" style={{ marginBottom: 12 }}><Space size={28} wrap>
          <Statistic title="NPS" value={npsText(data.nps)} />
          <Statistic title="Ủng hộ (9–10)" value={data.promoters} />
          <Statistic title="Trung lập (7–8)" value={data.passives} />
          <Statistic title="Không hài lòng (0–6)" value={data.detractors} />
          <Statistic title="Tỷ lệ trả lời" value={data.responseRate === null ? '—' : `${data.responseRate}%`} />
        </Space></Card>
        {data.weekly.length > 0 && <Table size="small" rowKey="week" pagination={false} style={{ marginBottom: 12 }} dataSource={data.weekly} columns={[
          { title: 'Tuần từ', dataIndex: 'week' },
          { title: 'Trả lời', dataIndex: 'responses', align: 'right' },
          { title: 'NPS', dataIndex: 'nps', align: 'right', render: (v: number | null) => npsText(v) },
        ]} />}
        <Typography.Title level={5}>Góp ý gần đây</Typography.Title>
        <Table size="small" rowKey="id" dataSource={data.comments} pagination={{ pageSize: 20, showSizeChanger: false }} locale={{ emptyText: 'Chưa có khách trả lời' }} columns={[
          { title: 'Khách', width: 180, render: (_, r) => <Link to={`/contacts/${r.contact_id}`}>{r.full_name}</Link> },
          { title: 'Điểm', dataIndex: 'score', width: 70, render: (v: number) => <Tag color={scoreColor(v)}>{v}</Tag> },
          { title: 'Góp ý', dataIndex: 'comment', render: (v: string | null) => v ?? '' },
          { title: 'Lúc', dataIndex: 'answered_at', width: 140, render: dt },
        ]} />
      </>}
    </Drawer>
  )
}
