import { useState } from 'react'
import { Button, Card, DatePicker, Drawer, Form, InputNumber, Modal, Progress, Segmented, Select, Space, Statistic, Table, Tag, Timeline, Typography } from 'antd'
import { SettingOutlined } from '@ant-design/icons'
import type { Dayjs } from 'dayjs'
import { api, call } from '../../api'
import { can, useAuth } from '../../auth'
import { PageTitle } from '../../components/common'
import { GridTable } from '../../components/GridTable'
import { BrandLogo } from '../../components/BrandLogo'
import { dt, num, RUN_STATUS, StatusTag, vnd } from '../../format'
import { useLoad } from '../../useLoad'
import { useRealtime } from '../../realtime'
import { AGENT_NAME } from './names'

type AgentRow = { agentKey: string; runs: number; completed: number; failed: number; handedOff: number; waiting: number; tokensIn: number; tokensOut: number; cost: number }
type Stats = {
  days: number; totals: { runs: number; completed: number; failed: number; handedOff: number; tokensIn: number; tokensOut: number; cost: number }
  agents: AgentRow[]; approvals: Record<string, number>; month: { tokens: number; cost: number; limit: number | null }
  prices: { priceInPer1M: number; priceOutPer1M: number }
}
type AiSettings = { priceInPer1M: number; priceOutPer1M: number; monthlyTokenLimit: number | null; approvalHours: number }

const STEP_LABEL: Record<string, string> = { llm: 'Gọi LLM', tool: 'Dùng công cụ', approval: 'Chờ duyệt', final: 'Kết thúc' }

