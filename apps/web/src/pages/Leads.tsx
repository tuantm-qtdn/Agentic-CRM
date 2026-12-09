import { useState } from 'react'
import { Button, Form, Input, InputNumber, Select, Space, Tag, Tooltip } from 'antd'
import { PlusOutlined } from '@ant-design/icons'
import { Link, useSearchParams } from 'react-router-dom'
import dayjs from 'dayjs'
import { api } from '../api'
import { can, useAuth } from '../auth'
import { message } from '../feedback'
import { dt, LEAD_STATUS, numInputProps, StatusTag, vnd } from '../format'
import { useLoad } from '../useLoad'
import { useRealtime } from '../realtime'
import { ContactSelect, FormDrawer, ListPage, useServerList, type ListColumn } from '../templates'
import { LeadDrawer, LEAD_SOURCES, sourceLabel, TemperatureTag, type SalesPickers } from './sales/LeadDrawer'
import { useCustomListParts } from '../data/customFields'
import { CreateCustomInputs, customForCreate } from '../data/customFields'

type Counts = { open: number; unassigned: number; overdue: number; converted30d: number }

const isOverdue = (r: any) => r.status === 'new' && !r.first_contacted_at && r.first_contact_due_at && dayjs(r.first_contact_due_at).isBefore(dayjs())

