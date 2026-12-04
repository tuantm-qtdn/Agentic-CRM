import { useMemo, useState } from 'react'
import { Alert, Button, Card, Col, DatePicker, Descriptions, Popconfirm, Row, Select, Space, Spin, Tag, Timeline, Typography } from 'antd'
import { RedoOutlined, StopOutlined } from '@ant-design/icons'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { api, call } from '../../api'
import { can, useAuth } from '../../auth'
import { PageTitle } from '../../components/common'
import { GridTable } from '../../components/GridTable'
import { useCrumbTail } from '../../crumb'
import { dt, StatusTag } from '../../format'
import { useLoad } from '../../useLoad'
import Canvas, { type StepState } from '../../automation/Canvas'
import { RUN_STATUS, type Catalog } from '../../automation/model'

const SUBJECT: Record<string, string> = { contact: 'Khách', lead: 'Lead', deal: 'Cơ hội', order: 'Đơn hàng', conversation: 'Hội thoại' }
const STEP_STATUS: Record<string, [string, string]> = { completed: ['Xong', 'success'], failed: ['Lỗi', 'error'], running: ['Đang chạy', 'processing'], skipped: ['Bỏ qua', 'default'] }

/** Lịch sử chạy (WF-07): lọc theo workflow, trạng thái, khách, ngày. */
export default function Runs() {
  const nav = useNavigate()
  const [sp, setSp] = useSearchParams()
  const [page, setPage] = useState(1)
  const set = (k: string, v?: string) => { const n = new URLSearchParams(sp); if (v) n.set(k, v); else n.delete(k); setSp(n, { replace: true }); setPage(1) }
  const params = useMemo(() => ({
    workflowId: sp.get('workflowId') || undefined, status: sp.get('status') || undefined, contactId: sp.get('contactId') || undefined,
    from: sp.get('from') || undefined, to: sp.get('to') || undefined, page, pageSize: 50,
  }), [sp, page])
  const { data, loading } = useLoad<any>('/workflow-runs', params)
  const wfs = useLoad<any>('/workflows', { pageSize: 200 })
  return (
    <>
      <PageTitle title="Lịch sử chạy workflow" sub="Mỗi lần một workflow chạy cho một khách, lead, cơ hội hoặc đơn hàng" />
      <Space wrap style={{ marginBottom: 12 }}>
        <Select allowClear placeholder="Mọi workflow" style={{ width: 260 }} value={params.workflowId} onChange={(v) => set('workflowId', v)}
          options={(wfs.data?.items ?? []).map((w: any) => ({ value: w.id, label: w.name }))} showSearch optionFilterProp="label" />
        <Select allowClear placeholder="Mọi trạng thái" style={{ width: 170 }} value={params.status} onChange={(v) => set('status', v)}
          options={Object.entries(RUN_STATUS).map(([value, [label]]) => ({ value, label }))} />
        <DatePicker.RangePicker format="DD/MM/YYYY" onChange={(r) => { const n = new URLSearchParams(sp); r?.[0] ? n.set('from', r[0].format('YYYY-MM-DD')) : n.delete('from'); r?.[1] ? n.set('to', r[1].format('YYYY-MM-DD')) : n.delete('to'); setSp(n, { replace: true }) }} />
      </Space>
      <GridTable gridKey="workflow-runs" rowKey="id" size="small" loading={loading} dataSource={data?.items}
        pagination={{ current: page, pageSize: 50, total: data?.total, onChange: setPage, showSizeChanger: false }}
        onRow={(r: any) => ({ onClick: () => nav(`/automation/runs/${r.id}`), style: { cursor: 'pointer' } })}
        locale={{ emptyText: 'Chưa có lần chạy nào' }}
        columns={[
          { key: 'started_at', title: 'Bắt đầu', dataIndex: 'started_at', width: 150, render: dt },
          { key: 'workflow', title: 'Workflow', dataIndex: 'workflow_name', render: (v, r: any) => <>{v} <Typography.Text type="secondary" style={{ fontSize: 12 }}>v{r.version}</Typography.Text></> },
          { key: 'subject', title: 'Cho', width: 220, render: (_, r: any) => <>{SUBJECT[r.subject_type] ?? r.subject_type}{r.contact_name ? `: ${r.contact_name}` : ''}</> },
          { key: 'status', title: 'Trạng thái', dataIndex: 'status', width: 120, render: (v) => <StatusTag map={RUN_STATUS} value={v} /> },
          { key: 'error', title: 'Lỗi', dataIndex: 'error', ellipsis: true, render: (v) => v ? <Typography.Text type="danger">{v}</Typography.Text> : null },
          { key: 'finished_at', title: 'Kết thúc', dataIndex: 'finished_at', width: 150, render: dt },
        ]} />
    </>
  )
}

