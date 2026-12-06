import { useState } from 'react'
import { Button, Form, InputNumber, Select, Space, Tag } from 'antd'
import { PlusOutlined, UploadOutlined } from '@ant-design/icons'
import { useSearchParams } from 'react-router-dom'
import { api } from '../api'
import { can, useAuth } from '../auth'
import { message } from '../feedback'
import { num, numInputProps, vnd } from '../format'
import { useLoad } from '../useLoad'
import { FormDrawer, ListPage, useServerList, type ListColumn } from '../templates'
import { ImportModal } from '../data/ImportModal'
import { ProductDrawer, ProductFields, StockStateTag, type Category } from './sales/ProductDrawer'
import { HoldsDrawer, UnitStateTag, useUnitStates } from './sales/UnitHold'
import { useCustomListParts } from '../data/customFields'
import { CreateCustomInputs, customForCreate } from '../data/customFields'

type UnitView = { mode: 'units'; unitWord: string; attributes: { key: string; label: string }[] }
type Counts = { active: number; out: number; low: number; inactive: number; lowStockThreshold: number; branches: { id: string; name: string }[]; view?: UnitView | null; units?: Record<string, number> }

/** M5: danh mục sản phẩm, giá, VAT, tồn kho theo chi nhánh (Q1). Giá vốn chỉ hiện với người quản lý sản phẩm. */
export default function Products() {
  const { me } = useAuth()
  const [sp, setSp] = useSearchParams()
  const list = useServerList<any>('/products', { filters: ['status', 'stock', 'categoryId', 'branchId', 'unitState', 'cf', 'projectId', 'blockId'] })
  const cfx = useCustomListParts<any>('product', list)
  const p = list.params
  const counts = useLoad<Counts>('/products/counts', p.branchId ? { branchId: p.branchId } : undefined)
  const cats = useLoad<Category[]>('/product-categories')
  const projects = useLoad<{ id: string; name: string }[]>('/re/projects', { status: 'all' })
  const [creating, setCreating] = useState(false)
  const [importing, setImporting] = useState(false)
  const manage = can(me, 'product:manage')
  const openId = sp.get('open')
  const setOpen = (id: string | null) => setSp((prev) => { const n = new URLSearchParams(prev); if (id) n.set('open', id); else n.delete('open'); return n }, { replace: true })
  const units = useUnitStates(((list.data?.items ?? []) as any[]).filter((r) => r.track_stock).map((r) => r.id))
  const [holdsOpen, setHoldsOpen] = useState(false)
  const refresh = () => { void list.reload(); void counts.reload(); void cats.reload(); units.reload() }

  // Gói ngành khai báo trang căn (BĐS): bỏ cột kho, VAT, giá vốn; hiện thuộc tính và trạng thái căn (K1)
  const view = counts.data?.view ?? null
  const word = view?.unitWord ?? 'sản phẩm'
  const unitColumns: ListColumn<any>[] = [
    { key: 'sku', title: `Mã ${word}`, dataIndex: 'sku', width: 150, sortable: true },
    // N1: cột tên đủ rộng (nhiều cột thuộc tính cố định độ rộng làm cột tên bị ép, chữ xuống dòng từng từ)
    { key: 'name', title: `Tên ${word}`, dataIndex: 'name', width: 260, sortable: true, render: (v, r: any) => <div style={{ minWidth: 240 }} className="unit-name">{v}{!r.active && <Tag style={{ marginLeft: 6 }}>Ngừng bán</Tag>}</div> },
    ...(view?.attributes ?? []).map((a) => ({ key: `attr_${a.key}`, title: a.label, width: a.key === 'project' ? 180 : 120, render: (_: unknown, r: any) => r.attrs?.[a.key] ?? '—' })),
    { key: 'price_vnd', title: 'Giá bán', dataIndex: 'price_vnd', align: 'right', width: 150, sortable: true, render: vnd },
    { key: 'unit_state', title: 'Trạng thái', width: 230, render: (_: unknown, r: any) => <UnitStateTag s={units.states[r.id]} /> },
  ]
  const columns: ListColumn<any>[] = view ? unitColumns : [
    { key: 'sku', title: 'Mã SKU', dataIndex: 'sku', width: 140, sortable: true },
    { key: 'name', title: 'Tên sản phẩm', dataIndex: 'name', sortable: true, render: (v, r: any) => <>
      {v}{!r.active && <Tag style={{ marginLeft: 6 }}>Ngừng bán</Tag>}
      {r.category_name && <div style={{ fontSize: 12, color: 'var(--muted)' }}>{r.category_name}</div>}
    </> },
    { key: 'unit', title: 'Đơn vị', dataIndex: 'unit', width: 90 },
    { key: 'price_vnd', title: 'Giá bán', dataIndex: 'price_vnd', align: 'right', width: 140, sortable: true, render: vnd },
    ...(manage ? [{ key: 'cost_vnd', title: 'Giá vốn', dataIndex: 'cost_vnd', align: 'right' as const, width: 130, render: vnd }] : []),
    { key: 'vat_rate', title: 'VAT', dataIndex: 'vat_rate', align: 'right', width: 70, render: (v) => `${v}%` },
    { key: 'on_hand', title: 'Tồn thực', dataIndex: 'on_hand', align: 'right', width: 100, render: (v, r: any) => r.track_stock ? num(v) : '—' },
    { key: 'reserved', title: 'Đang giữ', dataIndex: 'reserved', align: 'right', width: 100, render: (v, r: any) => r.track_stock ? num(v) : '—' },
    ...(units.enabled ? [{ key: 'unit_state', title: 'Trạng thái căn', width: 190, render: (_: unknown, r: any) => <UnitStateTag s={units.states[r.id]} /> }] : []),
    { key: 'available', title: 'Có thể bán', dataIndex: 'available', align: 'right', width: 150, sortable: true, render: (v, r: any) => <StockStateTag state={r.stock_state} available={v} /> },
  ]

  const chip = (label: string, value: number | undefined, patch: Record<string, string | undefined>, active: boolean) => (
    <Button size="small" type={active ? 'primary' : 'default'} onClick={() => list.set(active ? Object.fromEntries(Object.keys(patch).map((k) => [k, undefined])) : patch)}>
      {label}: <b style={{ marginLeft: 4 }}>{value ?? '…'}</b>
    </Button>
  )
  return (
    <>
      <ListPage title={view ? `Giỏ hàng ${word}` : 'Sản phẩm & tồn kho'} gridKey={view ? 'products-units' : 'products'} list={list} columns={[...columns, ...cfx.columns]} defaultHidden={view ? cfx.columns.map((c) => c.key) : undefined}
        sub={view ? `Mỗi ${word} một dòng: trạng thái còn trống, đang giữ chỗ, đã cọc, đã bán cập nhật theo giữ chỗ và đơn` : 'Giá, thuế VAT và tồn kho theo từng chi nhánh; dùng cho đơn hàng và cho AI tư vấn'}
        searchPlaceholder={view ? `Mã hoặc tên ${word}` : 'Tên (gõ không dấu được) hoặc mã SKU'} onRowClick={(r) => setOpen(r.id)}
        above={<Space wrap style={{ marginBottom: 12 }} className="product-counts">
        {chip(view ? 'Tất cả' : 'Đang bán', counts.data?.active, { status: undefined, stock: undefined, unitState: undefined }, !p.status && !p.stock && !p.unitState)}
        {view ? <>
          {chip('Còn trống', counts.data?.units?.available ?? 0, { unitState: 'available', status: undefined }, p.unitState === 'available')}
          {chip('Đang giữ', counts.data?.units?.held ?? 0, { unitState: 'held', status: undefined }, p.unitState === 'held')}
          {chip('Đã cọc', counts.data?.units?.deposited ?? 0, { unitState: 'deposited', status: undefined }, p.unitState === 'deposited')}
          {chip('Đã bán', counts.data?.units?.sold ?? 0, { unitState: 'sold', status: undefined }, p.unitState === 'sold')}
        </> : <>
          {chip(`Sắp hết (≤ ${counts.data?.lowStockThreshold ?? 5})`, counts.data?.low, { stock: 'low', status: undefined }, p.stock === 'low')}
          {chip('Hết hàng', counts.data?.out, { stock: 'out', status: undefined }, p.stock === 'out')}
        </>}
        {chip('Ngừng bán', counts.data?.inactive, { status: 'inactive', stock: undefined, unitState: undefined }, p.status === 'inactive')}
        {units.enabled && <Button size="small" className="open-holds" onClick={() => setHoldsOpen(true)}>Căn đang giữ chỗ</Button>}
      </Space>}
        filters={<>
          {cfx.filter}
          {view && !!projects.data?.length && <Select allowClear placeholder="Dự án" style={{ width: 180 }} value={p.projectId} className="product-project-filter"
            options={projects.data.map((x) => ({ value: x.id, label: x.name }))} onChange={(projectId) => list.set({ projectId, blockId: undefined })} />}
          <Select allowClear placeholder="Danh mục" style={{ width: 160 }} value={p.categoryId} showSearch optionFilterProp="label"
            options={(cats.data ?? []).map((c) => ({ value: c.id, label: c.name }))} onChange={(categoryId) => list.set({ categoryId })} />
          {(counts.data?.branches.length ?? 0) > 1 && <Select allowClear placeholder="Kho: cả cửa hàng" style={{ width: 180 }} value={p.branchId} className="product-branch-filter"
            options={(counts.data?.branches ?? []).map((b) => ({ value: b.id, label: `Kho ${b.name}` }))} onChange={(branchId) => list.set({ branchId })} />}
        </>}
        actions={manage && <Space>
          <Button icon={<UploadOutlined />} onClick={() => setImporting(true)}>Nhập Excel</Button>
          <Button type="primary" icon={<PlusOutlined />} onClick={() => setCreating(true)}>Thêm sản phẩm</Button>
        </Space>} />
      <FormDrawer title="Thêm sản phẩm" open={creating} onClose={() => setCreating(false)} width={560}
        initialValues={{ unit: 'cái', vatRate: 0, trackStock: true, active: true }}
        onSubmit={async (v: any) => {
          const r = (await api.post('/products', { ...v, costVnd: v.costVnd ?? undefined, categoryId: v.categoryId || undefined, imageUrl: v.imageUrl || undefined, description: v.description || undefined, openingStock: v.openingStock || undefined, custom: customForCreate(v.custom) })).data
          message.success('Đã thêm sản phẩm')
          refresh(); setOpen(r.id)
        }}>
        <ProductFields categories={cats.data ?? []} showCost />
        <CreateCustomInputs entity="product" />
        <Form.Item noStyle shouldUpdate={(a, b) => a.trackStock !== b.trackStock}>
          {({ getFieldValue }) => getFieldValue('trackStock') && <Form.Item name="openingStock" label="Tồn đầu" extra="Nhập vào kho chi nhánh của bạn; sau này nhập thêm ở chi tiết sản phẩm">
            <InputNumber min={0} style={{ width: '100%' }} {...numInputProps(0)} />
          </Form.Item>}
        </Form.Item>
      </FormDrawer>
      <ImportModal kind="product" open={importing} onClose={() => setImporting(false)} onDone={refresh} />
      <HoldsDrawer open={holdsOpen} onClose={() => setHoldsOpen(false)} onChanged={refresh} />
      <ProductDrawer id={openId} categories={cats.data ?? []} onClose={() => setOpen(null)} onChanged={refresh} />
    </>
  )
}

