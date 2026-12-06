import { useEffect, useState } from 'react'
import { Alert, Button, Card, Empty, Input, Select, Space, Switch, Table, Tag, Typography } from 'antd'
import { BulbOutlined, RobotOutlined, SearchOutlined } from '@ant-design/icons'
import { Link, useSearchParams } from 'react-router-dom'
import { api, call } from '../api'
import { AiOffHint, useAgentOn } from '../components/AiOff'
import { PageTitle } from '../components/common'
import { num, vnd } from '../format'
import { useLoad } from '../useLoad'

type Plan = { metric: string; period: string; from?: string; to?: string; groupBy: string; field?: string; compare: boolean; limit: number }
type Row = { key: string; label: string; value: number; count?: number }
type Result = {
  understood: boolean; question?: string; by?: 'ai' | 'rules'; answer: string; samples?: string[]
  plan?: Plan; metric?: string; unit?: 'vnd' | 'count'; period?: { label: string; from: string; to: string } | null; total?: number; previous?: number | null; change?: number | null; rows?: Row[]
}
type Catalog = { metrics: { key: string; label: string; unit: string; dims: string[] }[]; dimensions: Record<string, string>; periods: string[]; samples: string[] }
type Insight = { key: string; severity: 'critical' | 'warning' | 'info'; title: string; detail: string; link: string }

const PERIOD_LABEL: Record<string, string> = {
  today: 'Hôm nay', yesterday: 'Hôm qua', this_week: 'Tuần này', last_week: 'Tuần trước', this_month: 'Tháng này', last_month: 'Tháng trước',
  last_7_days: '7 ngày qua', last_30_days: '30 ngày qua', last_90_days: '90 ngày qua', this_quarter: 'Quý này', this_year: 'Năm nay',
}
const SEVERITY: Record<string, 'error' | 'warning' | 'info'> = { critical: 'error', warning: 'warning', info: 'info' }

