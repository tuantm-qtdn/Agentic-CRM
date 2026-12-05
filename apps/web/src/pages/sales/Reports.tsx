import { useState } from 'react'
import { Alert, Card, Col, DatePicker, Empty, Row, Select, Space, Statistic, Table, Tooltip } from 'antd'
import dayjs, { type Dayjs } from 'dayjs'
import { PageTitle } from '../../components/common'
import { num, vnd } from '../../format'
import { useLoad } from '../../useLoad'
import { duration } from './DealDrawer'
import { sourceLabel } from './LeadDrawer'

type Report = {
  period: { from: string; to: string; timezone: string }
  funnel: { leads: number; converted: number; won: number; disqualified: number; conversionRate: number | null; winRate: number | null }
  deals: { created: number; createdAmount: number; won: number; lost: number; winRate: number | null; wonAmount: number }
  bySource: { source: string; label: string; leads: number; converted: number; won: number; wonAmount: number; winRate: number | null }[]
  byOwner: { ownerId: string | null; ownerName: string; won: number; lost: number; wonAmount: number; winRate: number | null; avgCycleDays: number | null }[]
  lostReasons: { label: string; count: number; amount: number }[]
  forecast: { month: string | null; count: number; amount: number; weighted: number }[]
  velocity: { stageId: string; stage: string; pipelineId: string; moves: number; avgSeconds: number; avgDays: number }[]
}

const pct = (v: number | null) => (v == null ? '—' : `${num(v, 1)}%`)

/** Thanh ngang một chuỗi (một màu, không cần chú giải); rê chuột xem số. */
export function Bar({ value, max, tip }: { value: number; max: number; tip: string }) {
  return (
    <Tooltip title={tip}>
      <div className="rpt-bar-track" role="img" aria-label={tip}>
        <div className="rpt-bar" style={{ width: `${max ? Math.max(2, (value / max) * 100) : 0}%` }} />
      </div>
    </Tooltip>
  )
}

