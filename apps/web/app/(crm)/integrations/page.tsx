'use client';
import { api } from '@/lib/api';
import { useApi } from '@/lib/use-api';

interface Adapter { kind: string; id: string; name: string }
interface Cfg { id: string; kind: string; adapter: string; enabled: boolean; secret_ref: string | null }

const KIND: Record<string, string> = { messaging: 'Nhắn tin (Zalo, Messenger)', voice: 'Tổng đài', sms: 'SMS Brandname', email: 'Email marketing', payment: 'Thanh toán' };

/** Integration Hub: chìa sẵn tổng đài, SMS, email, Zalo/Messenger, thanh toán. Secret nằm ở Vault/biến môi trường. */
export default function Integrations() {
  const adapters = useApi<Adapter[]>('/integrations/adapters');
  const configs = useApi<Cfg[]>('/integrations');
  const enabled = (a: Adapter) => configs.data?.find((c) => c.kind === a.kind && c.adapter === a.id && c.enabled);
  const toggle = async (a: Adapter, on: boolean) => {
    const secretRef = on && !a.id.startsWith('mock') ? prompt('Tên biến môi trường/Vault chứa secret (vd. ZALO_OA_SHOP1):') ?? undefined : undefined;
    await api('/integrations', { method: 'PUT', body: { kind: a.kind, adapter: a.id, enabled: on, secretRef } });
    void configs.reload();
  };
  const kinds = [...new Set(adapters.data?.map((a) => a.kind))];
  return (
    <>
      <h1>Tích hợp</h1>
      <p className="muted">Mỗi loại tích hợp có adapter giả lập để chạy demo. Bật adapter thật và cấu hình secret khi có hợp đồng với nhà cung cấp.</p>
      {kinds.map((k) => (
        <div key={k} className="card" style={{ marginBottom: 12 }}>
          <h2>{KIND[k] ?? k}</h2>
          <table><tbody>
            {adapters.data?.filter((a) => a.kind === k).map((a) => {
              const on = enabled(a);
              return (
                <tr key={a.id}>
                  <td style={{ width: 260 }}>{a.name}</td><td className="muted">{a.id}</td>
                  <td>{on ? <span className="badge ok">Đang bật</span> : <span className="badge">Tắt</span>}</td>
                  <td><button className="ghost" onClick={() => toggle(a, !on)}>{on ? 'Tắt' : 'Bật'}</button></td>
                </tr>
              );
            })}
          </tbody></table>
        </div>
      ))}
      <div className="card">
        <h2>Webhook nhận sự kiện</h2>
        <code>POST {'{API_URL}'}/webhooks/{'{kind}'}/{'{adapter}'}/{'{tenantId}'}</code>
        <div className="muted">Ví dụ tổng đài báo cuộc gọi nhỡ, cổng thanh toán báo đã trả tiền, Zalo OA đẩy tin nhắn.</div>
      </div>
    </>
  );
}