/** Nhật ký lượt chạy và chi phí AI (US05): lọc theo agent, kết quả, ngày; token và chi phí ước tính. */
export default function Runs() {
  const { me } = useAuth()
  const [days, setDays] = useState(30)
  const [agentKey, setAgentKey] = useState<string>()
  const [status, setStatus] = useState<string>()
  const [range, setRange] = useState<[Dayjs | null, Dayjs | null] | null>(null)
  const params = { agentKey, status, from: range?.[0]?.format('YYYY-MM-DD'), to: range?.[1]?.format('YYYY-MM-DD'), limit: 300 }
  const { data, loading, reload } = useLoad<any[]>('/agent-runs', params)
  const stats = useLoad<Stats>('/agent-stats', { days })
  const [settings, setSettings] = useState(false)
  useRealtime((e) => { if (e.type.startsWith('agent.')) { void reload(); void stats.reload() } })
  const [open, setOpen] = useState<string>()
  const detail = useLoad<any>(open ? `/agent-runs/${open}` : null)
  const s = stats.data
  const ok = s && s.totals.runs ? Math.round((s.totals.completed / s.totals.runs) * 100) : null
  return (
    <>
      <PageTitle title="Nhật ký và chi phí AI" sub="Agent đã làm gì, kết quả ra sao, tốn bao nhiêu token. Bấm một dòng để xem từng bước."
        extra={<Space>
          <Segmented value={days} onChange={(v) => setDays(v as number)} options={[{ value: 7, label: '7 ngày' }, { value: 30, label: '30 ngày' }, { value: 90, label: '90 ngày' }]} />
          {can(me, 'agent:configure') && <Button icon={<SettingOutlined />} onClick={() => setSettings(true)}>Đơn giá, hạn mức</Button>}
        </Space>} />
      {s && <Space wrap align="start" size={16} style={{ marginBottom: 16 }}>
        <Card size="small" className="ai-stats"><Space size={28} wrap>
          <Statistic title="Lượt chạy" value={s.totals.runs} />
          <Statistic title="Hoàn tất" value={ok === null ? '—' : `${ok}%`} />
          <Statistic title="Chuyển người" value={s.totals.handedOff} />
          <Statistic title="Lỗi" value={s.totals.failed} />
          <Statistic title="Token vào / ra" value={`${num(s.totals.tokensIn)} / ${num(s.totals.tokensOut)}`} />
          <Statistic title="Chi phí ước tính" value={vnd(s.totals.cost)} />
        </Space></Card>
        <Card size="small" style={{ minWidth: 260 }}>
          <div style={{ color: 'var(--muted)', fontSize: 13 }}>Tháng này</div>
          <div style={{ fontSize: 20, fontWeight: 600 }}>{num(s.month.tokens)} token · {vnd(s.month.cost)}</div>
          {s.month.limit ? <Progress percent={Math.min(100, Math.round((s.month.tokens / s.month.limit) * 100))} size="small" status={s.month.tokens >= s.month.limit ? 'exception' : 'normal'} format={() => `hạn mức ${num(s.month.limit)}`} />
            : <Typography.Text type="secondary" style={{ fontSize: 12 }}>Chưa đặt hạn mức chung</Typography.Text>}
          <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 4 }}>
            Duyệt: {s.approvals.approved ?? 0} đồng ý, {s.approvals.rejected ?? 0} từ chối, {s.approvals.expired ?? 0} hết hạn, {s.approvals.pending ?? 0} đang chờ
          </div>
        </Card>
      </Space>}
      {s && s.agents.length > 0 && <Table<AgentRow> size="small" rowKey="agentKey" pagination={false} style={{ marginBottom: 16 }} dataSource={s.agents}
        columns={[
          { title: 'Agent', render: (_, r) => AGENT_NAME[r.agentKey] ?? r.agentKey },
          { title: 'Lượt', dataIndex: 'runs', align: 'right', render: (v: number) => num(v) },
          { title: 'Hoàn tất', dataIndex: 'completed', align: 'right', render: (v: number) => num(v) },
          { title: 'Chuyển người', dataIndex: 'handedOff', align: 'right', render: (v: number) => num(v) },
          { title: 'Lỗi', dataIndex: 'failed', align: 'right', render: (v: number) => num(v) },
          { title: 'Token', align: 'right', render: (_, r) => num(r.tokensIn + r.tokensOut) },
          { title: 'Chi phí', dataIndex: 'cost', align: 'right', render: vnd },
        ]} />}
      <Space wrap style={{ marginBottom: 12 }}>
        <Select aria-label="Lọc agent" allowClear placeholder="Agent" style={{ width: 200 }} value={agentKey} onChange={setAgentKey} options={Object.entries(AGENT_NAME).map(([value, label]) => ({ value, label }))} />
        <Select aria-label="Lọc kết quả" allowClear placeholder="Kết quả" style={{ width: 150 }} value={status} onChange={setStatus} options={Object.entries(RUN_STATUS).map(([value, [label]]) => ({ value, label }))} />
        <DatePicker.RangePicker format="DD/MM/YYYY" value={range} onChange={(v) => setRange(v as [Dayjs | null, Dayjs | null] | null)} />
      </Space>
      <GridTable gridKey="agent-runs" rowKey="id" size="small" loading={loading} dataSource={data} pagination={{ pageSize: 50, showSizeChanger: false }}
        onRow={(r: any) => ({ onClick: () => setOpen(r.id), style: { cursor: 'pointer' } })}
        columns={[
          { key: 'started_at', title: 'Thời gian', dataIndex: 'started_at', width: 150, render: dt },
          { key: 'agent_key', title: 'Agent', dataIndex: 'agent_key', render: (v) => AGENT_NAME[v] ?? v },
          { key: 'trigger', title: 'Kích hoạt', dataIndex: 'trigger', width: 170, render: (v) => v === 'studio.test' ? <Tag color="cyan">Chạy thử</Tag> : v },
          { key: 'status', title: 'Kết quả', dataIndex: 'status', width: 130, render: (v) => <StatusTag map={RUN_STATUS} value={v} /> },
          { key: 'provider', title: 'LLM', dataIndex: 'provider', width: 140, render: (v) => v ? <Tag icon={<BrandLogo id={v} size={13} />}>{v}</Tag> : '—' },
          { key: 'tokens', title: 'Token vào/ra', width: 130, align: 'right', render: (_, r: any) => `${num(r.tokens_in)} / ${num(r.tokens_out)}` },
          { key: 'cost', title: 'Chi phí', dataIndex: 'cost', width: 100, align: 'right', render: vnd },
        ]} />
      <Drawer open={!!open} onClose={() => setOpen(undefined)} size="large" title={detail.data ? `${AGENT_NAME[detail.data.agent_key] ?? detail.data.agent_key} · ${dt(detail.data.started_at)}` : 'Chi tiết'}>
        {detail.data && <>
          <Space style={{ marginBottom: 12 }} wrap><StatusTag map={RUN_STATUS} value={detail.data.status} /><Tag>{detail.data.trigger}</Tag>
            <span style={{ color: 'var(--muted)' }}>Token {num(detail.data.tokens_in)} / {num(detail.data.tokens_out)}</span></Space>
          <Timeline items={detail.data.steps.map((st: any) => ({
            key: st.seq, color: st.kind === 'tool' ? 'purple' : st.kind === 'approval' ? 'orange' : st.kind === 'final' ? 'green' : 'blue',
            content: <><Tag>{STEP_LABEL[st.kind] ?? st.kind}</Tag>{st.name}<pre style={{ whiteSpace: 'pre-wrap', fontSize: 12, margin: '4px 0', background: 'var(--bg)', padding: 8, borderRadius: 6 }}>{JSON.stringify({ input: st.input, output: st.output }, null, 1)}</pre></>,
          }))} />
        </>}
      </Drawer>
      <SettingsModal open={settings} onClose={() => setSettings(false)} onSaved={() => { setSettings(false); void stats.reload(); void reload() }} />
    </>
  )
}