/** Chi tiết một lần chạy: sơ đồ tô theo bước đã qua, dòng thời gian, chạy lại hoặc dừng. */
export function RunDetail() {
  const { id = '' } = useParams()
  const { me } = useAuth()
  const { data: r, error, reload } = useLoad<any>(`/workflow-runs/${id}`)
  const catalog = useLoad<Catalog>('/workflows/catalog')
  const [sel, setSel] = useState<string>()
  useCrumbTail(r ? `${r.workflow_name}${r.contact_name ? ` · ${r.contact_name}` : ''}` : undefined)
  const steps = useMemo(() => {
    const m: Record<string, StepState> = {}
    for (const s of r?.steps ?? []) m[s.node_id] = s.status === 'completed' ? 'completed' : s.status === 'failed' ? 'failed' : s.status === 'skipped' ? 'skipped' : 'running'
    for (const t of r?.timers ?? []) if (!m[t.node_id] || m[t.node_id] === 'completed') m[t.node_id] = 'waiting'
    return m
  }, [r])
  if (error) return <Alert type="error" showIcon title={error} />
  if (!r) return <div style={{ padding: 60, textAlign: 'center' }}><Spin /></div>
  const manage = can(me, 'workflow:manage')
  const open = ['running', 'waiting', 'waiting_approval'].includes(r.status)
  const label = (nodeId: string) => { const n = r.definition?.nodes.find((x: any) => x.id === nodeId); return n?.name || catalog.data?.nodes.find((x) => x.type === n?.type)?.label || (n?.type === 'trigger' ? 'Bắt đầu' : nodeId) }
  const shown = sel ? r.steps.filter((s: any) => s.node_id === sel) : r.steps
  return (
    <>
      <PageTitle title={<Space>{r.workflow_name}<StatusTag map={RUN_STATUS} value={r.status} /></Space>}
        sub={<>Phiên bản {r.version} · bắt đầu {dt(r.started_at)}{r.finished_at ? ` · kết thúc ${dt(r.finished_at)}` : ''}</>}
        extra={manage && <>
          {r.status === 'failed' && <Button type="primary" icon={<RedoOutlined />} data-testid="run-retry" onClick={() => call(api.post(`/workflow-runs/${id}/retry`), 'Đã cho chạy lại từ bước lỗi').then(reload)}>Chạy lại từ bước lỗi</Button>}
          {open && <Popconfirm title="Dừng lần chạy này?" okText="Dừng" cancelText="Thôi" onConfirm={() => call(api.post(`/workflow-runs/${id}/cancel`), 'Đã dừng').then(reload)}><Button danger icon={<StopOutlined />}>Dừng</Button></Popconfirm>}
        </>} />
      {r.error && <Alert type="error" showIcon style={{ marginBottom: 12 }} title={r.error} />}
      <Row gutter={12}>
        <Col xs={24} lg={15}>
          {r.definition && <Canvas def={r.definition} catalog={catalog.data} readOnly steps={steps} selectedId={sel} onSelect={setSel} height={520} />}
        </Col>
        <Col xs={24} lg={9}>
          <Card size="small" style={{ marginBottom: 12 }}>
            <Descriptions size="small" column={1} items={[
              { key: 's', label: 'Cho', children: <>{SUBJECT[r.subject_type] ?? r.subject_type}{r.contact_id && <> · <Link to={`/contacts/${r.contact_id}`}>{r.contact_name ?? 'Xem khách'}</Link></>}</> },
              { key: 'd', label: 'Độ sâu chuỗi', children: r.depth },
              ...(r.timers?.length ? [{ key: 't', label: 'Bước kế tiếp', children: r.timers.map((t: any) => <div key={t.node_id + t.kind}>{label(t.node_id)} lúc {dt(t.due_at)}{t.kind === 'retry' ? ` (thử lại lần ${t.attempt})` : ''}</div>) }] : []),
            ]} />
          </Card>
          <Card size="small" title={sel ? <Space>Bước: {label(sel)}<Button size="small" type="link" onClick={() => setSel(undefined)}>Xem tất cả</Button></Space> : 'Các bước đã chạy'}>
            <Timeline data-testid="run-steps" items={shown.map((s: any) => ({
              color: s.status === 'completed' ? 'green' : s.status === 'failed' ? 'red' : 'blue',
              content: <div>
                <Space size={6}><b>{label(s.node_id)}</b><StatusTag map={STEP_STATUS} value={s.status} />{s.attempt > 1 && <Tag>lần {s.attempt}</Tag>}</Space>
                <div style={{ fontSize: 12, color: 'var(--muted)' }}>{dt(s.started_at)}</div>
                {s.error && <Typography.Text type="danger" style={{ fontSize: 13 }}>{s.error}</Typography.Text>}
                {s.output && Object.keys(s.output).length > 0 && <Typography.Text code style={{ fontSize: 11.5, wordBreak: 'break-all', display: 'block' }}>{JSON.stringify(s.output)}</Typography.Text>}
              </div>,
            }))} />
          </Card>
        </Col>
      </Row>
    </>
  )
}
