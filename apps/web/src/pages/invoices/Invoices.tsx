import { useState } from 'react'
import { Alert, Button, DatePicker, Form, Input, Modal, Radio, Select, Space, Switch, Table, Tabs, Tag } from 'antd'
import { DownloadOutlined, SettingOutlined } from '@ant-design/icons'
import { Link, useSearchParams } from 'react-router-dom'
import dayjs from 'dayjs'
import { api, call, download } from '../../api'
import { can, useAuth } from '../../auth'
import { dt, StatusTag, vnd } from '../../format'
import { useLoad } from '../../useLoad'
import { useRealtime } from '../../realtime'
import { ListPage, useServerList, type ListColumn } from '../../templates'
import { INVOICE_KIND, INVOICE_STATUS, InvoiceDrawer } from './InvoiceDrawer'

/** Cài đặt hoá đơn: bật, cách xuất, mẫu số, ký hiệu, người bán. Nhà cung cấp (VNPT Invoice) nhập ở trang Kết nối. */
function SettingsModal({ open, onClose, onSaved }: { open: boolean; onClose: () => void; onSaved: () => void }) {
  const { data } = useLoad<any>(open ? '/invoices/settings' : null)
  const [form] = Form.useForm()
  const [busy, setBusy] = useState(false)
  const save = async () => {
    let v: any
    try { v = await form.validateFields() } catch { return }
    setBusy(true)
    try { if (await call(api.put('/invoices/settings', { ...data?.settings, ...v }), 'Đã lưu cài đặt hoá đơn')) { onSaved(); onClose() } } finally { setBusy(false) }
  }
  return (
    <Modal open={open} title="Cài đặt hoá đơn điện tử" okText="Lưu" cancelText="Đóng" onOk={save} onCancel={onClose} confirmLoading={busy} destroyOnHidden width={560}>
      {data && <>
        <Alert type={data.mock ? 'warning' : 'success'} showIcon style={{ marginBottom: 12 }}
          title={data.mock ? 'Đang dùng hoá đơn giả lập: số hoá đơn chỉ để thử, không gửi cơ quan thuế.' : `Nhà cung cấp: ${data.providerName}`}
          description={data.mock ? <>Nhập tài khoản VNPT Invoice ở <Link to="/integrations">trang Kết nối</Link> để phát hành thật.</> : undefined} />
        <Form form={form} layout="vertical" initialValues={data.settings} className="invoice-settings">
          <Form.Item name="enabled" label="Dùng hoá đơn điện tử" valuePropName="checked"><Switch /></Form.Item>
          <Form.Item name="mode" label="Khi đơn thu đủ tiền">
            <Radio.Group options={[{ value: 'draft', label: 'Tạo nháp, kế toán bấm phát hành (khuyên dùng)' }, { value: 'auto', label: 'Tự phát hành' }]} />
          </Form.Item>
          <Space.Compact block>
            <Form.Item name="templateCode" label="Mẫu số" style={{ width: '40%' }}><Input maxLength={20} placeholder="1" /></Form.Item>
            <Form.Item name="series" label="Ký hiệu" style={{ width: '60%' }}><Input maxLength={20} placeholder="C26TAA" /></Form.Item>
          </Space.Compact>
          <Form.Item name="sellerName" label="Tên người bán" extra="Bỏ trống: tên cửa hàng"><Input maxLength={200} /></Form.Item>
          <Form.Item name="sellerTaxCode" label="Mã số thuế người bán" extra="Bỏ trống: mã số thuế ở cài đặt bán hàng"><Input maxLength={14} /></Form.Item>
          <Form.Item name="sellerAddress" label="Địa chỉ người bán"><Input maxLength={300} /></Form.Item>
        </Form>
      </>}
    </Modal>
  )
}