/** M3 (LP-01 đến LP-06): lead từ mọi kênh, nhiệt độ và lý do chấm điểm, người phụ trách, hạn liên hệ đầu. */
export default function Leads() {
  const { me } = useAuth()
  const [sp, setSp] = useSearchParams()
  const list = useServerList<any>('/leads', { filters: ['status', 'temperature', 'owner', 'overdue', 'source', 'cf'] })
  const cfx = useCustomListParts<any>('lead', list)
  const counts = useLoad<Counts>('/leads/counts')
  const pickers = useLoad<SalesPickers>('/sales/pickers')
  const [creating, setCreating] = useState(false)
  const openId = sp.get('open')
  const setOpen = (id: string | null) => setSp((prev) => { const n = new URLSearchParams(prev); if (id) n.set('open', id); else n.delete('open'); return n }, { replace: true })
  const refresh = () => { void list.reload(); void counts.reload() }
  useRealtime((e) => { if (e.type.startsWith('sales.lead.')) refresh() })

  const columns: ListColumn<any>[] = [
    { key: 'full_name', title: 'Khách hàng', dataIndex: 'full_name', width: 220, sortable: true, render: (v, r: any) => <>
      <Link to={`/contacts/${r.contact_id}`}>{v}</Link>
      {r.inquiry_count > 1 && <Tooltip title={`Khách hỏi ${r.inquiry_count} lần, gần nhất ${dt(r.last_inquiry_at)}`}><Tag color="purple" style={{ marginLeft: 6 }}>Hỏi {r.inquiry_count} lần</Tag></Tooltip>}
      {r.phone && <div style={{ fontSize: 12, color: 'var(--muted)' }}>{r.phone}</div>}
    </> },
    { key: 'score', title: 'Nhiệt độ', dataIndex: 'score', width: 120, sortable: true, render: (v, r: any) => <TemperatureTag temperature={r.temperature} score={v} reason={r.score_reason} /> },
    { key: 'need', title: 'Nhu cầu', dataIndex: 'need', width: 200, ellipsis: true, render: (v) => <div className="lead-need" title={v || undefined}>{v || '—'}</div> },
    { key: 'estimated_value_vnd', title: 'Giá trị dự kiến', dataIndex: 'estimated_value_vnd', width: 140, align: 'right', render: (v) => v == null ? '—' : vnd(v) },
    { key: 'source', title: 'Nguồn', dataIndex: 'source', width: 120, render: sourceLabel },
    { key: 'owner_name', title: 'Phụ trách', dataIndex: 'owner_name', width: 150, render: (v) => v || <Tag color="warning">Chưa giao</Tag> },
    { key: 'first_contact_due_at', title: 'Hạn liên hệ', dataIndex: 'first_contact_due_at', width: 140, sortable: true, render: (v, r: any) =>
      r.first_contacted_at ? <span style={{ color: 'var(--muted)' }}>Đã liên hệ</span>
        : !v || r.status !== 'new' ? '—'
        : <span style={{ color: isOverdue(r) ? 'var(--ant-color-error, #d4380d)' : undefined, fontWeight: isOverdue(r) ? 600 : undefined }}>{isOverdue(r) ? 'Quá hạn ' : ''}{dt(v)}</span> },
    { key: 'status', title: 'Trạng thái', dataIndex: 'status', width: 130, render: (v) => <StatusTag map={LEAD_STATUS} value={v} /> },
    { key: 'created_at', title: 'Ngày tạo', dataIndex: 'created_at', width: 140, sortable: true, render: dt },
  ]

  const chip = (label: string, value: number | undefined, patch: Record<string, string | undefined>, active: boolean) => (
    <Button size="small" type={active ? 'primary' : 'default'} onClick={() => list.set(active ? Object.fromEntries(Object.keys(patch).map((k) => [k, undefined])) : patch)}>
      {label}: <b style={{ marginLeft: 4 }}>{value ?? '…'}</b>
    </Button>
  )
  const p = list.params
  return (
    <>
      <ListPage title="Lead" sub="Khách tiềm năng từ mọi kênh: chấm điểm nêu lý do, tự giao người phụ trách, nhắc khi quá hạn liên hệ" gridKey="leads" horizontalScroll list={list} columns={[...columns, ...cfx.columns]}
        searchPlaceholder="Tên hoặc SĐT khách" onRowClick={(r) => setOpen(r.id)}
        above={<Space wrap style={{ marginBottom: 12 }} className="lead-counts">
        {chip('Đang mở', counts.data?.open, { status: 'open' }, p.status === 'open' && !p.owner && !p.overdue)}
        {chip('Chưa giao', counts.data?.unassigned, { status: 'new', owner: 'none' }, p.owner === 'none')}
        {chip('Quá hạn liên hệ', counts.data?.overdue, { overdue: 'true' }, p.overdue === 'true')}
        {chip('Đã chuyển 30 ngày', counts.data?.converted30d, { status: 'converted' }, p.status === 'converted')}
      </Space>}
        filters={<>
          {cfx.filter}
          <Select allowClear placeholder="Trạng thái" style={{ width: 150 }} value={p.status}
            options={[{ value: 'open', label: 'Đang mở' }, ...Object.entries(LEAD_STATUS).map(([value, [label]]) => ({ value, label }))]}
            onChange={(status) => list.set({ status })} />
          <Select allowClear placeholder="Nhiệt độ" style={{ width: 120 }} value={p.temperature}
            options={[{ value: 'hot', label: 'Nóng' }, { value: 'warm', label: 'Ấm' }, { value: 'cold', label: 'Lạnh' }]} onChange={(temperature) => list.set({ temperature })} />
          <Select allowClear placeholder="Phụ trách" style={{ width: 170 }} value={p.owner} showSearch optionFilterProp="label"
            options={[{ value: 'me', label: 'Của tôi' }, { value: 'none', label: 'Chưa giao' }, ...(pickers.data?.users ?? []).map((u) => ({ value: u.id, label: u.full_name }))]}
            onChange={(owner) => list.set({ owner })} />
        </>}
        actions={can(me, 'lead:write') && <Button type="primary" icon={<PlusOutlined />} onClick={() => setCreating(true)}>Thêm lead</Button>} />
      <FormDrawer title="Thêm lead" open={creating} onClose={() => setCreating(false)} initialValues={{ source: 'manual' }}
        onSubmit={async (v: any) => {
          const r = (await api.post('/leads', { ...v, ownerId: v.ownerId || undefined, need: v.need || undefined, estimatedValueVnd: v.estimatedValueVnd ?? undefined, custom: customForCreate(v.custom) })).data
          message.success(r.merged === 'open' ? 'Khách đang có lead mở, đã gộp vào lead đó' : r.merged === 'reopened' ? 'Đã mở lại lead cũ của khách' : 'Đã thêm lead')
          refresh(); setOpen(r.lead.id)
        }}>
        <Form.Item name="contactId" label="Khách hàng" rules={[{ required: true, message: 'Chọn khách hàng' }]}><ContactSelect /></Form.Item>
        <Form.Item name="source" label="Nguồn" rules={[{ required: true, message: 'Chọn nguồn' }]}>
          <Select showSearch options={LEAD_SOURCES} />
        </Form.Item>
        <Form.Item name="need" label="Nhu cầu"><Input.TextArea rows={3} maxLength={2000} placeholder="Khách quan tâm sản phẩm gì, số lượng, thời gian cần" /></Form.Item>
        <Form.Item name="estimatedValueVnd" label="Giá trị dự kiến (₫)"><InputNumber min={0} style={{ width: '100%' }} {...numInputProps(0)} /></Form.Item>
        <Form.Item name="ownerId" label="Người phụ trách" extra="Để trống: hệ thống tự giao theo quy tắc của cửa hàng">
          <Select allowClear showSearch optionFilterProp="label" options={(pickers.data?.users ?? []).map((u) => ({ value: u.id, label: u.full_name }))} />
        </Form.Item>
      <CreateCustomInputs entity="lead" />
      </FormDrawer>
      <LeadDrawer id={openId} pickers={pickers.data} onClose={() => setOpen(null)} onChanged={refresh} />
    </>
  )
}
