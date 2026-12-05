import { useEffect, useRef, useState } from 'react'
import { Alert, Button, Descriptions, InputNumber, Select, Space, Table, Typography } from 'antd'
import { DeleteOutlined } from '@ant-design/icons'
import { api, errorText } from '../../api'
import { num, numInputProps, stockText, vnd } from '../../format'
import { qtyStep, useQuantityDecimals } from '../../quantity'

export type Line = { productId: string; quantity: number; discountPct?: number }
export type LinesValue = { items: Line[]; discountVnd?: number; shippingFeeVnd?: number }
type Product = { id: string; sku: string; name: string; unit: string; priceVnd: number; stock: number | null; canSell?: boolean; trackStock?: boolean }
type Preview = {
  lines: { productId: string; unitPrice: number; discountVnd: number; vatRate: number; vatVnd: number; lineTotal: number }[]
  totals: { subtotal: number; discount: number; shippingFee: number; vat: number; total: number; pricesIncludeVat: boolean }
}

/** Đổi dòng hàng đã lưu (đơn hoặc báo giá) sang giá trị cho bộ sửa. */
export function linesFrom(doc: any): { value: LinesValue; known: Product[] } {
  return {
    value: { items: doc.items.map((i: any) => ({ productId: i.product_id, quantity: i.quantity, discountPct: Number(i.discount_pct) || undefined })), discountVnd: Number(doc.discount_vnd) || undefined, shippingFeeVnd: Number(doc.shipping_fee_vnd) || undefined },
    known: doc.items.map((i: any) => ({ id: i.product_id, sku: i.sku, name: i.product_name, unit: i.unit, priceVnd: i.unit_price_vnd, stock: null, trackStock: i.track_stock })),
  }
}

/**
 * Bộ sửa dòng hàng dùng chung cho đơn và báo giá. Tìm sản phẩm trên server (gõ không dấu được);
 * tiền hàng, chiết khấu, VAT, tổng do server tính (/orders/price-preview), màn hình chỉ hiển thị.
 */
