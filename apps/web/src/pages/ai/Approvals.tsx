import { useState } from 'react'
import { Button, Form, Input, InputNumber, Modal, Segmented, Space, Switch, Tag, Typography } from 'antd'
import { CheckOutlined, CloseOutlined, EditOutlined } from '@ant-design/icons'
import { api, call } from '../../api'
import { PageTitle } from '../../components/common'
import { GridTable } from '../../components/GridTable'
import { APPROVAL_STATUS, dt, RISK, ROLE_LABEL, StatusTag } from '../../format'
import { useAuth } from '../../auth'
import { Link } from 'react-router-dom'
import { useLoad } from '../../useLoad'
import { useRealtime } from '../../realtime'
import { AGENT_NAME } from './names'

/** Hàng chờ duyệt: hành động agent muốn làm nhưng vượt mức tự chủ (vd tạo đơn, gửi link thanh toán) và bước duyệt của workflow. */
export default function Approvals() {
  const { me } = useAuth()
  const [tab, setTab] = useState<'pending' | 'decided'>('pending')
  const { data, loading, reload } = useLoad<any[]>('/approvals', { status: tab })
  const [editing, setEditing] = useState<any>()
  useRealtime((e) => { if (e.type.startsWith('agent.') || e.type.startsWith('automation.')) void reload() })
  const send = (id: string, approve: boolean, extra: { note?: string; args?: Record<string, unknown> } = {}) =>
    call(api.post(`/approvals/${id}/decide`, { approve, note: extra.note || undefined, args: extra.args }), approve ? 'Đã duyệt' : 'Đã từ chối').then(reload)
  // Từ chối thì hỏi lý do để người tạo (hoặc nhật ký agent) biết
  const decide = (a: any, approve: boolean) => {
    if (approve) return send(a.id, true)
    let note = ''
    Modal.confirm({ title: 'Từ chối yêu cầu này?', okText: 'Từ chối', okButtonProps: { danger: true }, cancelText: 'Thôi',
      content: <Input.TextArea aria-label="Lý do từ chối" rows={3} placeholder="Lý do (không bắt buộc)" onChange={(e) => { note = e.target.value }} />, onOk: () => send(a.id, false, { note }) })
  }
  const who = (a: any) => a.assignee_user_id ? (a.assignee_user_id === me?.userId ? 'Bạn' : 'Người được chỉ định') : a.assignee_role ? (ROLE_LABEL[a.assignee_role] ?? a.assignee_role) : '—'
  const what = (a: any) => a.source === 'workflow'
    ? <span><b>{a.title}</b>{a.run_id && <div><Link to={`/automation/runs/${a.run_id}`} style={{ fontSize: 12 }}>Xem lần chạy</Link></div>}</span>
    : <span><b>{a.summary ?? a.tool_label ?? a.tool}</b>
      {a.edited_args && <Tag color="cyan" style={{ marginLeft: 6 }}>Đã sửa</Tag>}
      <div><Typography.Text code style={{ fontSize: 11, wordBreak: 'break-all' }}>{JSON.stringify(a.edited_args ?? a.args)}</Typography.Text></div></span>
  return (
    <>
      <PageTitle title="Hàng chờ duyệt" sub="Agent dừng lại và chờ nhân viên quyết định trước khi thực hiện. Có thể sửa tham số rồi duyệt."
        extra={<Segmented value={tab} onChange={(v) => setTab(v as 'pending' | 'decided')} options={[{ value: 'pending', label: 'Chờ duyệt' }, { value: 'decided', label: 'Đã quyết' }]} />} />
      <GridTable gridKey={`approvals-${tab}`} rowKey="id" size="small" loading={loading} dataSource={data} pagination={false} locale={{ emptyText: tab === 'pending' ? 'Không có yêu cầu nào' : 'Chưa có quyết định nào' }}
        columns={[
          { key: 'created_at', title: 'Thời gian', dataIndex: 'created_at', width: 150, render: dt },
          { key: 'source', title: 'Nguồn', width: 150, render: (_, a: any) => a.source === 'workflow' ? <Tag color="purple">Workflow</Tag> : <Tag color="blue">{AGENT_NAME[a.agent_key] ?? 'AI Agent'}</Tag> },
          { key: 'tool', title: 'Việc cần duyệt', render: (_, a: any) => what(a) },
          { key: 'risk', title: 'Rủi ro', dataIndex: 'risk', width: 130, render: (v) => <StatusTag map={RISK} value={v} /> },
          ...(tab === 'pending' ? [
            { key: 'assignee', title: 'Người duyệt', width: 130, render: (_: unknown, a: any) => who(a) },
            { key: 'due_at', title: 'Hạn', dataIndex: 'due_at', width: 140, render: dt },
            { key: 'act', width: 270, render: (_: unknown, a: any) => <Space>
              <Button size="small" type="primary" icon={<CheckOutlined />} onClick={() => decide(a, true)}>Duyệt</Button>
              {a.source !== 'workflow' && <Button size="small" icon={<EditOutlined />} onClick={() => setEditing(a)}>Sửa rồi duyệt</Button>}
              <Button size="small" danger icon={<CloseOutlined />} onClick={() => decide(a, false)}>Từ chối</Button>
            </Space> },
          ] : [
            { key: 'status', title: 'Kết quả', dataIndex: 'status', width: 110, render: (v: string) => <StatusTag map={APPROVAL_STATUS} value={v} /> },
            { key: 'by', title: 'Người quyết', width: 150, render: (_: unknown, a: any) => a.status === 'expired' ? 'Hết hạn' : a.decided_by_name ?? '—' },
            { key: 'decided_at', title: 'Lúc', dataIndex: 'decided_at', width: 150, render: dt },
            { key: 'note', title: 'Ghi chú', dataIndex: 'note', width: 180, render: (v: string | null, a: any) => v ?? (a.result?.error ? <Typography.Text type="danger">{a.result.error}</Typography.Text> : '') },
          ]),
        ]} />
      <EditApprove approval={editing} onClose={() => setEditing(undefined)} onApprove={(args) => send(editing.id, true, { args }).then(() => setEditing(undefined))} />
    </>
  )
}

