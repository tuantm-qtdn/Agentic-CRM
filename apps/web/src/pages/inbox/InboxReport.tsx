import { useState } from 'react'
import { Alert, Card, Col, DatePicker, Empty, Row, Space, Statistic, Table } from 'antd'
import dayjs, { type Dayjs } from 'dayjs'
import { PageTitle } from '../../components/common'
import { BrandLabel } from '../../components/BrandLogo'
import { CHANNEL_LABEL, num } from '../../format'
import { useLoad } from '../../useLoad'
import { duration } from '../sales/DealDrawer'
import { Bar } from '../sales/Reports'

type Metrics = {
  total: number; handedOff: number; aiOnly: number; human: number; closed: number; responses: number
  avgResponseSeconds: number | null; medianFirstResponseSeconds: number | null; slaBreaches: number; waitingNow: number
}
type Report = {
  from: string; to: string; totals: Metrics; aiResolutionRate: number | null
  byChannel: (Metrics & { channel: string })[]
  byStaff: (Metrics & { userId: string; name: string })[]
  byDay: { day: string; total: number; aiOnly: number }[]
}

const LABEL: Record<string, string> = { ...CHANNEL_LABEL, webchat: 'Webchat' }
const secs = (v: number | null) => (v == null ? '—' : duration(v) || 'dưới 1 phút')
const pct = (part: number, total: number) => (total ? `${num(Math.round((part / total) * 1000) / 10, 1)}%` : '—')

/** Báo cáo hộp thư: lượng hội thoại, tỷ lệ AI tự xử lý, thời gian phản hồi, quá hạn; theo kênh, nhân viên, ngày. */
export default function InboxReport() {
  const [range, setRange] = useState<[Dayjs, Dayjs]>([dayjs().subtract(6, 'day'), dayjs()])
  const { data: r, loading, error } = useLoad<Report>('/inbox/report', { from: range[0].format('YYYY-MM-DD'), to: range[1].format('YYYY-MM-DD') })
  const t = r?.totals
  const maxDay = Math.max(0, ...(r?.byDay ?? []).map((d) => d.total))
  const metricCols = [
    { title: 'Hội thoại', dataIndex: 'total', align: 'right' as const, render: (v: number) => num(v) },
    { title: 'AI tự xử lý', dataIndex: 'aiOnly', align: 'right' as const, render: (v: number, x: Metrics) => `${num(v)} · ${pct(v, x.total)}` },
    { title: 'Chuyển nhân viên', dataIndex: 'handedOff', align: 'right' as const, render: (v: number) => num(v) },
    { title: 'Phản hồi đầu (trung vị)', dataIndex: 'medianFirstResponseSeconds', align: 'right' as const, render: secs },
    { title: 'Phản hồi TB', dataIndex: 'avgResponseSeconds', align: 'right' as const, render: secs },
    { title: 'Quá hạn', dataIndex: 'slaBreaches', align: 'right' as const, render: (v: number) => num(v) },
  ]
  return (
    <>
      <PageTitle title="Báo cáo hộp thư" sub="Tính theo hội thoại bắt đầu trong kỳ; thời gian phản hồi tính từ lúc khách chờ nhân viên"
        extra={<DatePicker.RangePicker allowClear={false} format="DD/MM/YYYY" value={range} onChange={(v) => v?.[0] && v[1] && setRange([v[0], v[1]])}
          presets={[
            { label: '7 ngày', value: [dayjs().subtract(6, 'day'), dayjs()] },
            { label: 'Tháng này', value: [dayjs().startOf('month'), dayjs()] },
            { label: '30 ngày', value: [dayjs().subtract(29, 'day'), dayjs()] },
          ]} />} />
      {error && <Alert type="error" showIcon title={error} style={{ marginBottom: 12 }} />}
      <Row gutter={[16, 16]} className="rpt inbox-report">
        <Col xs={12} md={8} xl={4}><Card size="small" loading={loading && !r}><Statistic title="Hội thoại mới" value={t?.total ?? 0} /></Card></Col>
        <Col xs={12} md={8} xl={4}><Card size="small" loading={loading && !r}><Statistic title="AI tự xử lý" value={r?.aiResolutionRate == null ? '—' : `${num(r.aiResolutionRate, 1)}%`} /></Card></Col>
        <Col xs={12} md={8} xl={4}><Card size="small" loading={loading && !r}><Statistic title="Chuyển nhân viên" value={t?.handedOff ?? 0} /></Card></Col>
        <Col xs={12} md={8} xl={4}><Card size="small" loading={loading && !r}><Statistic title="Phản hồi đầu (trung vị)" value={secs(t?.medianFirstResponseSeconds ?? null)} /></Card></Col>
        <Col xs={12} md={8} xl={4}><Card size="small" loading={loading && !r}><Statistic title="Lần trả lời quá hạn" value={t?.slaBreaches ?? 0} /></Card></Col>
        <Col xs={12} md={8} xl={4}><Card size="small" loading={loading && !r}><Statistic title="Khách đang chờ" value={t?.waitingNow ?? 0} /></Card></Col>

        <Col xs={24} lg={10}>
          <Card size="small" title="Hội thoại mới theo ngày" extra={<span className="rpt-muted">số mờ: AI tự xử lý</span>}>
            {r?.byDay.length ? r.byDay.map((d) => {
              const label = dayjs(d.day).format('DD/MM')
              return (
                <div key={d.day} className="rpt-row">
                  <div className="rpt-label">{label}</div>
                  <Bar value={d.total} max={maxDay} tip={`${label}: ${d.total} hội thoại, AI tự xử lý ${d.aiOnly}`} />
                  <div className="rpt-value">{num(d.total)}<span className="rpt-muted"> · {num(d.aiOnly)}</span></div>
                </div>
              )
            }) : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="Chưa có hội thoại trong kỳ" />}
          </Card>
        </Col>
        <Col xs={24} lg={14}>
          <Card size="small" title="Theo kênh">
            <Table size="small" rowKey="channel" pagination={false} dataSource={r?.byChannel} className="rpt-channel" scroll={{ x: true }}
              columns={[{ title: 'Kênh', dataIndex: 'channel', render: (v: string) => <BrandLabel id={v}>{LABEL[v] ?? v}</BrandLabel> }, ...metricCols]} />
          </Card>
        </Col>
        <Col xs={24}>
          <Card size="small" title="Theo nhân viên phụ trách">
            <Table size="small" rowKey="userId" pagination={false} dataSource={r?.byStaff} className="rpt-staff" scroll={{ x: true }} locale={{ emptyText: 'Chưa có hội thoại giao cho nhân viên trong kỳ' }}
              columns={[{ title: 'Nhân viên', dataIndex: 'name' }, ...metricCols.filter((c) => c.dataIndex !== 'aiOnly'),
                { title: 'Lần trả lời', dataIndex: 'responses', align: 'right' as const, render: (v: number) => num(v) }]} />
          </Card>
        </Col>
      </Row>
      <Space style={{ marginTop: 8 }}><span className="rpt-muted">AI tự xử lý: AI trả lời và không chuyển nhân viên, không có nhân viên nhắn. Quá hạn: lần trả lời trễ hạn phản hồi cộng hội thoại đang quá hạn.</span></Space>
    </>
  )
}
