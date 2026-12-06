import { useState } from 'react'
import { AutoComplete, Button, Descriptions, Drawer, Form, Input, InputNumber, Modal, Select, Space, Spin, Switch, Table, Tabs, Tag, Alert } from 'antd'
import { Link } from 'react-router-dom'
import { api, call } from '../../api'
import { can, useAuth } from '../../auth'
import { dt, num, numInputProps, vnd } from '../../format'
import { useLoad } from '../../useLoad'
import { UnitHoldPanel } from './UnitHold'
import { CustomFieldsCard } from '../../data/customFields'
import { PlacementFields } from '../projects/shared'

export type Category = { id: string; name: string; position: number; active: boolean; product_count: number }

export const UNITS = ['cái', 'chiếc', 'bộ', 'hộp', 'chai', 'gói', 'thùng', 'kg', 'mét', 'lần', 'giờ', 'tháng'].map((value) => ({ value }))
export const VAT_OPTIONS = [0, 5, 8, 10].map((v) => ({ value: v, label: v === 0 ? '0% (không chịu hoặc 0%)' : `${v}%` }))

export const MOVEMENT_KIND: Record<string, [string, string]> = {
  opening: ['Tồn đầu', 'default'], receive: ['Nhập kho', 'green'], adjust: ['Kiểm kho', 'orange'], reserve: ['Giữ cho đơn', 'blue'],
  release: ['Nhả hàng giữ', 'default'], ship: ['Xuất giao', 'purple'], return: ['Hàng về kho', 'cyan'],
}

/** Nhãn tồn có thể bán: còn hàng, sắp hết, hết hàng, không quản tồn. */
export function StockStateTag({ state, available }: { state: string; available?: number }) {
  if (state === 'untracked') return <Tag>Không quản tồn</Tag>
  if (state === 'out') return <Tag color="error">Hết hàng{available && available < 0 ? ` (${num(available)})` : ''}</Tag>
  if (state === 'low') return <Tag color="warning">Sắp hết · {num(available)}</Tag>
  return <span>{num(available)}</span>
}

/** Các ô nhập sản phẩm, dùng cho thêm mới và sửa. */
export function ProductFields({ categories, showCost }: { categories: Category[]; showCost: boolean }) {
  return <>
    <Space.Compact block>
      <Form.Item name="sku" label="Mã SKU" style={{ width: '40%' }} rules={[{ required: true, message: 'Nhập mã SKU' }, { pattern: /^\S+$/, message: 'Không có dấu cách' }]}>
        <Input maxLength={60} placeholder="VD: KCN-02" />
      </Form.Item>
      <Form.Item name="unit" label="Đơn vị" style={{ width: '25%' }} rules={[{ required: true, message: 'Nhập đơn vị' }]}>
        <AutoComplete options={UNITS} maxLength={20} />
      </Form.Item>
      <Form.Item name="categoryId" label="Danh mục" style={{ width: '35%' }}>
        <Select allowClear showSearch optionFilterProp="label" options={categories.filter((c) => c.active).map((c) => ({ value: c.id, label: c.name }))} />
      </Form.Item>
    </Space.Compact>
    <Form.Item name="name" label="Tên sản phẩm" rules={[{ required: true, message: 'Nhập tên sản phẩm' }]}><Input maxLength={200} /></Form.Item>
    <Space.Compact block>
      <Form.Item name="priceVnd" label="Giá bán (₫)" style={{ width: showCost ? '38%' : '60%' }} rules={[{ required: true, message: 'Nhập giá bán' }]}>
        <InputNumber min={0} style={{ width: '100%' }} {...numInputProps(0)} />
      </Form.Item>
      {showCost && <Form.Item name="costVnd" label="Giá vốn (₫)" style={{ width: '32%' }} tooltip="Chỉ người quản lý sản phẩm thấy">
        <InputNumber min={0} style={{ width: '100%' }} {...numInputProps(0)} />
      </Form.Item>}
      <Form.Item name="vatRate" label="Thuế VAT" style={{ width: showCost ? '30%' : '40%' }}><Select options={VAT_OPTIONS} /></Form.Item>
    </Space.Compact>
    <Space size={32}>
      <Form.Item name="trackStock" label="Quản lý tồn kho" valuePropName="checked" tooltip="Tắt cho dịch vụ, công lắp đặt: không cần nhập kho, luôn bán được"><Switch /></Form.Item>
      <Form.Item name="active" label="Đang bán" valuePropName="checked" tooltip="Ngừng bán thì không hiện khi tạo đơn và AI không tư vấn"><Switch /></Form.Item>
    </Space>
    <Form.Item name="imageUrl" label="Ảnh (đường dẫn)" rules={[{ type: 'url', message: 'Đường dẫn http(s)' }]}><Input maxLength={1000} placeholder="https://..." /></Form.Item>
    <Form.Item name="description" label="Mô tả" extra="AI dùng mô tả này để tư vấn khách"><Input.TextArea rows={3} maxLength={5000} /></Form.Item>
  </>
}

