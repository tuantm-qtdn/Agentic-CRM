import { useState } from 'react'
import { Button, Card, Empty, Form, Input, InputNumber, Modal, Select, Space, Tooltip } from 'antd'
import { LeftOutlined, PlusOutlined, RightOutlined } from '@ant-design/icons'
import { api, call } from '../api'
import { can, useAuth } from '../auth'
import { PageTitle } from '../components/common'
import { numInputProps, vnd } from '../format'
import { useLoad } from '../useLoad'

type Deal = { id: string; title: string; amount_vnd: string; stage_id: string }
type Stage = { id: string; name: string; is_won: boolean; is_lost: boolean; deals: Deal[] }

/** Bảng cơ hội theo giai đoạn; chuyển giai đoạn bằng nút trái/phải. */
export default function Pipeline() {
  const { me } = useAuth()
  const pipelines = useLoad<{ id: string; name: string }[]>('/pipelines')
  const [pid, setPid] = useState<string>()
  const curPid = pid ?? pipelines.data?.[0]?.id
  const board = useLoad<Stage[]>(curPid ? `/pipelines/${curPid}/board` : null)
  const contacts = useLoad<any[]>('/contacts')
  const [open, setOpen] = useState(false)
  const [form] = Form.useForm()
  const edit = can(me, 'deal:write')

  const move = (deal: Deal, stage: Stage) => {
    const doMove = (lostReason?: string) => call(api.post(`/deals/${deal.id}/stage`, { stageId: stage.id, lostReason })).then(() => board.reload())
    if (!stage.is_lost) return doMove()
    let reason = ''
    Modal.confirm({ title: `Chuyển "${deal.title}" sang ${stage.name}`, content: <Input.TextArea placeholder="Lý do thua" onChange={(e) => { reason = e.target.value }} />, okText: 'Xác nhận', cancelText: 'Hủy', onOk: () => doMove(reason || undefined) })
  }
  const create = async () => {
    const v = await form.validateFields()
    if (await call(api.post('/deals', { ...v, pipelineId: curPid, amountVnd: v.amountVnd ?? 0 }), 'Đã thêm cơ hội')) { setOpen(false); form.resetFields(); void board.reload() }
  }
  const stages = board.data ?? []
  return (
    <>
      <PageTitle title="Cơ hội bán hàng"
        extra={<>
          {(pipelines.data?.length ?? 0) > 1 && <Select value={curPid} onChange={setPid} style={{ width: 200 }} options={pipelines.data?.map((p) => ({ value: p.id, label: p.name }))} />}
          {edit && <Button type="primary" icon={<PlusOutlined />} disabled={!curPid} onClick={() => setOpen(true)}>Thêm cơ hội</Button>}
        </>} />
      <div style={{ display: 'grid', gridAutoFlow: 'column', gridAutoColumns: 'minmax(240px, 1fr)', gap: 12, overflowX: 'auto', paddingBottom: 8 }}>
        {stages.map((s, i) => (
          <Card key={s.id} size="small" loading={board.loading && !board.data}
            title={<span>{s.name} <span style={{ color: 'var(--muted)', fontWeight: 400 }}>({s.deals.length})</span></span>}
            extra={<small style={{ color: 'var(--muted)' }}>{vnd(s.deals.reduce((a, d) => a + Number(d.amount_vnd), 0))}</small>}
            styles={{ body: { background: 'var(--bg)', minHeight: 200, display: 'flex', flexDirection: 'column', gap: 8 } }}>
            {s.deals.length ? s.deals.map((d) => (
              <Card key={d.id} size="small">
                <b>{d.title}</b>
                <div style={{ color: 'var(--muted)', fontSize: 12 }}>{vnd(d.amount_vnd)}</div>
                {edit && <Space style={{ marginTop: 6 }}>
                  {i > 0 && <Tooltip title={stages[i - 1].name}><Button size="small" icon={<LeftOutlined />} onClick={() => move(d, stages[i - 1])} /></Tooltip>}
                  {i < stages.length - 1 && <Tooltip title={stages[i + 1].name}><Button size="small" icon={<RightOutlined />} onClick={() => move(d, stages[i + 1])} /></Tooltip>}
                </Space>}
              </Card>
            )) : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="Trống" />}
          </Card>
        ))}
      </div>
      <Modal title="Thêm cơ hội" open={open} onOk={create} okText="Lưu" onCancel={() => setOpen(false)} cancelText="Hủy" destroyOnHidden>
        <Form form={form} layout="vertical">
          <Form.Item name="title" label="Tên cơ hội" rules={[{ required: true, message: 'Nhập tên cơ hội' }]}><Input autoFocus /></Form.Item>
          <Form.Item name="contactId" label="Khách hàng" rules={[{ required: true, message: 'Chọn khách hàng' }]}>
            <Select showSearch optionFilterProp="label" options={contacts.data?.map((c) => ({ value: c.id, label: c.full_name }))} />
          </Form.Item>
          <Form.Item name="amountVnd" label="Giá trị dự kiến (₫)"><InputNumber min={0} style={{ width: '100%' }} {...numInputProps(0)} /></Form.Item>
        </Form>
      </Modal>
    </>
  )
}
