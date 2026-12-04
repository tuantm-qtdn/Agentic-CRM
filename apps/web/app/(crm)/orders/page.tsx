'use client';
import { useState } from 'react';
import { api, vnd, when } from '@/lib/api';
import { useApi } from '@/lib/use-api';

interface Order { id: string; code: string; status: string; total_vnd: string; created_by_type: string; created_at: string; full_name: string }
interface Product { id: string; sku: string; name: string; priceVnd: number; stock: number }

const ST: Record<string, string> = { draft: 'Nháp', confirmed: 'Đã xác nhận', paid: 'Đã thanh toán', shipping: 'Đang giao', completed: 'Hoàn tất', cancelled: 'Đã hủy' };

export default function Orders() {
  const orders = useApi<Order[]>('/orders');
  const products = useApi<Product[]>('/products');
  const contacts = useApi<{ id: string; full_name: string }[]>('/contacts');
  const [contactId, setContactId] = useState('');
  const [qty, setQty] = useState<Record<string, number>>({});
  const [pay, setPay] = useState<{ code: string; payUrl?: string; qrPayload?: string; provider: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function create() {
    try {
      const items = Object.entries(qty).filter(([, q]) => q > 0).map(([productId, quantity]) => ({ productId, quantity }));
      await api('/orders', { body: { contactId, items } });
      setQty({});
      void orders.reload();
    } catch (e) { setError((e as Error).message); }
  }

  return (
    <>
      <h1>Đơn hàng & sản phẩm</h1>
      {error && <div className="error">{error}</div>}
      <div className="grid" style={{ gridTemplateColumns: '1fr 1fr' }}>
        <div className="card">
          <h2>Tạo đơn (giá lấy từ danh mục)</h2>
          <select value={contactId} onChange={(e) => setContactId(e.target.value)} style={{ marginBottom: 8 }}>
            <option value="">Chọn khách</option>
            {contacts.data?.map((c) => <option key={c.id} value={c.id}>{c.full_name}</option>)}
          </select>
          <table><tbody>
            {products.data?.map((p) => (
              <tr key={p.id}>
                <td>{p.name}<div className="muted">{p.sku} · tồn {p.stock}</div></td>
                <td>{vnd(p.priceVnd)}</td>
                <td><input type="number" min={0} style={{ width: 70 }} value={qty[p.id] ?? 0} onChange={(e) => setQty({ ...qty, [p.id]: Number(e.target.value) })} /></td>
              </tr>
            ))}
          </tbody></table>
          <button style={{ marginTop: 8 }} disabled={!contactId} onClick={create}>Tạo đơn</button>
        </div>
        <div className="card">
          <h2>Đơn gần đây</h2>
          <table>
            <thead><tr><th>Mã</th><th>Khách</th><th>Tổng</th><th>Trạng thái</th><th /></tr></thead>
            <tbody>
              {orders.data?.map((o) => (
                <tr key={o.id}>
                  <td>{o.code}<div className="muted">{when(o.created_at)}{o.created_by_type === 'agent' ? ' · AI tạo' : ''}</div></td>
                  <td>{o.full_name}</td>
                  <td>{vnd(o.total_vnd)}</td>
                  <td><span className={`badge ${o.status === 'paid' ? 'ok' : ''}`}>{ST[o.status] ?? o.status}</span></td>
                  <td>{o.status === 'draft' && <button className="ghost" onClick={async () => setPay({ code: o.code, ...(await api<{ provider: string; payUrl?: string; qrPayload?: string }>(`/orders/${o.code}/payment-link`, { body: {} })) })}>Link thanh toán</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {pay && (
            <div className="card" style={{ marginTop: 12 }}>
              <b>Thanh toán đơn {pay.code}</b> <span className="badge">{pay.provider}</span>
              {pay.payUrl && <div><a href={pay.payUrl} target="_blank" rel="noreferrer">{pay.payUrl}</a></div>}
              {pay.qrPayload && <div className="muted" style={{ wordBreak: 'break-all' }}>Chuỗi VietQR: {pay.qrPayload}</div>}
            </div>
          )}
        </div>
      </div>
    </>
  );
}