/** M9: hỏi số liệu bằng tiếng Việt; A7 liệt kê việc cần chú ý. Số liệu luôn lấy từ DB theo phạm vi dữ liệu của người hỏi. */
export default function Ask() {
  const [sp] = useSearchParams()
  const catalog = useLoad<Catalog>('/analytics/catalog').data
  const insights = useLoad<Insight[]>('/analytics/insights')
  const [q, setQ] = useState(sp.get('q') ?? '')
  const [busy, setBusy] = useState(false)
  const [res, setRes] = useState<Result>()
  const aiOn = useAgentOn('analytics')

  const ask = async (question: string) => {
    if (question.trim().length < 3) return
    setQ(question); setBusy(true)
    const r = await call<Result>(api.post('/analytics/ask', { question }))
    setBusy(false)
    if (r) setRes(r)
  }
  const rerun = async (plan: Plan) => {
    setBusy(true)
    const r = await call<Result>(api.post('/analytics/query', plan))
    setBusy(false)
    if (r) setRes({ ...r, understood: true, question: res?.question, by: res?.by })
  }
  useEffect(() => { const first = sp.get('q'); if (first) void ask(first) }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const metric = catalog?.metrics.find((m) => m.key === res?.plan?.metric)
  // Trường tùy chỉnh dạng lựa chọn để chia nhóm (khu vực, loại hình...)
  const cfields = useLoad<{ key: string; label: string }[]>(metric?.dims.includes('custom') ? '/analytics/fields' : null, { metric: metric?.key }).data ?? []
  const groupValue = res?.plan?.groupBy === 'custom' ? `cf:${res.plan.field}` : res?.plan?.groupBy
  const groupTitle = res?.plan?.groupBy === 'custom' ? cfields.find((f) => f.key === res.plan!.field)?.label ?? '' : catalog?.dimensions[res?.plan?.groupBy ?? 'none'] ?? ''
  const fmt = (v: number) => (res?.unit === 'vnd' ? vnd(v) : num(v))
  return (
    <>
      <PageTitle title="Hỏi đáp số liệu" sub="Hỏi bằng tiếng Việt về doanh thu, đơn hàng, khách mới, lead, cơ hội, công nợ, ticket. Số liệu lấy trực tiếp từ dữ liệu cửa hàng trong phạm vi anh/chị được xem." />
      {!aiOn && <AiOffHint agent="analytics" extra="Trong lúc tắt, câu hỏi được đọc theo từ khóa" />}
      {(insights.data?.length ?? 0) > 0 && <Card size="small" className="insights" title={<><BulbOutlined /> Cần chú ý</>} style={{ marginBottom: 12 }}>
        <Space orientation="vertical" style={{ width: '100%' }}>
          {insights.data!.map((i) => <Alert key={i.key} type={SEVERITY[i.severity]} showIcon title={<Link to={i.link}>{i.title}</Link>} description={i.detail} />)}
        </Space>
      </Card>}
      <Card size="small" style={{ marginBottom: 12 }}>
        <Input.Search aria-label="Câu hỏi" size="large" placeholder="Ví dụ: Doanh thu tháng này so với tháng trước?" value={q} onChange={(e) => setQ(e.target.value)}
          enterButton={<Button type="primary" icon={<SearchOutlined />} loading={busy}>Hỏi</Button>} onSearch={(v) => void ask(v)} maxLength={500} />
        <Space wrap style={{ marginTop: 8 }}>
          {(catalog?.samples ?? []).map((s) => <Tag key={s} className="ask-sample" style={{ cursor: 'pointer' }} onClick={() => void ask(s)}>{s}</Tag>)}
        </Space>
      </Card>
      {res && (!res.understood
        ? <Alert type="warning" showIcon title={res.answer} />
        : <Card size="small" className="ask-result">
          <Typography.Title level={4} style={{ marginTop: 0 }} className="ask-answer">{res.answer}</Typography.Title>
          <Space wrap style={{ marginBottom: 12 }}>
            {res.by && <Tag icon={res.by === 'ai' ? <RobotOutlined /> : undefined}>{res.by === 'ai' ? 'AI đọc câu hỏi' : 'Đọc theo từ khóa'}</Tag>}
            {res.plan && res.plan.metric !== 'debt' && <Select aria-label="Kỳ" size="small" style={{ width: 140 }} value={res.plan.period === 'custom' ? undefined : res.plan.period}
              placeholder={res.period?.label} onChange={(period) => void rerun({ ...res.plan!, period, from: undefined, to: undefined })}
              options={Object.entries(PERIOD_LABEL).map(([value, label]) => ({ value, label }))} />}
            {res.plan && metric && <Select aria-label="Chia theo" size="small" style={{ width: 150 }} value={groupValue}
              onChange={(g: string) => void rerun(g.startsWith('cf:') ? { ...res.plan!, groupBy: 'custom', field: g.slice(3) } : { ...res.plan!, groupBy: g, field: undefined })}
              popupMatchSelectWidth={false}
              options={[
                ...['none', ...metric.dims.filter((d) => d !== 'custom')].map((d) => ({ value: d, label: d === 'none' ? 'Không chia nhóm' : `Theo ${catalog!.dimensions[d]!.toLowerCase()}` })),
                ...cfields.map((f) => ({ value: `cf:${f.key}`, label: `Theo ${f.label.toLowerCase()}` })),
              ]} />}
            {res.plan && res.plan.metric !== 'debt' && <Space size={4}><Switch size="small" checked={res.plan.compare} onChange={(compare) => void rerun({ ...res.plan!, compare })} /><small>So với kỳ trước</small></Space>}
          </Space>
          {(res.rows?.length ?? 0) > 0
            ? <Table size="small" rowKey="key" pagination={false} dataSource={res.rows} columns={[
              { title: groupTitle, dataIndex: 'label' },
              ...(res.rows!.some((r) => r.count !== undefined) ? [{ title: 'Số lượng bán', dataIndex: 'count', align: 'right' as const, render: (v: number) => num(v) }] : []),
              { title: res.metric, dataIndex: 'value', align: 'right' as const, render: (v: number) => <b>{fmt(v)}</b> },
              ...(res.plan!.groupBy !== 'none' && res.total ? [{ title: 'Tỷ trọng', key: 'share', align: 'right' as const, width: 100, render: (_: unknown, r: Row) => `${num((r.value / res.total!) * 100, 1)}%` }] : []),
            ]} />
            : res.plan?.groupBy !== 'none' && <Empty description="Không có số liệu trong kỳ này" />}
        </Card>)}
    </>
  )
}
