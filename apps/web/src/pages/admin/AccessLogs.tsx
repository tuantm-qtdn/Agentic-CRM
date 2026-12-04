import { DatePicker, Select, Tag } from 'antd'
import dayjs from 'dayjs'
import { Link } from 'react-router-dom'
import { dt } from '../../format'
import { ListPage, useServerList, type ListColumn } from '../../templates'
import { useLoad } from '../../useLoad'

const ACTION: Record<string, [string, string]> = { view: ['Xem hồ sơ', 'default'], export: ['Xuất dữ liệu', 'orange'], download: ['Tải tệp', 'blue'] }

/** Diễn giải chi tiết một lần truy cập (xuất danh sách, tải tệp, xuất theo phiếu yêu cầu). */
function detailText(r: any) {
  const x = r.detail ?? {}
  if (x.kind === 'dsr') return 'Tải dữ liệu theo phiếu yêu cầu của khách'
  if (x.rows != null) return `Xuất ${x.rows} dòng${x.entity ? ` (${x.entity})` : ''}`
  if (x.fileName) return x.fileName
  return ''
}

/** Nhật ký truy cập dữ liệu cá nhân (M13-04): ai xem, xuất, tải dữ liệu khách nào, lúc nào. Chỉ xem. */
export default function AccessLogs() {
  const list = useServerList<any>('/privacy/access-logs', { filters: ['action', 'userId', 'from', 'to'] })
  const users = useLoad<any[]>('/admin/users')
  const columns: ListColumn<any>[] = [
    { key: 'at', title: 'Thời điểm', dataIndex: 'at', width: 160, sortable: true, render: dt },
    { key: 'user', title: 'Người truy cập', dataIndex: 'user_name', width: 180, render: (v) => v ?? '—' },
    { key: 'action', title: 'Hành động', dataIndex: 'action', width: 140, render: (a) => <Tag color={ACTION[a]?.[1]}>{ACTION[a]?.[0] ?? a}</Tag> },
    { key: 'contact', title: 'Khách', render: (_, r) => r.contact_id ? <Link to={`/contacts/${r.contact_id}`}>{r.contact_name ?? 'Hồ sơ'}</Link> : 'Nhiều khách' },
    { key: 'detail', title: 'Chi tiết', ellipsis: true, render: (_, r) => detailText(r) },
  ]
  const range = list.params.from ? [dayjs(list.params.from), list.params.to ? dayjs(list.params.to) : null] : null
  return (
    <ListPage title="Nhật ký truy cập dữ liệu cá nhân" sub="Mỗi lần xem hồ sơ, xuất danh sách hay tải tệp của khách đều được ghi lại, không sửa hay xóa được"
      gridKey="access-logs" list={list} columns={columns}
      filters={<>
        <Select allowClear placeholder="Hành động" style={{ width: 150 }} value={list.params.action} onChange={(action) => list.set({ action })}
          options={Object.entries(ACTION).map(([value, [label]]) => ({ value, label }))} />
        <Select allowClear showSearch={{ optionFilterProp: 'label' }} placeholder="Người truy cập" style={{ width: 180 }} value={list.params.userId} onChange={(userId) => list.set({ userId })}
          options={users.data?.map((u) => ({ value: u.id, label: u.full_name }))} />
        <DatePicker.RangePicker format="DD/MM/YYYY" value={range as any}
          onChange={(v) => list.set({ from: v?.[0]?.format('YYYY-MM-DD'), to: v?.[1]?.format('YYYY-MM-DD') })} />
      </>} />
  )
}
