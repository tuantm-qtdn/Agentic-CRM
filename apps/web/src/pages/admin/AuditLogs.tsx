import { useState } from 'react'
import { DatePicker, Select } from 'antd'
import dayjs from 'dayjs'
import { ACTION_LABEL, actorLabel, AuditDrawer, changeSummary, ENTITY_LABEL } from '../../data/audit'
import { dt } from '../../format'
import { ListPage, useServerList, type ListColumn } from '../../templates'
import { useLoad } from '../../useLoad'

/** Nhật ký thao tác của cửa hàng: ai làm gì, lúc nào, thay đổi gì. Chỉ xem, không sửa/xóa được. */
export default function AuditLogs() {
  const list = useServerList<any>('/admin/audit-logs', { filters: ['entity', 'action', 'actorId', 'from', 'to'] })
  const users = useLoad<any[]>('/admin/users')
  const [row, setRow] = useState<any>(null)
  const columns: ListColumn<any>[] = [
    { key: 'at', title: 'Thời điểm', dataIndex: 'at', width: 160, sortable: true, render: dt },
    { key: 'actor', title: 'Người làm', width: 180, render: (_, r) => actorLabel(r) },
    { key: 'action', title: 'Hành động', dataIndex: 'action', width: 200, render: (a) => ACTION_LABEL[a] ?? a },
    { key: 'entity', title: 'Đối tượng', dataIndex: 'entity', width: 140, render: (e) => ENTITY_LABEL[e] ?? e },
    { key: 'changes', title: 'Thay đổi', ellipsis: true, render: (_, r) => changeSummary(r) },
  ]
  const range = list.params.from ? [dayjs(list.params.from), list.params.to ? dayjs(list.params.to) : null] : null
  return (
    <>
      <ListPage title="Nhật ký thao tác" sub="Ghi lại mọi thay đổi quan trọng; bấm một dòng để xem trước và sau" gridKey="audit-logs" list={list} columns={columns} onRowClick={setRow}
        filters={<>
          <Select allowClear placeholder="Đối tượng" style={{ width: 150 }} value={list.params.entity} onChange={(entity) => list.set({ entity })}
            options={['contacts', 'users', 'roles', 'branches', 'custom_field_defs', 'contact', 'agent_configs', 'approval_requests'].map((v) => ({ value: v, label: v === 'contact' ? 'Tệp của khách' : ENTITY_LABEL[v] }))} />
          <Select allowClear showSearch={{ optionFilterProp: 'label' }} placeholder="Hành động" style={{ width: 190 }} value={list.params.action} onChange={(action) => list.set({ action })}
            options={Object.entries(ACTION_LABEL).map(([value, label]) => ({ value, label }))} />
          <Select allowClear showSearch={{ optionFilterProp: 'label' }} placeholder="Người làm" style={{ width: 170 }} value={list.params.actorId} onChange={(actorId) => list.set({ actorId })}
            options={users.data?.map((u) => ({ value: u.id, label: u.full_name }))} />
          <DatePicker.RangePicker format="DD/MM/YYYY" value={range as any}
            onChange={(v) => list.set({ from: v?.[0]?.startOf('day').toISOString(), to: v?.[1]?.endOf('day').toISOString() })} />
        </>} />
      <AuditDrawer row={row} onClose={() => setRow(null)} />
    </>
  )
}
