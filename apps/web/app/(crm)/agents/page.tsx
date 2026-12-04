'use client';
import { useCallback, useState } from 'react';
import { api, when } from '@/lib/api';
import { useApi } from '@/lib/use-api';
import { useRealtime } from '@/lib/realtime';

interface Config { id: string; agent_key: string; autonomy: string; persona: string }
interface Run { id: string; agent_key: string; trigger: string; status: string; provider: string | null; tokens_in: number; tokens_out: number; started_at: string }
interface Step { seq: number; kind: string; name: string | null; input: unknown; output: unknown }
interface Approval { id: string; tool: string; args: unknown; risk: string; created_at: string }

const NAMES: Record<string, string> = { sales_chat: 'Tư vấn bán hàng', lead_nurture: 'Nuôi dưỡng lead', collections: 'Nhắc thanh toán', copilot: 'Trợ lý nhân viên' };
const AUTONOMY: Record<string, string> = { off: 'Tắt', draft: 'Soạn nháp (người gửi)', auto_with_approval: 'Tự động, việc tiền cần duyệt', auto: 'Tự động hoàn toàn' };

/** Agent Studio tối giản: bật/tắt, mức tự chủ, giọng điệu; nhật ký lượt chạy; hàng đợi duyệt. */
export default function Agents() {
  const configs = useApi<Config[]>('/agents');
  const runs = useApi<Run[]>('/agent-runs');
  const approvals = useApi<Approval[]>('/approvals');
  const [open, setOpen] = useState<string | null>(null);
  const detail = useApi<Run & { steps: Step[] }>(open ? `/agent-runs/${open}` : null);
  useRealtime(useCallback((e: { type: string }) => { if (e.type.startsWith('agent.') || e.type.startsWith('conversation.')) { void runs.reload(); void approvals.reload(); } }, [runs, approvals]));

  const update = async (key: string, body: Partial<Config>) => { await api(`/agents/${key}`, { method: 'PATCH', body }); void configs.reload(); };

  return (
    <>
      <h1>AI Agent</h1>
      <div className="grid cards">
        {configs.data?.map((c) => (
          <div key={c.id} className="card">
            <h2>{NAMES[c.agent_key] ?? c.agent_key}</h2>
            <select value={c.autonomy} onChange={(e) => update(c.agent_key, { autonomy: e.target.value })}>
              {Object.entries(AUTONOMY).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
            <textarea style={{ marginTop: 8 }} defaultValue={c.persona} placeholder="Giọng điệu, ví dụ: thân thiện, xưng em" onBlur={(e) => e.target.value !== c.persona && update(c.agent_key, { persona: e.target.value })} />
          </div>
        ))}
      </div>

      <h2 style={{ marginTop: 24 }}>Chờ duyệt</h2>
      {approvals.data?.length === 0 && <div className="muted">Không có yêu cầu nào.</div>}
      {approvals.data?.map((a) => (
        <div key={a.id} className="card row" style={{ marginBottom: 8 }}>
          <span className="badge warn">{a.risk}</span> <b>{a.tool}</b> <code>{JSON.stringify(a.args)}</code>
          <span style={{ marginLeft: 'auto' }} />
          <button onClick={async () => { await api(`/approvals/${a.id}/decide`, { body: { approve: true } }); void approvals.reload(); }}>Duyệt</button>
          <button className="danger" onClick={async () => { await api(`/approvals/${a.id}/decide`, { body: { approve: false } }); void approvals.reload(); }}>Từ chối</button>
        </div>
      ))}

      <h2 style={{ marginTop: 24 }}>Nhật ký lượt chạy</h2>
      <table>
        <thead><tr><th>Thời gian</th><th>Agent</th><th>Kích hoạt</th><th>Kết quả</th><th>LLM</th><th>Token</th></tr></thead>
        <tbody>
          {runs.data?.map((r) => (
            <tr key={r.id} onClick={() => setOpen(r.id === open ? null : r.id)} style={{ cursor: 'pointer' }}>
              <td>{when(r.started_at)}</td><td>{NAMES[r.agent_key] ?? r.agent_key}</td><td>{r.trigger}</td>
              <td><span className={`badge ${r.status === 'completed' ? 'ok' : r.status === 'failed' ? 'bad' : 'warn'}`}>{r.status}</span></td>
              <td>{r.provider}</td><td>{r.tokens_in}/{r.tokens_out}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {detail.data && open && (
        <div className="card" style={{ marginTop: 12 }}>
          <h2>Các bước</h2>
          {detail.data.steps.map((s) => (
            <div key={s.seq} style={{ marginBottom: 8 }}>
              <span className="badge">{s.kind}</span> {s.name}
              <pre style={{ whiteSpace: 'pre-wrap', fontSize: 12, margin: '4px 0' }}>{JSON.stringify({ input: s.input, output: s.output }, null, 1)}</pre>
            </div>
          ))}
        </div>
      )}
    </>
  );
}
