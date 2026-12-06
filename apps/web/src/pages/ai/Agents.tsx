import { useState } from 'react'
import { Alert, Button, Card, Col, Drawer, Empty, Form, Input, InputNumber, Progress, Row, Select, Space, Table, Tag, Typography } from 'antd'
import { ExperimentOutlined, RobotOutlined, SendOutlined } from '@ant-design/icons'
import { api, call } from '../../api'
import { can, useAuth } from '../../auth'
import { PageTitle } from '../../components/common'
import { BrandLabel } from '../../components/BrandLogo'
import { num, RISK, StatusTag } from '../../format'
import { useLoad } from '../../useLoad'
import { AGENT_NAME, AUTONOMY } from './names'

type Tool = { name: string; label: string; description: string; risk: string }
type Budget = { used: number; limit: number | null; tenantUsed: number; tenantLimit: number | null; over: string | null }
type Config = {
  id: string; agent_key: string; autonomy: string; persona: string; goal: string; tool_rules: Record<string, string>
  monthly_token_limit: string | null; tools: Tool[]; budget: Budget
}

const RULES = [{ value: '', label: 'Theo mức tự chủ' }, { value: 'approve', label: 'Luôn chờ duyệt' }, { value: 'block', label: 'Không cho dùng' }]

/** Agent Studio: mức tự chủ, mục tiêu, giọng điệu, quy tắc từng công cụ, hạn mức token, chạy thử. */
export default function Agents() {
  const { me } = useAuth()
  const { data, reload } = useLoad<Config[]>('/agents')
  const edit = can(me, 'agent:configure')
  const [testing, setTesting] = useState<string>()
  const update = (key: string, body: Record<string, unknown>) => call(api.patch(`/agents/${key}`, body), 'Đã lưu').then(reload)
  return (
    <>
      <PageTitle title="Cấu hình AI Agent" sub="Mức tự chủ quyết định agent tự làm, soạn nháp hay phải chờ duyệt. Quy tắc từng công cụ chỉ siết chặt hơn, không nới lỏng." />
      <Row gutter={[16, 16]}>
        {data?.map((c) => (
          <Col key={c.id} xs={24} xl={12}>
            <Card size="small" className="agent-card" data-agent={c.agent_key}
              title={<><RobotOutlined style={{ color: 'var(--p)', marginRight: 8 }} />{AGENT_NAME[c.agent_key] ?? c.agent_key}</>}
              extra={c.tools.length > 0 && edit && <Button size="small" icon={<ExperimentOutlined />} onClick={() => setTesting(c.agent_key)}>Chạy thử</Button>}>
              {c.budget.over && <Alert type="warning" showIcon style={{ marginBottom: 8 }} title={`${c.budget.over}. Agent tạm dừng, việc chuyển cho nhân viên.`} />}
              <Form layout="vertical" disabled={!edit}>
                <Form.Item label="Mức tự chủ">
                  <Select aria-label="Mức tự chủ" value={c.autonomy} onChange={(v) => update(c.agent_key, { autonomy: v })} options={Object.entries(AUTONOMY).map(([value, label]) => ({ value, label }))} />
                </Form.Item>
                <Form.Item label="Mục tiêu" tooltip="Agent cần đạt điều gì, ví dụ: chốt đơn ngay trong chat, xin SĐT trước khi báo giá">
                  <Input.TextArea aria-label="Mục tiêu" rows={2} defaultValue={c.goal} maxLength={2000} placeholder="Ví dụ: tư vấn đúng nhu cầu, xin SĐT và chốt đơn trong cuộc chat"
                    onBlur={(e) => e.target.value !== c.goal && update(c.agent_key, { goal: e.target.value })} />
                </Form.Item>
                <Form.Item label="Giọng điệu">
                  <Input.TextArea aria-label="Giọng điệu" rows={2} defaultValue={c.persona} maxLength={2000} placeholder="Ví dụ: thân thiện, xưng em, gọi khách là anh/chị"
                    onBlur={(e) => e.target.value !== c.persona && update(c.agent_key, { persona: e.target.value })} />
                </Form.Item>
                <Form.Item label="Hạn mức token mỗi tháng" tooltip="Hết hạn mức thì agent dừng và chuyển việc cho nhân viên. Để trống là không giới hạn.">
                  <Space wrap>
                    <InputNumber aria-label="Hạn mức token" min={1000} step={100000} style={{ width: 180 }} placeholder="Không giới hạn"
                      defaultValue={c.monthly_token_limit ? Number(c.monthly_token_limit) : undefined}
                      onBlur={(e) => {
                        const v = e.target.value.replace(/\D/g, '')
                        const next = v ? Number(v) : null
                        if (next !== (c.monthly_token_limit ? Number(c.monthly_token_limit) : null)) void update(c.agent_key, { monthlyTokenLimit: next })
                      }} />
                    <span style={{ color: 'var(--muted)' }}>Tháng này đã dùng {num(c.budget.used)} token</span>
                  </Space>
                  {c.budget.limit && <Progress percent={Math.min(100, Math.round((c.budget.used / c.budget.limit) * 100))} size="small" status={c.budget.over ? 'exception' : 'normal'} />}
                </Form.Item>
              </Form>
              {c.tools.length > 0 && <>
                <Typography.Text strong>Công cụ agent được dùng</Typography.Text>
                <Table<Tool> size="small" rowKey="name" pagination={false} dataSource={c.tools} style={{ marginTop: 6 }}
                  columns={[
                    { title: 'Công cụ', render: (_, t) => <span title={t.description}>{t.label}</span> },
                    { title: 'Rủi ro', width: 130, render: (_, t) => <StatusTag map={RISK} value={t.risk} /> },
                    { title: 'Quy tắc', width: 170, render: (_, t) => t.risk === 'read'
                      ? <Tag>Luôn được dùng</Tag>
                      : <Select size="small" aria-label={`Quy tắc ${t.label}`} disabled={!edit} style={{ width: 160 }} value={c.tool_rules?.[t.name] ?? ''} options={RULES}
                        onChange={(v) => {
                          const next = { ...(c.tool_rules ?? {}) }
                          if (v) next[t.name] = v; else delete next[t.name]
                          void update(c.agent_key, { toolRules: next })
                        }} /> },
                  ]} />
              </>}
            </Card>
          </Col>
        ))}
      </Row>
      <TestDrawer agentKey={testing} onClose={() => setTesting(undefined)} />
    </>
  )
}