export function LinesEditor({ value, onChange, known = [], showShipping = true, onValidity }: {
  value: LinesValue; onChange: (v: LinesValue) => void; known?: Product[]; showShipping?: boolean
  /** Báo cho form cha biết số liệu hiện tại có hợp lệ (ví dụ vượt hạn mức chiết khấu) */
  onValidity?: (ok: boolean) => void
}) {
  const [products, setProducts] = useState<Record<string, Product>>(() => Object.fromEntries(known.map((p) => [p.id, p])))
  const [opts, setOpts] = useState<Product[]>([])
  const [searching, setSearching] = useState(false)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [error, setError] = useState<string | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const seq = useRef(0)
  const priceSeq = useRef(0)
  const decimalsFor = useQuantityDecimals()

  const search = (q: string) => {
    clearTimeout(timer.current)
    timer.current = setTimeout(async () => {
      const my = ++seq.current
      setSearching(true)
      try {
        const r = await api.get<Product[]>('/products/picker', { params: { q: q || undefined, limit: 30 } })
        if (my === seq.current) setOpts(r.data)
      } finally { if (my === seq.current) setSearching(false) }
    }, 250)
  }
  useEffect(() => { search(''); return () => clearTimeout(timer.current) }, [])

  // Tính lại tiền trên server mỗi khi dòng hàng hoặc chiết khấu đổi
  const key = JSON.stringify(value)
  useEffect(() => {
    if (!value.items.length) { setPreview(null); setError(null); onValidity?.(false); return }
    const my = ++priceSeq.current
    const t = setTimeout(async () => {
      try {
        const r = await api.post<Preview>('/orders/price-preview', value)
        if (my !== priceSeq.current) return
        setPreview(r.data); setError(null); onValidity?.(true)
      } catch (e) {
        if (my !== priceSeq.current) return
        setError(errorText(e)); onValidity?.(false)
      }
    }, 300)
    return () => clearTimeout(t)
  }, [key]) // eslint-disable-line react-hooks/exhaustive-deps

  const setItems = (items: Line[]) => onChange({ ...value, items })
  const add = (id: string) => {
    const p = opts.find((o) => o.id === id)
    if (p) setProducts((m) => ({ ...m, [p.id]: p }))
    const cur = value.items.find((i) => i.productId === id)
    setItems(cur ? value.items.map((i) => i.productId === id ? { ...i, quantity: i.quantity + 1 } : i) : [...value.items, { productId: id, quantity: 1 }])
  }
  const patch = (idx: number, p: Partial<Line>) => setItems(value.items.map((i, k) => k === idx ? { ...i, ...p } : i))
  const priced = (idx: number) => preview?.lines[idx]
  const t = preview?.totals

  return (
    <div className="lines-editor">
      <Select showSearch className="line-product-picker" placeholder="Thêm sản phẩm: gõ tên (không dấu được) hoặc mã SKU" style={{ width: '100%', marginBottom: 8 }}
        value={null as any} filterOption={false} onSearch={search} loading={searching} onChange={add}
        options={opts.map((p) => ({ value: p.id, disabled: !p.canSell, label: <span>{p.name} <span style={{ color: 'var(--muted)', fontSize: 12 }}>{p.sku} · {vnd(p.priceVnd)} · {stockText(p.stock)}</span></span> }))} />
      <Table size="small" rowKey="productId" pagination={false} dataSource={value.items} className="order-lines"
        locale={{ emptyText: 'Chưa có sản phẩm' }}
        columns={[
          { title: 'Sản phẩm', render: (_, l) => { const p = products[l.productId]; return <>{p?.name ?? '…'}<div style={{ fontSize: 12, color: 'var(--muted)' }}>{p?.sku}{p && p.stock !== null && p.stock !== undefined ? ` · ${stockText(p.stock)}` : ''}</div></> } },
          { title: 'SL', width: 110, render: (_, l, idx) => {
            const p = products[l.productId]
            const dg = decimalsFor(p?.unit, p?.trackStock)
            return <Space size={4}>
              <InputNumber size="small" className="line-qty" min={qtyStep(dg)} max={1_000_000} step={qtyStep(dg)} precision={dg} value={l.quantity} style={{ width: dg ? 80 : 64 }}
                onChange={(v) => patch(idx, { quantity: Number(v || qtyStep(dg)) })} {...numInputProps(dg)} />
              {p?.unit && <span style={{ fontSize: 12, color: 'var(--muted)' }} title={dg ? `Số lượng lẻ tối đa ${num(dg)} chữ số` : undefined}>{p.unit}</span>}
            </Space>
          } },
          { title: 'Đơn giá', width: 120, align: 'right', render: (_, l, idx) => vnd(priced(idx)?.unitPrice ?? products[l.productId]?.priceVnd) },
          { title: 'CK %', width: 90, render: (_, l, idx) => <InputNumber size="small" min={0} max={100} value={l.discountPct} placeholder="0" onChange={(v) => patch(idx, { discountPct: v === null ? undefined : Number(v) })} {...numInputProps(2)} /> },
          { title: 'VAT', width: 60, align: 'right', render: (_, l, idx) => priced(idx) ? `${priced(idx)!.vatRate}%` : '' },
          { title: 'Thành tiền', width: 130, align: 'right', render: (_, l, idx) => priced(idx) ? vnd(priced(idx)!.lineTotal) : '…' },
          { width: 40, render: (_, l, idx) => <Button size="small" type="text" danger icon={<DeleteOutlined />} aria-label="Xóa dòng" onClick={() => setItems(value.items.filter((_, k) => k !== idx))} /> },
        ]} />
      <Space wrap style={{ marginTop: 12 }}>
        <span>Chiết khấu đơn (₫)</span>
        <InputNumber min={0} style={{ width: 150 }} className="order-discount" value={value.discountVnd} placeholder="0" onChange={(v) => onChange({ ...value, discountVnd: v === null ? undefined : Number(v) })} {...numInputProps(0)} />
        {showShipping && <>
          <span style={{ marginLeft: 12 }}>Phí giao hàng (₫)</span>
          <InputNumber min={0} style={{ width: 150 }} className="order-shipping" value={value.shippingFeeVnd} placeholder="0" onChange={(v) => onChange({ ...value, shippingFeeVnd: v === null ? undefined : Number(v) })} {...numInputProps(0)} />
        </>}
      </Space>
      {error && <Alert type="error" showIcon style={{ marginTop: 12 }} title={error} className="price-error" />}
      {t && !error && <TotalsBlock t={t} />}
    </div>
  )
}

/** Bảng tổng tiền của đơn hoặc báo giá. */
export function TotalsBlock({ t }: { t: { subtotal: number; discount: number; shippingFee: number; vat: number; total: number; pricesIncludeVat: boolean } }) {
  return (
    <Descriptions size="small" column={1} style={{ marginTop: 12, marginLeft: 'auto', maxWidth: 360 }} className="order-totals"
      items={[
        { key: 's', label: 'Tiền hàng', children: <span style={{ marginLeft: 'auto' }}>{vnd(t.subtotal)}</span> },
        ...(t.discount ? [{ key: 'd', label: 'Chiết khấu đơn', children: <span style={{ marginLeft: 'auto' }}>−{vnd(t.discount)}</span> }] : []),
        ...(t.shippingFee ? [{ key: 'f', label: 'Phí giao hàng', children: <span style={{ marginLeft: 'auto' }}>{vnd(t.shippingFee)}</span> }] : []),
        { key: 'v', label: t.pricesIncludeVat ? 'Trong đó VAT' : 'Thuế VAT', children: <span style={{ marginLeft: 'auto' }}>{vnd(t.vat)}</span> },
        { key: 't', label: <b>Tổng cộng</b>, children: <Typography.Text strong style={{ marginLeft: 'auto' }} className="order-total">{vnd(t.total)}</Typography.Text> },
      ]} />
  )
}

export const totalsOf = (o: any) => ({ subtotal: o.subtotal_vnd, discount: o.discount_vnd, shippingFee: o.shipping_fee_vnd, vat: o.vat_vnd, total: o.total_vnd, pricesIncludeVat: o.prices_include_vat })