/** Báo cáo bán hàng (LP-10): phễu, tỷ lệ thắng theo nguồn và người, lý do thua, dự báo theo tháng, thời gian ở mỗi giai đoạn. */
export default function SalesReports() {
  const [range, setRange] = useState<[Dayjs, Dayjs]>([dayjs().startOf('month'), dayjs()])
  const pipelines = useLoad<{ id: string; name: string }[]>('/pipelines')
  const [pipelineId, setPipelineId] = useState<string>()
  const { data: r, loading, error } = useLoad<Report>('/sales/report', { from: range[0].format('YYYY-MM-DD'), to: range[1].format('YYYY-MM-DD'), pipelineId })
  const f = r?.funnel
  const funnelSteps = f ? [['Lead mới', f.leads], ['Đã chuyển', f.converted], ['Thắng', f.won]] as const : []
  const maxLost = Math.max(0, ...(r?.lostReasons ?? []).map((x) => x.count))
  const maxForecast = Math.max(0, ...(r?.forecast ?? []).map((x) => x.amount))
  const maxVel = Math.max(0, ...(r?.velocity ?? []).map((x) => x.avgSeconds))
  return (
    <>
      <PageTitle title="Báo cáo bán hàng" sub="Phễu và tỷ lệ thắng tính theo lead tạo trong kỳ; thắng, thua tính theo ngày chốt cơ hội"
        extra={<Space wrap>
          <DatePicker.RangePicker allowClear={false} format="DD/MM/YYYY" value={range} onChange={(v) => v?.[0] && v[1] && setRange([v[0], v[1]])}
            presets={[
              { label: 'Tháng này', value: [dayjs().startOf('month'), dayjs()] },
              { label: 'Tháng trước', value: [dayjs().subtract(1, 'month').startOf('month'), dayjs().subtract(1, 'month').endOf('month')] },
              { label: '90 ngày', value: [dayjs().subtract(89, 'day'), dayjs()] },
            ]} />
          {(pipelines.data?.length ?? 0) > 1 && <Select allowClear placeholder="Mọi pipeline" style={{ width: 180 }} value={pipelineId} onChange={setPipelineId}
            options={pipelines.data?.map((p) => ({ value: p.id, label: p.name }))} />}
        </Space>} />
      {error && <Alert type="error" showIcon title={error} style={{ marginBottom: 12 }} />}
      <Row gutter={[16, 16]} className="rpt">
        <Col xs={12} md={6}><Card size="small" loading={loading && !r}><Statistic title="Lead mới" value={f?.leads ?? 0} /></Card></Col>
        <Col xs={12} md={6}><Card size="small" loading={loading && !r}><Statistic title="Tỷ lệ chuyển đổi lead" value={pct(f?.conversionRate ?? null)} /></Card></Col>
        <Col xs={12} md={6}><Card size="small" loading={loading && !r}><Statistic title="Tỷ lệ thắng cơ hội" value={pct(r?.deals.winRate ?? null)} /></Card></Col>
        <Col xs={12} md={6}><Card size="small" loading={loading && !r}><Statistic title="Doanh số cơ hội thắng" value={vnd(r?.deals.wonAmount ?? 0)} /></Card></Col>

        <Col xs={24} lg={12}>
          <Card size="small" title="Phễu lead" className="rpt-funnel" extra={<span className="rpt-muted">Đã chuyển: thành cơ hội hoặc đơn</span>}>
            {f && f.leads ? funnelSteps.map(([label, v]) => (
              <div key={label} className="rpt-row">
                <div className="rpt-label">{label}</div>
                <Bar value={v} max={f.leads} tip={`${label}: ${num(v)}`} />
                <div className="rpt-value">{num(v)}{label !== 'Lead mới' && <span className="rpt-muted"> · {pct(Math.round((v / f.leads) * 1000) / 10)}</span>}</div>
              </div>
            )) : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="Chưa có lead trong kỳ" />}
            {!!f?.disqualified && <div className="rpt-muted" style={{ marginTop: 8 }}>Không phù hợp: {num(f.disqualified)} lead</div>}
          </Card>
        </Col>
        <Col xs={24} lg={12}>
          <Card size="small" title="Lý do thua">
            {r?.lostReasons.length ? r.lostReasons.map((x) => (
              <div key={x.label} className="rpt-row">
                <div className="rpt-label">{x.label}</div>
                <Bar value={x.count} max={maxLost} tip={`${x.label}: ${x.count} cơ hội, ${vnd(x.amount)}`} />
                <div className="rpt-value">{num(x.count)}<span className="rpt-muted"> · {vnd(x.amount)}</span></div>
              </div>
            )) : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="Không có cơ hội thua trong kỳ" />}
          </Card>
        </Col>

        <Col xs={24} lg={12}>
          <Card size="small" title="Theo nguồn lead">
            <Table size="small" rowKey="source" pagination={false} dataSource={r?.bySource} className="rpt-source"
              columns={[
                { title: 'Nguồn', dataIndex: 'source', render: (v) => sourceLabel(v) },
                { title: 'Lead', dataIndex: 'leads', align: 'right', render: (v) => num(v) },
                { title: 'Chuyển', dataIndex: 'converted', align: 'right', render: (v) => num(v) },
                { title: 'Thắng', dataIndex: 'won', align: 'right', render: (v) => num(v) },
                { title: 'Tỷ lệ thắng', dataIndex: 'winRate', align: 'right', render: pct },
              ]} />
          </Card>
        </Col>
        <Col xs={24} lg={12}>
          <Card size="small" title="Theo người phụ trách (cơ hội chốt trong kỳ)">
            <Table size="small" rowKey={(x) => x.ownerId ?? 'none'} pagination={false} dataSource={r?.byOwner}
              columns={[
                { title: 'Người', dataIndex: 'ownerName' },
                { title: 'Thắng', dataIndex: 'won', align: 'right', render: (v) => num(v) },
                { title: 'Thua', dataIndex: 'lost', align: 'right', render: (v) => num(v) },
                { title: 'Tỷ lệ thắng', dataIndex: 'winRate', align: 'right', render: pct },
                { title: 'Doanh số', dataIndex: 'wonAmount', align: 'right', render: vnd },
                { title: 'Chu kỳ TB', dataIndex: 'avgCycleDays', align: 'right', render: (v) => (v == null ? '—' : v < 0.1 ? 'dưới 1 ngày' : `${num(v, 1)} ngày`) },
              ]} />
          </Card>
        </Col>

        <Col xs={24} lg={12}>
          <Card size="small" title="Dự báo theo tháng dự kiến chốt (cơ hội đang mở)">
            {r?.forecast.length ? r.forecast.map((x) => {
              const label = x.month ? dayjs(`${x.month}-01`).format('MM/YYYY') : 'Chưa có ngày'
              return (
                <div key={x.month ?? 'none'} className="rpt-row">
                  <div className="rpt-label">{label}</div>
                  <Bar value={x.amount} max={maxForecast} tip={`${label}: ${x.count} cơ hội, tổng ${vnd(x.amount)}, dự báo theo xác suất ${vnd(x.weighted)}`} />
                  <div className="rpt-value">{vnd(x.weighted)}<span className="rpt-muted"> / {vnd(x.amount)}</span></div>
                </div>
              )
            }) : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="Không có cơ hội đang mở" />}
            <div className="rpt-muted" style={{ marginTop: 8 }}>Số đậm: dự báo có trọng số theo xác suất thắng; số mờ: tổng giá trị.</div>
          </Card>
        </Col>
        <Col xs={24} lg={12}>
          <Card size="small" title="Thời gian trung bình ở mỗi giai đoạn">
            {r?.velocity.length ? r.velocity.map((x) => (
              <div key={x.stageId} className="rpt-row">
                <div className="rpt-label">{x.stage}</div>
                <Bar value={x.avgSeconds} max={maxVel} tip={`${x.stage}: trung bình ${duration(x.avgSeconds) || 'dưới 1 phút'} (${x.moves} lần chuyển)`} />
                <div className="rpt-value">{duration(x.avgSeconds) || 'dưới 1 phút'}<span className="rpt-muted"> · {x.moves} lần</span></div>
              </div>
            )) : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="Chưa có cơ hội chuyển giai đoạn trong kỳ" />}
          </Card>
        </Col>
      </Row>
    </>
  )
}
