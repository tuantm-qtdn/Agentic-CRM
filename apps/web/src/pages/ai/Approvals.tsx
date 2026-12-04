import { Button, Input, Modal, Space, Tag, Typography } from 'antd'
import { CheckOutlined, CloseOutlined } from '@ant-design/icons'
import { api, call } from '../../api'
import { PageTitle } from '../../components/common'
import { GridTable } from '../../components/GridTable'
import { dt, RISK, ROLE_LABEL, StatusTag } from '../../format'
import { useAuth } from '../../auth'
import { Link } from 'react-router-dom'
import { useLoad } from '../../useLoad'
import { useRealtime } from '../../realtime'

/** Hàng chờ duyệt: hành động agent muốn làm nhưng vượt mức tự chủ (vd tạo đơn, giảm giá) và bước duyệt của workflow. */
export default function Approvals() {
  const { me } = useAuth()
  const { data, loading, reload } = useLoad<any[]>('/approvals')
  useRealtime((e) => { if (e.type.startsWith('agent.') || e.type.startsWith('automation.')) void reload() })
  const send = (id: string, approve: boolean, note?: string) => call(api.post(`/approvals/${id}/decide`, { approve, note: note || undefined }), approve ? 'Đã duyệt' : 'Đã từ chối').then(reload)
  // Từ chối bước duyệt của workflow thì hỏi lý do để người tạo biết
  const decide = (a: any, approve: boolean) => {
    if (approve || a.source !== 'workflow') return send(a.id, approve)
    let note = ''
    Modal.confirm({ title: 'Từ chối yêu cầu này?', okText: 'Từ chối', okButtonProps: { danger: true }, cancelText: 'Thôi',
      content: <Input.TextArea rows={3} placeholder="Lý do (không bắt buộc)" onChange={(e) => { note = e.target.value }} />, onOk: () => send(a.id, false, note) })
  }
  const who = (a: any) => a.assignee_user_id ? (a.assignee_user_id === me?.userId ? 'Bạn' : 'Người được chỉ định') : a.assignee_role ? (ROLE_LABEL[a.assignee_role] ?? a.assignee_role) : '—'
  return (
    <>
      <PageTitle title="Hàng chờ duyệt" sub="Agent dừng lại và chờ nhân viên quyết định trước khi thực hiện" />
      <GridTable gridKey="approvals" rowKey="id" size="small" loading={loading} dataSource={data} pagination={false} locale={{ emptyText: 'Không có yêu cầu nào' }}
        columns={[
          { key: 'created_at', title: 'Thời gian', dataIndex: 'created_at', width: 150, render: dt },
          { key: 'source', title: 'Nguồn', dataIndex: 'source', width: 110, render: (v) => v === 'workflow' ? <Tag color="purple">Workflow</Tag> : <Tag color="blue">AI Agent</Tag> },
          { key: 'tool', title: 'Việc cần duyệt', dataIndex: 'tool', width: 260, render: (v, a: any) => a.source === 'workflow'
            ? <span><b>{a.title}</b>{a.run_id && <div><Link to={`/automation/runs/${a.run_id}`} style={{ fontSize: 12 }}>Xem lần chạy</Link></div>}</span> : v },
          { key: 'assignee', title: 'Người duyệt', width: 140, render: (_, a: any) => who(a) },
          { key: 'due_at', title: 'Hạn', dataIndex: 'due_at', width: 140, render: dt },
          { key: 'risk', title: 'Rủi ro', dataIndex: 'risk', width: 120, render: (v) => <StatusTag map={RISK} value={v} /> },
          { key: 'args', title: 'Tham số', dataIndex: 'args', render: (v, a: any) => a.source === 'workflow' ? null : <Typography.Text code style={{ fontSize: 12, wordBreak: 'break-all' }}>{JSON.stringify(v)}</Typography.Text> },
          { key: 'act', width: 200, render: (_, a: any) => <Space>
            <Button size="small" type="primary" icon={<CheckOutlined />} onClick={() => decide(a, true)}>Duyệt</Button>
            <Button size="small" danger icon={<CloseOutlined />} onClick={() => decide(a, false)}>Từ chối</Button>
          </Space> },
        ]} />
    </>
  )
}