const FIELD_LABEL: Record<string, string> = {
  recipientName: 'Người nhận', recipientPhone: 'SĐT người nhận', shipAddress: 'Địa chỉ giao', note: 'Ghi chú', cod: 'Thu tiền khi nhận',
  fullName: 'Tên khách', phone: 'SĐT', email: 'Email', reason: 'Lý do', orderCode: 'Mã đơn', items: 'Sản phẩm (JSON)',
}

/** Sửa tham số agent đề xuất rồi duyệt (US16). Chỉ sửa được các trường agent đã đưa; giá vẫn lấy từ danh mục. */
function EditApprove({ approval, onClose, onApprove }: { approval?: any; onClose: () => void; onApprove: (args: Record<string, unknown>) => Promise<unknown> }) {
  const [form] = Form.useForm()
  const args: Record<string, unknown> = approval?.args ?? {}
  const submit = async () => {
    const v = await form.validateFields()
    const out: Record<string, unknown> = {}
    for (const [k, orig] of Object.entries(args)) {
      const x = v[k]
      if (typeof orig === 'object' && orig !== null) {
        try { out[k] = JSON.parse(x) } catch { form.setFields([{ name: k, errors: ['JSON không hợp lệ'] }]); return }
      } else out[k] = x
    }
    await onApprove(out)
  }
  const initial = Object.fromEntries(Object.entries(args).map(([k, v]) => [k, typeof v === 'object' && v !== null ? JSON.stringify(v, null, 1) : v]))
  return (
    <Modal open={!!approval} onCancel={onClose} title={approval?.summary ?? 'Sửa rồi duyệt'} okText="Duyệt với nội dung đã sửa" cancelText="Thôi" onOk={() => void submit()} destroyOnHidden width={620}>
      <Typography.Paragraph type="secondary">Giá, tồn kho luôn lấy từ danh mục khi thực hiện, không sửa được ở đây.</Typography.Paragraph>
      <Form form={form} layout="vertical" initialValues={initial} key={approval?.id}>
        {Object.entries(args).map(([k, v]) => (
          <Form.Item key={k} name={k} label={FIELD_LABEL[k] ?? k} valuePropName={typeof v === 'boolean' ? 'checked' : 'value'}>
            {typeof v === 'boolean' ? <Switch /> : typeof v === 'number' ? <InputNumber style={{ width: 200 }} />
              : typeof v === 'object' && v !== null ? <Input.TextArea rows={5} style={{ fontFamily: 'monospace', fontSize: 12 }} /> : <Input />}
          </Form.Item>
        ))}
      </Form>
    </Modal>
  )
}