type Turn = { role: 'user' | 'assistant'; content: string }
type TestResult = { status: string; reply: string | null; provider: string | null; usage: { inputTokens: number; outputTokens: number }; knowledge: string[]; actions: { tool: string; label: string; kind: string; input: unknown; output: unknown }[] }

/** Chạy thử: hỏi như khách, xem agent trả lời gì, định dùng công cụ nào, đọc đoạn kiến thức nào. Không gửi khách, không ghi dữ liệu. */
function TestDrawer({ agentKey, onClose }: { agentKey?: string; onClose: () => void }) {
  const [turns, setTurns] = useState<Turn[]>([])
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [last, setLast] = useState<TestResult>()
  const send = async () => {
    const message = text.trim()
    if (!message || !agentKey) return
    setBusy(true)
    const r = await call<TestResult>(api.post(`/agents/${agentKey}/test`, { message, history: turns.slice(-10) }))
    setBusy(false)
    if (!r) return
    setTurns([...turns, { role: 'user', content: message }, { role: 'assistant', content: r.reply ?? '(agent không trả lời, sẽ chuyển nhân viên)' }])
    setText('')
    setLast(r)
  }
  const close = () => { setTurns([]); setLast(undefined); setText(''); onClose() }
  return (
    <Drawer open={!!agentKey} onClose={close} size="large" title={`Chạy thử: ${agentKey ? AGENT_NAME[agentKey] ?? agentKey : ''}`}>
      <Alert type="info" showIcon style={{ marginBottom: 12 }} title="Chạy thử không gửi gì cho khách và không ghi dữ liệu. Việc gửi tin, tạo đơn chỉ được ghi lại là agent định làm." />
      <div className="agent-test-chat" style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 12 }}>
        {turns.length === 0 && <Empty description="Gõ một câu như khách hỏi để thử" image={Empty.PRESENTED_IMAGE_SIMPLE} />}
        {turns.map((t, i) => (
          <div key={i} className={`agent-test-msg ${t.role}`} style={{ alignSelf: t.role === 'user' ? 'flex-end' : 'flex-start', maxWidth: '85%', padding: '6px 10px', borderRadius: 8, whiteSpace: 'pre-wrap',
            background: t.role === 'user' ? 'var(--p)' : 'var(--bg)', color: t.role === 'user' ? '#fff' : undefined }}>{t.content}</div>
        ))}
      </div>
      <Space.Compact style={{ width: '100%', marginBottom: 16 }}>
        <Input aria-label="Câu hỏi thử" value={text} onChange={(e) => setText(e.target.value)} onPressEnter={() => void send()} placeholder="Ví dụ: shop có giao hàng tỉnh không?" maxLength={2000} />
        <Button type="primary" icon={<SendOutlined />} loading={busy} onClick={() => void send()}>Gửi</Button>
      </Space.Compact>
      {last && <>
        <Typography.Paragraph type="secondary" style={{ fontSize: 12 }}>
          {last.provider ? <>LLM: <BrandLabel id={last.provider} size={13} gap={4}>{last.provider}</BrandLabel> · </> : ''}Token vào/ra: {num(last.usage.inputTokens)} / {num(last.usage.outputTokens)}
        </Typography.Paragraph>
        {last.actions.length > 0 && <Card size="small" title="Công cụ agent đã gọi" style={{ marginBottom: 12 }}>
          {last.actions.map((a, i) => <div key={i} style={{ marginBottom: 6 }}><Tag color={a.kind === 'approval' ? 'gold' : 'blue'}>{a.label}</Tag>
            <Typography.Text code style={{ fontSize: 12, wordBreak: 'break-all' }}>{JSON.stringify(a.input)}</Typography.Text></div>)}
        </Card>}
        <Card size="small" title={`Kiến thức agent đã đọc (${last.knowledge.length} đoạn)`}>
          {last.knowledge.length ? last.knowledge.map((k, i) => <Typography.Paragraph key={i} ellipsis={{ rows: 2, expandable: true }} style={{ fontSize: 12 }}>{k}</Typography.Paragraph>)
            : <Typography.Text type="secondary">Kho kiến thức trống. Thêm FAQ, chính sách ở trang Kho kiến thức.</Typography.Text>}
        </Card>
      </>}
    </Drawer>
  )
}