/** M12a: hoá đơn điện tử; mục "Đơn đã thu đủ chưa xuất hoá đơn" cho kế toán. */
export default function Invoices() {
  const { me } = useAuth()
  const [sp, setSp] = useSearchParams()
  const tab = sp.get('tab') ?? 'all'
  const list = useServerList<any>('/invoices', { filters: ['status', 'kind', 'month', 'branchId'] })
  const p = list.params
  const stats = useLoad<any>('/invoices/stats', p.month ? { month: p.month } : undefined)
  const settings = useLoad<any>('/invoices/settings')
  const missing = useLoad<any>(tab === 'missing' ? '/invoices/missing' : null, { pageSize: 100 })
  const [setup, setSetup] = useState(false)
  const openId = sp.get('open')
  const setParam = (k: string, v: string | null) => setSp((prev) => { const n = new URLSearchParams(prev); if (v) n.set(k, v); else n.delete(k); return n }, { replace: true })
  const refresh = () => { void list.reload(); void stats.reload(); void missing.reload() }
  useRealtime((e) => { if (e.type.startsWith('invoice.') || e.type.startsWith('payment.')) refresh() })
  const issue = can(me, 'invoice:issue')
  const s = stats.data?.byStatus ?? {}

  const columns: ListColumn<any>[] = [
    { key: 'invoice_no', title: 'Số hoá đơn', dataIndex: 'invoice_no', width: 130, sortable: true, render: (v, r: any) => <>{v ?? <span style={{ color: 'var(--muted)' }}>(nháp)</span>}{r.series && <div style={{ fontSize: 12, color: 'var(--muted)' }}>{r.template_code} · {r.series}</div>}</> },
    { key: 'kind', title: 'Loại', dataIndex: 'kind', width: 130, render: (v) => (v === 'original' ? INVOICE_KIND[v] : <Tag color="orange">{INVOICE_KIND[v]}</Tag>) },
    { key: 'status', title: 'Trạng thái', dataIndex: 'status', width: 140, render: (v) => <StatusTag map={INVOICE_STATUS} value={v} /> },
    { key: 'order_code', title: 'Đơn', dataIndex: 'order_code', width: 150 },
    { key: 'buyer', title: 'Người mua', dataIndex: 'buyer', render: (b: any, r: any) => <>{b?.companyName ?? b?.name ?? r.contact_name}{b?.taxCode && <div style={{ fontSize: 12, color: 'var(--muted)' }}>MST {b.taxCode}</div>}</> },
    { key: 'total_vnd', title: 'Tổng tiền', dataIndex: 'total_vnd', align: 'right', width: 140, sortable: true, render: (v) => vnd(v) },
    { key: 'branch_name', title: 'Chi nhánh', dataIndex: 'branch_name', width: 130 },
    { key: 'issued_at', title: 'Ngày phát hành', dataIndex: 'issued_at', width: 150, sortable: true, render: (v) => dt(v) },
  ]
  const chip = (label: string, status: string) => (
    <Button size="small" type={p.status === status ? 'primary' : 'default'} onClick={() => list.set({ status: p.status === status ? undefined : status })}>
      {label}: <b style={{ marginLeft: 4 }}>{s[status]?.count ?? 0}</b>
    </Button>
  )
  const off = settings.data && !settings.data.settings.enabled
  const above = <>
    {off && <Alert type="info" showIcon style={{ marginBottom: 12 }} title="Cửa hàng chưa bật hoá đơn điện tử: đơn thu đủ chưa tự tạo nháp."
      action={can(me, 'settings:manage') && <Button size="small" onClick={() => setSetup(true)}>Bật</Button>} />}
    {settings.data?.mock && !off && <Alert type="warning" showIcon style={{ marginBottom: 12 }} className="invoice-mock" title="Đang dùng hoá đơn giả lập: số hoá đơn chỉ để thử, không gửi cơ quan thuế." />}
    <Tabs activeKey={tab} onChange={(k) => setParam('tab', k === 'all' ? null : k)} items={[
      { key: 'all', label: 'Hoá đơn' },
      { key: 'missing', label: <>Đơn thu đủ chưa có hoá đơn <Tag style={{ marginLeft: 4 }}>{stats.data?.paidWithoutInvoice ?? '…'}</Tag></> },
    ]} />
    {tab === 'all' && <Space wrap style={{ marginBottom: 12 }} className="invoice-counts">
      {chip('Nháp', 'draft')}{chip('Lỗi', 'failed')}{chip('Đã phát hành', 'issued')}{chip('Đã điều chỉnh', 'adjusted')}
    </Space>}
  </>

  return (
    <>
      {tab === 'missing' ? <>
        <div className="page-head"><h2>Hoá đơn điện tử</h2></div>
        {above}
        <Table size="small" rowKey="id" loading={missing.loading} dataSource={missing.data?.items} className="invoice-missing" pagination={false} columns={[
          { title: 'Đơn', dataIndex: 'code', render: (v, r: any) => <Link to={`/orders?open=${r.id}`}>{v}</Link> },
          { title: 'Khách', dataIndex: 'contact_name' },
          { title: 'Tổng tiền', dataIndex: 'total_vnd', align: 'right', render: (v) => vnd(v) },
          { title: 'Ngày tạo', dataIndex: 'created_at', render: (v) => dt(v) },
          ...(issue ? [{ title: '', key: 'a', width: 150, render: (_: unknown, r: any) => <Button size="small" onClick={async () => {
            const inv = await call(api.post(`/orders/${r.id}/invoice`, {}), 'Đã tạo nháp hoá đơn')
            if (inv) { refresh(); setParam('open', inv.id) }
          }}>Tạo nháp</Button> }] : []),
        ]} />
      </> : <ListPage title="Hoá đơn điện tử" sub="Dòng hàng, giá, thuế lấy từ đơn trong hệ thống. CRM gửi sang nhà cung cấp hoá đơn để ký số và cấp mã." gridKey="invoices" list={list} columns={columns}
        searchPlaceholder="Số hoá đơn, mã đơn, người mua, mã số thuế" onRowClick={(r) => setParam('open', r.id)} above={above}
        filters={<>
          <Select allowClear placeholder="Trạng thái" style={{ width: 150 }} value={p.status} options={Object.entries(INVOICE_STATUS).map(([value, [label]]) => ({ value, label }))} onChange={(status) => list.set({ status })} />
          <Select allowClear placeholder="Loại" style={{ width: 150 }} value={p.kind} options={Object.entries(INVOICE_KIND).map(([value, label]) => ({ value, label }))} onChange={(kind) => list.set({ kind })} />
          <DatePicker picker="month" format="MM/YYYY" placeholder="Tháng" value={p.month ? dayjs(`${p.month}-01`) : null} onChange={(d) => list.set({ month: d ? d.format('YYYY-MM') : undefined })} />
        </>}
        actions={<Space>
          <Button icon={<DownloadOutlined />} onClick={() => download('/invoices/export.xlsx', p, 'hoa-don.xlsx')}>Xuất Excel</Button>
          {can(me, 'settings:manage') && <Button icon={<SettingOutlined />} onClick={() => setSetup(true)}>Cài đặt</Button>}
        </Space>} />}
      <SettingsModal open={setup} onClose={() => setSetup(false)} onSaved={() => { void settings.reload(); refresh() }} />
      <InvoiceDrawer id={openId} onClose={() => setParam('open', null)} onChanged={refresh} />
    </>
  )
}
