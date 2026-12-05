import { useEffect } from 'react'
import { Button, Result, Spin } from 'antd'
import { PrinterOutlined } from '@ant-design/icons'
import { useParams } from 'react-router-dom'
import { d, dt, num } from '../../format'
import { useLoad } from '../../useLoad'

const DIGITS = ['không', 'một', 'hai', 'ba', 'bốn', 'năm', 'sáu', 'bảy', 'tám', 'chín']

function readTriple(n: number, full: boolean): string {
  const h = Math.floor(n / 100), t = Math.floor((n % 100) / 10), u = n % 10
  const out: string[] = []
  if (full || h) out.push(`${DIGITS[h]} trăm`)
  if (t > 1) out.push(`${DIGITS[t]} mươi`)
  else if (t === 1) out.push('mười')
  else if ((full || h) && u) out.push('lẻ')
  if (u) out.push(u === 1 && t > 1 ? 'mốt' : u === 5 && t >= 1 ? 'lăm' : u === 4 && t > 1 ? 'tư' : DIGITS[u]!)
  return out.join(' ')
}

/** Đọc số tiền thành chữ tiếng Việt (dòng "Bằng chữ" trên phiếu). */
export function vndInWords(amount: number): string {
  let n = Math.round(Math.abs(amount))
  if (n === 0) return 'Không đồng'
  const units = ['', ' nghìn', ' triệu', ' tỷ', ' nghìn tỷ', ' triệu tỷ']
  const groups: number[] = []
  while (n > 0) { groups.push(n % 1000); n = Math.floor(n / 1000) }
  const parts: string[] = []
  for (let i = groups.length - 1; i >= 0; i--) {
    const g = groups[i]!
    if (!g) continue
    parts.push(readTriple(g, i < groups.length - 1) + units[i])
  }
  const s = parts.join(' ').replace(/\s+/g, ' ').trim()
  return `${s.charAt(0).toUpperCase()}${s.slice(1)} đồng`
}

const css = `
.print-doc { max-width: 800px; margin: 0 auto; padding: 32px; background: #fff; color: #111; font-size: 13px; line-height: 1.5; }
.print-doc h1 { font-size: 22px; text-align: center; margin: 16px 0 4px; letter-spacing: 1px; }
.print-doc .sub { text-align: center; color: #555; margin-bottom: 16px; }
.print-doc .store { display: flex; justify-content: space-between; border-bottom: 2px solid #111; padding-bottom: 8px; }
.print-doc .store b { font-size: 16px; }
.print-doc table { width: 100%; border-collapse: collapse; margin-top: 12px; }
.print-doc th, .print-doc td { border: 1px solid #999; padding: 4px 6px; vertical-align: top; }
.print-doc th { background: #f2f2f2; }
.print-doc .r { text-align: right; white-space: nowrap; }
.print-doc .totals td { border: none; padding: 2px 6px; }
.print-doc .sign { display: flex; justify-content: space-around; margin-top: 40px; text-align: center; }
.print-doc .sign div { min-height: 90px; }
.print-bar { text-align: center; padding: 12px; }
@media print { .print-bar { display: none; } .print-doc { padding: 0; } @page { size: A4; margin: 14mm; } }
`