type Mode = null | 'edit' | 'receive' | 'adjust'

/** Chi tiết sản phẩm: thông tin, tồn theo chi nhánh, lịch sử nhập xuất; nhập kho và kiểm kho. */
export function ProductDrawer({ id, categories, onClose, onChanged }: { id: string | null; categories: Category[]; onClose: () => void; onChanged: () => void }) {
  const { me } = useAuth()
  const manage = can(me, 'product:manage')
  const { data: p, loading, error, reload } = useLoad<any>(id ? `/products/${id}` : null)
  const [page, setPage] = useState(1)
  const moves = useLoad<any>(id ? `/products/${id}/movements` : null, { page, pageSize: 20 })
  const [mode, setMode] = useState<Mode>(null)
  const [busy, setBusy] = useState(false)
  const [form] = Form.useForm()
  const [init, setInit] = useState<Record<string, unknown>>({})

  const open = (m: Mode, values: Record<string, unknown> = {}) => { setInit(values); setMode(m) }
  const done = () => { setMode(null); void reload(); void moves.reload(); onChanged() }
  const submit = async () => {
    let v: any
    try { v = await form.validateFields() } catch { return }
    setBusy(true)
    try {
      const ok = mode === 'edit'
        ? await call(api.patch(`/products/${id}`, { ...v, costVnd: v.costVnd ?? null, categoryId: v.categoryId ?? null, imageUrl: v.imageUrl || null, description: v.description || null,
          ...('projectId' in v ? { projectId: v.projectId ?? null, blockId: v.blockId ?? null, floor: v.floor || null } : {}) }), 'Đã lưu sản phẩm')
        : mode === 'receive'
          ? await call(api.post('/stock/receive', { productId: id, branchId: v.branchId, quantity: v.quantity, unitCostVnd: v.unitCostVnd ?? undefined, reason: v.reason || undefined }), 'Đã nhập kho')
          : await call(api.post('/stock/adjust', { productId: id, branchId: v.branchId, countedQuantity: v.countedQuantity, reason: v.reason }), 'Đã điều chỉnh tồn')
      if (ok !== undefined) done()
    } finally { setBusy(false) }
  }
  const levels: any[] = p?.levels ?? []
  const branchOptions = levels.map((l) => ({ value: l.branch_id, label: l.branch_name }))

  return (
    <Drawer open={!!id} onClose={onClose} size={720} destroyOnHidden className="product-drawer"
      title={p ? <Space>{p.name}<Tag>{p.sku}</Tag>{!p.active && <Tag>Ngừng bán</Tag>}</Space> : 'Sản phẩm'}
      extra={manage && p && <Button onClick={() => open('edit', {
        sku: p.sku, name: p.name, unit: p.unit, categoryId: p.category_id ?? undefined, priceVnd: Number(p.price_vnd), costVnd: p.cost_vnd == null ? undefined : Number(p.cost_vnd),
        vatRate: p.vat_rate, trackStock: p.track_stock, active: p.active, imageUrl: p.image_url ?? undefined, description: p.description ?? undefined,
        projectId: p.project_id ?? undefined, blockId: p.block_id ?? undefined, floor: p.floor ?? undefined,
      })}>Sửa</Button>}>
      {error && <Alert type="error" showIcon title={error} />}
      {loading && !p ? <Spin /> : p && <Tabs items={[
        { key: 'info', label: 'Thông tin', children: <>
          {p.image_url && <img src={p.image_url} alt="" style={{ maxWidth: 160, maxHeight: 160, borderRadius: 8, marginBottom: 12 }} />}
          <Descriptions column={2} size="small" bordered items={[
            { label: 'Giá bán', children: vnd(p.price_vnd) },
            ...(manage ? [{ label: 'Giá vốn', children: vnd(p.cost_vnd) }] : []),
            { label: 'Thuế VAT', children: `${p.vat_rate}%` },
            // Căn thuộc dự án: hiện dự án, block, tầng thay cho đơn vị, danh mục
            ...(p.project_id ? [{ label: 'Dự án', children: <Link to={`/projects/${p.project_id}`}>{p.project_name}</Link> }, { label: 'Block / tầng', children: `${p.block_name ?? '—'} / ${p.floor ?? '—'}` }]
              : [{ label: 'Đơn vị', children: p.unit }, { label: 'Danh mục', children: p.category_name ?? '—' }]),
            { label: 'Tồn kho', children: p.track_stock ? <StockStateTag state={p.stock_state} available={p.available} /> : 'Không quản tồn' },
            { label: 'Mô tả', span: 2, children: p.description || '—' },
          ]} />
          <CustomFieldsCard entity="product" recordId={p.id} values={p.custom} saveUrl={`/products/${id}`} canWrite={!!(manage)} onSaved={() => { void reload() }} />
          {p.track_stock && <UnitHoldPanel productId={p.id} onChanged={() => { void reload(); onChanged() }} />}
        </> },
        ...(p.track_stock ? [{ key: 'stock', label: 'Tồn theo chi nhánh', children: <>
          {manage && <Space style={{ marginBottom: 12 }}>
            <Button type="primary" onClick={() => open('receive', { branchId: levels[0]?.branch_id })}>Nhập kho</Button>
            <Button onClick={() => open('adjust', { branchId: levels[0]?.branch_id, countedQuantity: levels[0]?.on_hand })}>Kiểm kho</Button>
          </Space>}
          <Table size="small" rowKey="branch_id" pagination={false} dataSource={levels} className="stock-levels"
            columns={[
              { title: 'Kho', dataIndex: 'branch_name' },
              { title: 'Tồn thực', dataIndex: 'on_hand', align: 'right', render: (v) => num(v) },
              { title: 'Đang giữ cho đơn', dataIndex: 'reserved', align: 'right', render: (v) => num(v) },
              { title: 'Có thể bán', dataIndex: 'available', align: 'right', render: (v) => <b>{num(v)}</b> },
            ]}
            summary={() => levels.length > 1 ? <Table.Summary.Row>
              <Table.Summary.Cell index={0}><b>Cả cửa hàng</b></Table.Summary.Cell>
              <Table.Summary.Cell index={1} align="right">{num(p.on_hand)}</Table.Summary.Cell>
              <Table.Summary.Cell index={2} align="right">{num(p.reserved)}</Table.Summary.Cell>
              <Table.Summary.Cell index={3} align="right"><b>{num(p.available)}</b></Table.Summary.Cell>
            </Table.Summary.Row> : null} />
        </> },
        { key: 'moves', label: 'Nhập xuất', children: <Table size="small" rowKey="id" loading={moves.loading} dataSource={moves.data?.items} className="stock-movements"
          pagination={{ current: page, pageSize: 20, total: moves.data?.total, onChange: setPage, showSizeChanger: false }}
          columns={[
            { title: 'Thời gian', dataIndex: 'created_at', width: 140, render: dt },
            { title: 'Loại', dataIndex: 'kind', width: 120, render: (k) => <Tag color={MOVEMENT_KIND[k]?.[1]}>{MOVEMENT_KIND[k]?.[0] ?? k}</Tag> },
            { title: 'Kho', dataIndex: 'branch_name', width: 130 },
            { title: 'Thay đổi', dataIndex: 'on_hand_delta', align: 'right', width: 90, render: (v, r: any) => v ? <span style={{ color: v > 0 ? 'var(--ant-color-success)' : 'var(--ant-color-error)' }}>{v > 0 ? '+' : ''}{num(v)}</span>
              : r.reserved_delta ? <span style={{ color: 'var(--muted)' }}>giữ {r.reserved_delta > 0 ? '+' : ''}{num(r.reserved_delta)}</span> : '—' },
            { title: 'Còn', dataIndex: 'on_hand_after', align: 'right', width: 70, render: (v) => num(v) },
            { title: 'Lý do', dataIndex: 'reason', ellipsis: true, render: (v, r: any) => r.order_code ? <Link to={`/orders?q=${r.order_code}`}>Đơn {r.order_code}</Link> : v || '—' },
            { title: 'Người làm', dataIndex: 'actor_name', width: 130, render: (v, r: any) => v ?? (r.actor_type === 'system' ? 'Hệ thống' : r.actor_type === 'agent' ? 'AI Agent' : '—') },
          ]} /> },
        ] : []),
      ]} />}
      <Modal open={!!mode} width={mode === 'edit' ? 600 : 460} confirmLoading={busy} onOk={submit} onCancel={() => setMode(null)} destroyOnHidden okText="Lưu"
        title={mode === 'edit' ? 'Sửa sản phẩm' : mode === 'receive' ? 'Nhập kho' : 'Kiểm kho: điều chỉnh về số đếm thực tế'}>
        <Form form={form} layout="vertical" initialValues={init} preserve={false}>
          {mode === 'edit' && <><ProductFields categories={categories} showCost={manage} /><PlacementFields /></>}
          {(mode === 'receive' || mode === 'adjust') && <Form.Item name="branchId" label="Kho" rules={[{ required: true, message: 'Chọn kho' }]}>
            <Select options={branchOptions} onChange={(b) => mode === 'adjust' && form.setFieldValue('countedQuantity', levels.find((l) => l.branch_id === b)?.on_hand)} />
          </Form.Item>}
          {mode === 'receive' && <>
            <Space.Compact block>
              <Form.Item name="quantity" label={`Số lượng (${p?.unit ?? ''})`} style={{ width: '50%' }} rules={[{ required: true, message: 'Nhập số lượng' }]}>
                <InputNumber min={1} style={{ width: '100%' }} {...numInputProps(0)} />
              </Form.Item>
              <Form.Item name="unitCostVnd" label="Giá nhập (₫)" style={{ width: '50%' }}><InputNumber min={0} style={{ width: '100%' }} {...numInputProps(0)} /></Form.Item>
            </Space.Compact>
            <Form.Item name="reason" label="Ghi chú"><Input maxLength={500} placeholder="VD: Nhập lô từ nhà cung cấp A" /></Form.Item>
          </>}
          {mode === 'adjust' && <>
            <Form.Item name="countedQuantity" label="Số đếm thực tế" rules={[{ required: true, message: 'Nhập số đếm được' }]} extra="Hệ thống tính chênh lệch so với tồn trên máy và ghi lịch sử">
              <InputNumber min={0} style={{ width: '100%' }} {...numInputProps(0)} />
            </Form.Item>
            <Form.Item name="reason" label="Lý do" rules={[{ required: true, min: 3, message: 'Ghi lý do (ví dụ: kiểm kho cuối tháng, hàng hỏng)' }]}><Input maxLength={500} /></Form.Item>
          </>}
        </Form>
      </Modal>
    </Drawer>
  )
}
