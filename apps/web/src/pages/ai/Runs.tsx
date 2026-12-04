import { useState } from 'react'
import { Drawer, Tag, Timeline } from 'antd'
import { PageTitle } from '../../components/common'
import { GridTable } from '../../components/GridTable'
import { dt, num, RUN_STATUS, StatusTag } from '../../format'
import { useLoad } from '../../useLoad'
import { useRealtime } from '../../realtime'
import { AGENT_NAME } from './names'

/** Nhật ký lượt chạy agent: kích hoạt, nhà cung cấp LLM, token, từng bước gọi tool. */
export default function Runs() {
  const { data, loading, reload } = useLoad<any[]>('/agent-runs')
  useRealtime((e) => { if (e.type.startsWith('agent.')) void reload() })
  const [open, setOpen] = useState<string>()
  const detail = useLoad<any>(open ? `/agent-runs/${open}` : null)
  return (
    <>
      <PageTitle title="Nhật ký lượt chạy" sub="Bấm một dòng để xem từng bước" />
      <GridTable gridKey="agent-runs" rowKey="id" size="small" loading={loading} dataSource={data} pagination={{ pageSize: 50, showSizeChanger: false }}
        onRow={(r: any) => ({ onClick: () => setOpen(r.id), style: { cursor: 'pointer' } })}
        columns={[
          { key: 'started_at', title: 'Thời gian', dataIndex: 'started_at', width: 150, render: dt },
          { key: 'agent_key', title: 'Agent', dataIndex: 'agent_key', render: (v) => AGENT_NAME[v] ?? v },
          { key: 'trigger', title: 'Kích hoạt', dataIndex: 'trigger', width: 160 },
          { key: 'status', title: 'Kết quả', dataIndex: 'status', width: 130, render: (v) => <StatusTag map={RUN_STATUS} value={v} /> },
          { key: 'provider', title: 'LLM', dataIndex: 'provider', width: 140, render: (v) => v ? <Tag>{v}</Tag> : '—' },
          { key: 'tokens', title: 'Token vào/ra', width: 130, align: 'right', render: (_, r: any) => `${num(r.tokens_in)} / ${num(r.tokens_out)}` },
        ]} />
      <Drawer open={!!open} onClose={() => setOpen(undefined)} size="large" title={detail.data ? `${AGENT_NAME[detail.data.agent_key] ?? detail.data.agent_key} · ${dt(detail.data.started_at)}` : 'Chi tiết'}>
        {detail.data && <Timeline items={detail.data.steps.map((s: any) => ({
          key: s.seq, color: s.kind === 'tool_call' ? 'purple' : 'blue',
          content: <><Tag>{s.kind}</Tag>{s.name}<pre style={{ whiteSpace: 'pre-wrap', fontSize: 12, margin: '4px 0', background: 'var(--bg)', padding: 8, borderRadius: 6 }}>{JSON.stringify({ input: s.input, output: s.output }, null, 1)}</pre></>,
        }))} />}
      </Drawer>
    </>
  )
}
