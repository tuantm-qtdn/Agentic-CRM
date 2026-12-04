import { useState } from 'react'
import { Alert, Button, Card, Col, Descriptions, Drawer, Form, Input, Modal, Popconfirm, Row, Segmented, Space, Statistic, Tag } from 'antd'
import { DownloadOutlined, PlusOutlined } from '@ant-design/icons'
import { Link } from 'react-router-dom'
import { api, call, download } from '../api'
import { CONSENT_CHANNEL } from '../data/contacts'
import { DSR_KIND, DSR_KIND_HINT, DSR_STATUS, DsrCreateDrawer, DueTag, RECEIVED_VIA } from '../data/privacy'
import { dt, num } from '../format'
import { ListPage, useServerList, type ListColumn } from '../templates'
import { useLoad } from '../useLoad'

type Dsr = {
  id: string; code: string; contact_id: string; contact_name: string | null; kind: string; status: string; received_via: string; verification: string
  note: string | null; verified_at: string; due_at: string; completed_at: string | null; result: string | null; created_at: string
  created_by_name: string | null; handled_by_name: string | null
}

/** Yêu cầu của khách về dữ liệu cá nhân (M13-02): xem, sửa, xóa, rút đồng ý, hạn chế; đếm ngược hạn xử lý. */
export default function Privacy() {
  const list = useServerList<Dsr>('/privacy/requests', { filters: ['status', 'urgent'] })
  const summary = useLoad<any>('/privacy/summary')
  const [creating, setCreating] = useState(false)
  const [row, setRow] = useState<Dsr | null>(null)
  const view = list.params.urgent ? 'urgent' : list.params.status ?? 'all'
  const reloadAll = () => { void list.reload(); void summary.reload() }
  const s = summary.data?.requests
  const columns: ListColumn<Dsr>[] = [
    { key: 'code', title: 'Mã phiếu', dataIndex: 'code', width: 150 },
    { key: 'contact', title: 'Khách', render: (_, r) => r.contact_name ? <Link to={`/contacts/${r.contact_id}`} onClick={(e) => e.stopPropagation()}>{r.contact_name}</Link> : '—' },
    { key: 'kind', title: 'Yêu cầu', dataIndex: 'kind', width: 150, render: (k) => DSR_KIND[k] ?? k },
    { key: 'status', title: 'Trạng thái', dataIndex: 'status', width: 120, render: (v) => <Tag color={DSR_STATUS[v]?.[1]}>{DSR_STATUS[v]?.[0] ?? v}</Tag> },
    { key: 'due_at', title: 'Hạn xử lý', dataIndex: 'due_at', width: 150, sortable: true, render: (v, r) => <DueTag due={v} status={r.status} /> },
    { key: 'created_at', title: 'Nhận lúc', dataIndex: 'created_at', width: 150, sortable: true, render: dt },
  ]
  return (
    <>
      {s && (s.overdue > 0 || s.soon > 0) && <Alert type={s.overdue ? 'error' : 'warning'} showIcon style={{ marginBottom: 16 }}
        title={[s.overdue && `${num(s.overdue)} phiếu đã quá hạn`, s.soon && `${num(s.soon)} phiếu còn dưới 3 ngày`].filter(Boolean).join(', ') + '. Luật yêu cầu xử lý đúng hạn.'} />}
      <Row gutter={16} style={{ marginBottom: 16 }}>
        <Col><Card size="small"><Statistic title="Phiếu đang mở" value={s?.open ?? 0} /></Card></Col>
        {(summary.data?.marketingConsents ?? []).map((c: any) => (
          <Col key={c.channel}><Card size="small"><Statistic title={`Đồng ý quảng cáo qua ${CONSENT_CHANNEL[c.channel] ?? c.channel}`} value={num(c.granted)} suffix={<small style={{ color: 'var(--muted)' }}>khách</small>} /></Card></Col>
        ))}
      </Row>
      <ListPage title="Yêu cầu về dữ liệu cá nhân" sub="Khách yêu cầu xem, sửa, xóa dữ liệu hoặc rút đồng ý. Hạn tính từ lúc xác minh danh tính"
        gridKey="privacy-requests" list={list} columns={columns} searchPlaceholder="Tìm mã phiếu, tên khách" onRowClick={setRow}
        actions={<Button type="primary" icon={<PlusOutlined />} onClick={() => setCreating(true)}>Ghi nhận yêu cầu</Button>}
        filters={<Segmented value={view}
          onChange={(v) => list.set({ status: v === 'all' || v === 'urgent' ? undefined : String(v), urgent: v === 'urgent' ? 'true' : undefined })}
          options={[{ value: 'all', label: 'Tất cả' }, { value: 'urgent', label: 'Sắp hết hạn' }, { value: 'open', label: 'Đang mở' }, { value: 'completed', label: 'Đã xong' }, { value: 'rejected', label: 'Từ chối' }]} />} />
      <DsrCreateDrawer open={creating} onClose={() => setCreating(false)} onDone={reloadAll} />
      <DsrDrawer row={row} onClose={() => setRow(null)} onChanged={() => { setRow(null); reloadAll() }} />
    </>
  )
}

