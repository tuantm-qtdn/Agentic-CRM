import { Card, Col, Form, Input, Row, Select, Typography } from 'antd'
import { RobotOutlined } from '@ant-design/icons'
import { api, call } from '../../api'
import { can, useAuth } from '../../auth'
import { PageTitle } from '../../components/common'
import { useLoad } from '../../useLoad'
import { AGENT_NAME, AUTONOMY } from './names'

type Config = { id: string; agent_key: string; autonomy: string; persona: string }

/** Cấu hình từng agent: mức tự chủ và giọng điệu. */
export default function Agents() {
  const { me } = useAuth()
  const { data, reload } = useLoad<Config[]>('/agents')
  const edit = can(me, 'agent:configure')
  const update = (key: string, body: Partial<Config>) => call(api.patch(`/agents/${key}`, body), 'Đã lưu').then(reload)
  return (
    <>
      <PageTitle title="Cấu hình AI Agent" sub="Mức tự chủ quyết định agent tự gửi, soạn nháp hay phải chờ duyệt. Việc rủi ro cao luôn cần người duyệt." />
      <Row gutter={[16, 16]}>
        {data?.map((c) => (
          <Col key={c.id} xs={24} md={12} xl={8}>
            <Card size="small" title={<><RobotOutlined style={{ color: 'var(--p)', marginRight: 8 }} />{AGENT_NAME[c.agent_key] ?? c.agent_key}</>}>
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>{c.agent_key}</Typography.Text>
              <Form layout="vertical" style={{ marginTop: 8 }} disabled={!edit}>
                <Form.Item label="Mức tự chủ">
                  <Select value={c.autonomy} onChange={(v) => update(c.agent_key, { autonomy: v })} options={Object.entries(AUTONOMY).map(([value, label]) => ({ value, label }))} />
                </Form.Item>
                <Form.Item label="Giọng điệu" style={{ marginBottom: 0 }}>
                  <Input.TextArea rows={3} defaultValue={c.persona} placeholder="Ví dụ: thân thiện, xưng em, gọi khách là anh/chị"
                    onBlur={(e) => e.target.value !== c.persona && update(c.agent_key, { persona: e.target.value })} />
                </Form.Item>
              </Form>
            </Card>
          </Col>
        ))}
      </Row>
    </>
  )
}