function SettingsModal({ open, onClose, onSaved }: { open: boolean; onClose: () => void; onSaved: () => void }) {
  const cur = useLoad<AiSettings>(open ? '/ai-settings' : null)
  const [form] = Form.useForm()
  const save = async () => {
    const v = await form.validateFields()
    const r = await call(api.put('/ai-settings', { ...v, monthlyTokenLimit: v.monthlyTokenLimit || null }), 'Đã lưu')
    if (r) onSaved()
  }
  return (
    <Modal open={open} onCancel={onClose} title="Đơn giá token, hạn mức AI" okText="Lưu" cancelText="Đóng" onOk={() => void save()} destroyOnHidden>
      {cur.data && <Form form={form} layout="vertical" initialValues={cur.data}>
        <Typography.Paragraph type="secondary">Đơn giá dùng để ước tính chi phí; điền theo bảng giá của nhà cung cấp LLM anh chị dùng (quy ra đồng).</Typography.Paragraph>
        <Space size={16} wrap>
          <Form.Item name="priceInPer1M" label="Đồng / 1 triệu token vào" rules={[{ required: true }]}><InputNumber min={0} style={{ width: 200 }} /></Form.Item>
          <Form.Item name="priceOutPer1M" label="Đồng / 1 triệu token ra" rules={[{ required: true }]}><InputNumber min={0} style={{ width: 200 }} /></Form.Item>
        </Space>
        <Form.Item name="monthlyTokenLimit" label="Hạn mức token cả cửa hàng mỗi tháng" extra="Hết hạn mức thì mọi agent dừng, việc chuyển cho nhân viên. Để trống là không giới hạn.">
          <InputNumber min={1000} step={100000} style={{ width: 240 }} placeholder="Không giới hạn" />
        </Form.Item>
        <Form.Item name="approvalHours" label="Số giờ chờ duyệt trước khi hết hạn" rules={[{ required: true }]}><InputNumber min={1} max={168} style={{ width: 120 }} /></Form.Item>
      </Form>}
    </Modal>
  )
}