function Doc({ title, sub, store, party, meta, items, doc, footer }: { title: string; sub: string; store: any; party: [string, string][]; meta: [string, string][]; items: any[]; doc: any; footer: React.ReactNode }) {
  useEffect(() => { document.title = `${title} ${doc.code}` }, [title, doc.code])
  return (
    <>
      <style>{css}</style>
      <div className="print-bar"><Button type="primary" icon={<PrinterOutlined />} onClick={() => window.print()}>In / Lưu PDF</Button></div>
      <div className="print-doc">
        <div className="store">
          <div><b>{store.name}</b>{store.address && <div>{store.address}</div>}{store.phone && <div>ĐT: {store.phone}</div>}{store.taxCode && <div>MST: {store.taxCode}</div>}</div>
          <div style={{ textAlign: 'right' }}>{meta.map(([k, v]) => <div key={k}>{k}: <b>{v}</b></div>)}</div>
        </div>
        <h1>{title}</h1>
        <div className="sub">{sub}</div>
        {party.map(([k, v]) => <div key={k}>{k}: <b>{v}</b></div>)}
        <table>
          <thead><tr><th>STT</th><th>Sản phẩm</th><th>ĐVT</th><th className="r">SL</th><th className="r">Đơn giá</th><th className="r">CK</th><th className="r">VAT</th><th className="r">Thành tiền</th></tr></thead>
          <tbody>{items.map((i, k) => (
            <tr key={i.id}><td className="r">{k + 1}</td><td>{i.product_name}<div style={{ color: '#666', fontSize: 11 }}>{i.sku}</div></td><td>{i.unit}</td>
              <td className="r">{num(i.quantity, 3)}</td><td className="r">{num(i.unit_price_vnd)}</td><td className="r">{i.discount_pct ? `${num(i.discount_pct, 2)}%` : ''}</td>
              <td className="r">{i.vat_rate}%</td><td className="r">{num(i.line_total_vnd)}</td></tr>
          ))}</tbody>
        </table>
        <table className="totals" style={{ width: 'auto', marginLeft: 'auto' }}><tbody>
          <tr><td>Tiền hàng</td><td className="r">{num(doc.subtotal_vnd)} ₫</td></tr>
          {doc.discount_vnd > 0 && <tr><td>Chiết khấu</td><td className="r">−{num(doc.discount_vnd)} ₫</td></tr>}
          {doc.shipping_fee_vnd > 0 && <tr><td>Phí giao hàng</td><td className="r">{num(doc.shipping_fee_vnd)} ₫</td></tr>}
          <tr><td>{doc.prices_include_vat ? 'Trong đó thuế VAT' : 'Thuế VAT'}</td><td className="r">{num(doc.vat_vnd)} ₫</td></tr>
          <tr><td><b>Tổng cộng</b></td><td className="r"><b>{num(doc.total_vnd)} ₫</b></td></tr>
        </tbody></table>
        <div style={{ marginTop: 8 }}><i>Bằng chữ: {vndInWords(doc.total_vnd)}</i></div>
        {footer}
      </div>
    </>
  )
}

function Loading({ error }: { error?: string | null }) {
  return error ? <Result status="warning" title={error} /> : <div style={{ padding: 48, textAlign: 'center' }}><Spin /></div>
}

/** Trang in phiếu đơn hàng (A4), dùng trình duyệt để in hoặc lưu PDF. */
export function OrderPrint() {
  const { id } = useParams()
  const { data, error } = useLoad<any>(`/orders/${id}/print`)
  if (!data) return <Loading error={error} />
  const o = data.order
  return <Doc title="PHIẾU ĐƠN HÀNG" sub={`Ngày ${d(o.created_at)}`} store={data.store} doc={o} items={o.items}
    meta={[['Mã đơn', o.code], ...(o.cod ? [['Thu hộ (COD)', `${num(o.due_vnd)} ₫`] as [string, string]] : [])]}
    party={[['Khách hàng', o.contact?.full_name ?? ''], ['Người nhận', [o.recipient_name, o.recipient_phone].filter(Boolean).join(' · ')], ['Địa chỉ giao', o.ship_address ?? '']].filter(([, v]) => v) as [string, string][]}
    footer={<>
      {o.paid_vnd > 0 && <div>Đã thu: {num(o.paid_vnd)} ₫ · Còn phải thu: <b>{num(o.due_vnd)} ₫</b></div>}
      {o.note && <div style={{ marginTop: 8 }}>Ghi chú: {o.note}</div>}
      <div className="sign"><div><b>Người mua hàng</b><div>(Ký, ghi rõ họ tên)</div></div><div><b>Người bán hàng</b><div>(Ký, ghi rõ họ tên)</div></div></div>
    </>} />
}

/** Trang in báo giá (A4); lưu PDF bằng hộp in của trình duyệt. */
export function QuotePrint() {
  const { id } = useParams()
  const { data, error } = useLoad<any>(`/quotes/${id}/print`)
  if (!data) return <Loading error={error} />
  const q = data.quote
  return <Doc title="BÁO GIÁ" sub={`Ngày ${d(q.created_at)} · Hiệu lực đến ${d(q.valid_until)}`} store={data.store} doc={q} items={q.items}
    meta={[['Số', q.version > 1 ? `${q.code}-${q.version}` : q.code]]}
    party={[['Kính gửi', q.company?.name ? `${q.contact?.full_name} (${q.company.name})` : q.contact?.full_name ?? ''], ['Điện thoại', q.contact?.phone ?? ''], ['Email', q.contact?.email ?? '']].filter(([, v]) => v) as [string, string][]}
    footer={<>
      {q.note && <div style={{ marginTop: 8 }}>Ghi chú: {q.note}</div>}
      {q.terms && <div style={{ marginTop: 8, whiteSpace: 'pre-wrap' }}><b>Điều khoản:</b> {q.terms}</div>}
      <div className="sign"><div /><div><b>Người báo giá</b><div>{q.owner?.full_name}</div><div style={{ color: '#666', fontSize: 11 }}>In lúc {dt(new Date())}</div></div></div>
    </>} />
}