/** Chi tiết phiếu và các bước xử lý theo loại yêu cầu. */
function DsrDrawer({ row, onClose, onChanged }: { row: Dsr | null; onClose: () => void; onChanged: () => void }) {
  const [resolve, setResolve] = useState<'complete' | 'reject' | null>(null)
  const [form] = Form.useForm()
  if (!row) return null
  const open = row.status === 'open'
  const anonymize = () => call(api.post(`/privacy/requests/${row.id}/anonymize`), 'Đã ẩn danh hồ sơ và đóng phiếu').then((r) => r && onChanged())
  const submit = async () => {
    const v = await form.validateFields()
    const r = await call(api.post(`/privacy/requests/${row.id}/${resolve}`, v), resolve === 'complete' ? 'Đã đóng phiếu' : 'Đã từ chối phiếu')
    if (r) { setResolve(null); onChanged() }
  }
  return (
    <Drawer open title={`Phiếu ${row.code}`} size={560} onClose={onClose}>
      <Descriptions column={1} size="small" bordered items={[
        { label: 'Khách', children: row.contact_name ? <Link to={`/contacts/${row.contact_id}`}>{row.contact_name}</Link> : '—' },
        { label: 'Yêu cầu', children: DSR_KIND[row.kind] ?? row.kind },
        { label: 'Trạng thái', children: <Tag color={DSR_STATUS[row.status]?.[1]}>{DSR_STATUS[row.status]?.[0]}</Tag> },
        { label: 'Nhận qua', children: RECEIVED_VIA[row.received_via] ?? row.received_via },
        { label: 'Xác minh danh tính', children: row.verification },
        { label: 'Hạn xử lý', children: <DueTag due={row.due_at} status={row.status} /> },
        { label: 'Người tạo', children: `${row.created_by_name ?? 'Hệ thống'} · ${dt(row.created_at)}` },
        ...(row.note ? [{ label: 'Ghi chú', children: row.note }] : []),
        ...(row.completed_at ? [{ label: 'Kết quả', children: <>{row.result}<div style={{ color: 'var(--muted)', fontSize: 12 }}>{row.handled_by_name ?? 'Hệ thống'} · {dt(row.completed_at)}</div></> }] : []),
      ]} />
      {open && <>
        <Alert type="info" showIcon style={{ margin: '16px 0' }} title={DSR_KIND_HINT[row.kind]} />
        <Space wrap>
          {(row.kind === 'access' || row.kind === 'erase') && <Button icon={<DownloadOutlined />} onClick={() => download(`/privacy/requests/${row.id}/export`, {}, `du-lieu-khach-${row.code}.json`)}>Tải dữ liệu của khách</Button>}
          {row.kind === 'erase' && <Popconfirm title="Ẩn danh hồ sơ này?" okText="Ẩn danh" okButtonProps={{ danger: true }} cancelText="Hủy"
            description={<div style={{ maxWidth: 320 }}>Tên, SĐT, email, địa chỉ, nội dung tin nhắn và tệp đính kèm bị xóa vĩnh viễn. Đơn hàng giữ lại cho kế toán. Không khôi phục được.</div>}
            onConfirm={anonymize}><Button danger type="primary">Ẩn danh hồ sơ</Button></Popconfirm>}
          {row.kind !== 'erase' && <Button type="primary" onClick={() => { form.resetFields(); setResolve('complete') }}>Hoàn tất</Button>}
          <Button onClick={() => { form.resetFields(); setResolve('reject') }}>Từ chối</Button>
        </Space>
      </>}
      <Modal open={!!resolve} title={resolve === 'complete' ? 'Hoàn tất phiếu' : 'Từ chối phiếu'} okText={resolve === 'complete' ? 'Hoàn tất' : 'Từ chối'}
        cancelText="Hủy" onOk={submit} onCancel={() => setResolve(null)} destroyOnHidden>
        <Form form={form} layout="vertical">
          <Form.Item name="result" label={resolve === 'complete' ? 'Đã làm gì' : 'Lý do từ chối'} rules={[{ required: true, min: 3, message: 'Ghi kết quả xử lý' }]}
            extra={resolve === 'complete' ? 'Ví dụ: đã gửi tệp dữ liệu qua email khách lúc 15:00' : 'Ví dụ: không xác minh được danh tính người yêu cầu'}>
            <Input.TextArea rows={3} maxLength={1000} />
          </Form.Item>
        </Form>
      </Modal>
    </Drawer>
  )
}
