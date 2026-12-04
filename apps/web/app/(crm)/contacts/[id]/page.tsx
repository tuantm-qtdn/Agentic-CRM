'use client';
import { useParams } from 'next/navigation';
import { api, when } from '@/lib/api';
import { useApi } from '@/lib/use-api';

interface Detail {
  id: string; full_name: string; phone: string | null; email: string | null; summary: string | null;
  identities: { kind: string; value: string }[];
  timeline: { id: string; kind: string; summary: string; actor_type: string; occurred_at: string }[];
}

/** Hồ sơ 360°: định danh đa kênh, dòng thời gian (tin nhắn, đơn, cuộc gọi, thanh toán...). */
export default function ContactDetail() {
  const { id } = useParams<{ id: string }>();
  const { data, error, reload } = useApi<Detail>(`/contacts/${id}`);
  if (error) return <div className="error">{error}</div>;
  if (!data) return null;
  const consent = (purpose: string, granted: boolean) => api(`/contacts/${id}/consents`, { body: { channel: 'sms', purpose, granted } }).then(reload);
  return (
    <>
      <h1>{data.full_name}</h1>
      <div className="grid" style={{ gridTemplateColumns: '1fr 2fr' }}>
        <div className="card">
          <h2>Thông tin</h2>
          <div>SĐT: {data.phone ?? '—'}</div>
          <div>Email: {data.email ?? '—'}</div>
          <h2 style={{ marginTop: 16 }}>Định danh kênh</h2>
          {data.identities.map((i) => <div key={i.kind + i.value}><span className="badge">{i.kind}</span> {i.value}</div>)}
          <h2 style={{ marginTop: 16 }}>Đồng ý nhận tin (Luật BVDLCN)</h2>
          <div className="row">
            <button className="ghost" onClick={() => consent('marketing', true)}>Ghi nhận đồng ý marketing SMS</button>
            <button className="ghost" onClick={() => consent('marketing', false)}>Rút đồng ý</button>
          </div>
        </div>
        <div className="card">
          <h2>Dòng thời gian</h2>
          <table><tbody>
            {data.timeline.map((t) => (
              <tr key={t.id}><td className="muted" style={{ width: 120 }}>{when(t.occurred_at)}</td><td><span className="badge">{t.actor_type === 'agent' ? 'AI' : t.actor_type}</span> {t.summary}</td></tr>
            ))}
          </tbody></table>
        </div>
      </div>
    </>
  );
}
