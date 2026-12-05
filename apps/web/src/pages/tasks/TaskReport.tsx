import { useState } from 'react'
import { Alert, Card, Col, DatePicker, Row, Space, Statistic, Table, Tag } from 'antd'
import { Link } from 'react-router-dom'
import dayjs, { type Dayjs } from 'dayjs'
import { PageTitle } from '../../components/common'
import { dt, StatusTag, TASK_PRIORITY } from '../../format'
import { useLoad } from '../../useLoad'
import { Bar } from '../sales/Reports'

type Person = { userId: string | null; name: string; created: number; done: number; onTime: number; onTimeRate: number | null; open: number; overdue: number; avgHours: number | null }
type Report = {
  totals: { created: number; done: number; onTime: number; overdue: number; open: number; onTimeRate: number | null }
  people: Person[]; types: { type: string; done: number; outcomes: Record<string, number> }[]
  appointments: { total: number; done: number; noShow: number; cancelled: number; showRate: number | null; byStaff: { staffId: string | null; name: string; total: number; done: number; noShow: number; cancelled: number }[] }
  overdue: { id: string; title: string; due_at: string; priority: string; assignee_name: string | null; contact_name: string | null; type_name: string | null }[]
}
const pct = (v: number | null) => (v === null ? '—' : `${v.toLocaleString('vi-VN')}%`)

/** Báo cáo công việc (M7): theo người, theo loại việc và kết quả, lịch hẹn (tỉ lệ khách đến), bảng việc đang trễ. */
export default function TaskReport() {
  const [range, setRange] = useState<[Dayjs, Dayjs]>([dayjs().startOf('month'), dayjs()])
  const { data: r, loading, error } = useLoad<Report>('/tasks/report', { from: range[0].format('YYYY-MM-DD'), to: range[1].format('YYYY-MM-DD') })
  const maxDone = Math.max(1, ...(r?.people ?? []).map((p) => p.done))
  return (
    <>
      <PageTitle title="Báo cáo công việc" sub="Số liệu trong phạm vi dữ liệu của bạn; việc đang trễ tính đến hiện tại"
        extra={<DatePicker.RangePicker value={range} format="DD/MM/YYYY" allowClear={false} onChange={(v) => v?.[0] && v[1] && setRange([v[0], v[1]])} />} />
      {error && <Alert type="error" showIcon title={error} style={{ marginBottom: 12 }} />}
      <Row gutter={[16, 16]}>
        <Col xs={12} md={4}><Card size="small" loading={loading && !r}><Statistic title="Việc tạo" value={r?.totals.created ?? 0} /></Card></Col>
        <Col xs={12} md={4}><Card size="small" loading={loading && !r}><Statistic title="Việc xong" value={r?.totals.done ?? 0} /></Card></Col>
        <Col xs={12} md={4}><Card size="small" loading={loading && !r}><Statistic title="Xong đúng hạn" value={pct(r?.totals.onTimeRate ?? null)} /></Card></Col>
        <Col xs={12} md={4}><Card size="small" loading={loading && !r}><Statistic title="Đang trễ" value={r?.totals.overdue ?? 0} /></Card></Col>
        <Col xs={12} md={4}><Card size="small" loading={loading && !r}><Statistic title="Lịch hẹn" value={r?.appointments.total ?? 0} /></Card></Col>
        <Col xs={12} md={4}><Card size="small" loading={loading && !r}><Statistic title="Khách đến" value={pct(r?.appointments.showRate ?? null)} /></Card></Col>
        <Col span={24}>
          <Card size="small" title="Theo người">
            <Table size="small" rowKey={(p) => p.userId ?? 'none'} pagination={false} dataSource={r?.people} className="report-people"
              columns={[
                { key: 'name', title: 'Người làm', dataIndex: 'name' },
                { key: 'done', title: 'Xong', width: 220, render: (_, p: Person) => <Space><span style={{ width: 28, display: 'inline-block' }}>{p.done}</span><div style={{ width: 150 }}><Bar value={p.done} max={maxDone} tip={`${p.name}: ${p.done} việc xong`} /></div></Space> },
                { key: 'onTimeRate', title: 'Đúng hạn', dataIndex: 'onTimeRate', width: 100, render: pct },
                { key: 'open', title: 'Đang mở', dataIndex: 'open', width: 90 },
                { key: 'overdue', title: 'Đang trễ', dataIndex: 'overdue', width: 90, render: (v) => (v ? <Tag color="red">{v}</Tag> : 0) },
                { key: 'avgHours', title: 'Xử lý TB (giờ)', dataIndex: 'avgHours', width: 120, render: (v) => v ?? '—' },
                { key: 'created', title: 'Được giao mới', dataIndex: 'created', width: 120 },
              ]} />
          </Card>
        </Col>
        <Col xs={24} lg={12}>
          <Card size="small" title="Kết quả theo loại việc">
            <Table size="small" rowKey="type" pagination={false} dataSource={r?.types}
              columns={[
                { key: 'type', title: 'Loại', dataIndex: 'type' },
                { key: 'done', title: 'Xong', dataIndex: 'done', width: 70 },
                { key: 'outcomes', title: 'Kết quả', render: (_, t) => Object.entries(t.outcomes).map(([k, v]) => <Tag key={k}>{k}: {v}</Tag>) },
              ]} />
          </Card>
        </Col>
        <Col xs={24} lg={12}>
          <Card size="small" title="Lịch hẹn theo nhân viên">
            <Table size="small" rowKey={(s) => s.staffId ?? 'none'} pagination={false} dataSource={r?.appointments.byStaff}
              columns={[
                { key: 'name', title: 'Nhân viên', dataIndex: 'name' },
                { key: 'total', title: 'Tổng', dataIndex: 'total', width: 70 },
                { key: 'done', title: 'Khách đến', dataIndex: 'done', width: 90 },
                { key: 'noShow', title: 'Không đến', dataIndex: 'noShow', width: 90 },
                { key: 'cancelled', title: 'Hủy', dataIndex: 'cancelled', width: 70 },
              ]} />
          </Card>
        </Col>
        <Col span={24}>
          <Card size="small" title="Việc đang trễ (hạn xử lý)" className="report-overdue">
            <Table size="small" rowKey="id" pagination={false} dataSource={r?.overdue} locale={{ emptyText: 'Không có việc trễ' }}
              columns={[
                { key: 'title', title: 'Việc', dataIndex: 'title', render: (v, t) => <Link to={`/tasks?open=${t.id}`}>{v}</Link> },
                { key: 'type', title: 'Loại', dataIndex: 'type_name', width: 130, render: (v) => v ?? '—' },
                { key: 'due', title: 'Hạn', dataIndex: 'due_at', width: 150, render: (v) => <span style={{ color: 'var(--err)' }}>{dt(v)}</span> },
                { key: 'late', title: 'Trễ', dataIndex: 'due_at', width: 110, render: (v) => { const h = dayjs().diff(dayjs(v), 'hour'); return h >= 24 ? `${Math.floor(h / 24)} ngày` : `${Math.max(1, h)} giờ` } },
                { key: 'priority', title: 'Ưu tiên', dataIndex: 'priority', width: 90, render: (v) => <StatusTag map={TASK_PRIORITY} value={v} /> },
                { key: 'assignee', title: 'Người làm', dataIndex: 'assignee_name', width: 160, render: (v) => v ?? 'Chưa giao' },
                { key: 'contact', title: 'Khách', dataIndex: 'contact_name', width: 160, render: (v) => v ?? '—' },
              ]} />
          </Card>
        </Col>
      </Row>
    </>
  )
}
