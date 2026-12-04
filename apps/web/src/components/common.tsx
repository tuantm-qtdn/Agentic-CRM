import { useEffect, useState, type ReactNode } from 'react'
import { Alert, Button, Card, DatePicker, Select, Space, Statistic, Tag, Typography } from 'antd'
import dayjs from 'dayjs'
import { Delta, num } from '../format'

export type Period = { mode: string; value?: string; date_to?: string }

/** Bộ lọc thời gian dùng chung — giữ lựa chọn khi chuyển màn hình (PRD-UX-01/02) */
export function usePeriod(): [Period, (p: Period) => void] {
  const [p, setP] = useState<Period>(() => {
    try { return JSON.parse(sessionStorage.getItem('crm_period') || '') } catch { return { mode: 'MONTH' } }
  })
  useEffect(() => { sessionStorage.setItem('crm_period', JSON.stringify(p)) }, [p])
  return [p, setP]
}

export function PeriodFilter({ value, onChange }: { value: Period; onChange: (p: Period) => void }) {
  const mode = value.mode || 'MONTH'
  return (
    <Space wrap>
      <Select value={mode} style={{ width: 120 }} onChange={(m) => onChange({ mode: m })}
        options={[{ value: 'DAY', label: 'Ngày' }, { value: 'MONTH', label: 'Tháng' }, { value: 'YEAR', label: 'Năm' },
          { value: 'RANGE', label: 'Khoảng tùy chọn' }]} />
      {mode === 'DAY' && <DatePicker format="DD/MM/YYYY" value={value.value ? dayjs(value.value) : null}
        onChange={(v) => onChange({ mode, value: v?.format('YYYY-MM-DD') })} placeholder="Ngày chốt gần nhất" style={{ width: 170 }} />}
      {mode === 'MONTH' && <DatePicker picker="month" format="MM/YYYY" value={value.value ? dayjs(value.value + '-01') : null}
        onChange={(v) => onChange({ mode, value: v?.format('YYYY-MM') })} placeholder="Tháng gần nhất" style={{ width: 150 }} />}
      {mode === 'YEAR' && <DatePicker picker="year" value={value.value ? dayjs(value.value + '-01-01') : null}
        onChange={(v) => onChange({ mode, value: v?.format('YYYY') })} placeholder="Năm hiện tại" style={{ width: 140 }} />}
      {mode === 'RANGE' && <DatePicker.RangePicker format="DD/MM/YYYY"
        value={value.value ? [dayjs(value.value), value.date_to ? dayjs(value.date_to) : null] as any : null}
        onChange={(v) => onChange({ mode, value: v?.[0]?.format('YYYY-MM-DD'), date_to: v?.[1]?.format('YYYY-MM-DD') })} />}
      {(value.value || value.mode !== 'MONTH') && <Button size="small" onClick={() => onChange({ mode: 'MONTH' })}>Xóa bộ lọc</Button>}
    </Space>
  )
}

export function PeriodInfo({ period }: { period?: any }) {
  if (!period) return null
  const c = period.current
  return (
    <Space orientation="vertical" size={2} style={{ width: '100%' }}>
      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
        Kỳ: <b>{c.label}</b> ({dayjs(c.from).format('DD/MM/YYYY')} – {dayjs(c.to).format('DD/MM/YYYY')}, {c.days} ngày) ·
        Ngày dữ liệu chốt: <b>{dayjs(period.data_cutoff).format('DD/MM/YYYY')}</b> ·
        So sánh: {period.comparisons.map((x: any) => `${x.label} ${dayjs(x.from).format('DD/MM/YY')}–${dayjs(x.to).format('DD/MM/YY')}`).join('; ')}
        {period.partial && <Tag color="warning" style={{ marginLeft: 8 }}>Kỳ hiện tại chưa đủ</Tag>}
      </Typography.Text>
      {period.warnings?.length > 0 && <Typography.Text type="warning" style={{ fontSize: 12 }}>{period.warnings.join(' · ')}</Typography.Text>}
    </Space>
  )
}

export function Kpi({ title, value, suffix, comps, labels, footer, goodWhenUp = true, isMoney = false, onClick, extra }: {
  title: ReactNode; value: any; suffix?: string; comps?: Record<string, any>; labels?: Record<string, string>
  footer?: ReactNode; goodWhenUp?: boolean; isMoney?: boolean; onClick?: () => void; extra?: ReactNode
}) {
  return (
    <Card size="small" hoverable={!!onClick} onClick={onClick} style={{ height: '100%' }}>
      <Statistic title={<span>{title} {extra}</span>} value={value === null || value === undefined ? '—' : num(value, isMoney ? 0 : 2)}
        suffix={value === null || value === undefined ? undefined : suffix} />
      {comps && Object.entries(comps).map(([k, c]) => (
        <div key={k}><Typography.Text type="secondary" style={{ fontSize: 12 }}>{labels?.[k] || k}: </Typography.Text>
          <Delta c={c} goodWhenUp={goodWhenUp} money={isMoney} /></div>
      ))}
      {footer && <div style={{ marginTop: 4, fontSize: 12 }}>{footer}</div>}
    </Card>
  )
}

export function PageTitle({ title, extra, sub }: { title: ReactNode; extra?: ReactNode; sub?: ReactNode }) {
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 18, gap: 16, flexWrap: 'wrap' }}>
      <div>
        <Typography.Title level={3} className="page-title" style={{ margin: 0 }}>{title}</Typography.Title>
        {sub && <div style={{ color: 'var(--muted)', marginTop: 4, fontSize: 13 }}>{sub}</div>}
      </div>
      <Space wrap>{extra}</Space>
    </div>
  )
}

export function NoAccess({ text }: { text?: string }) {
  return <Alert type="info" showIcon title={text || 'Bạn chưa được cấp quyền xem nội dung này.'} />
}
