'use client';
import { useCallback, useState } from 'react';
import { api, when } from '@/lib/api';
import { useApi } from '@/lib/use-api';
import { useRealtime } from '@/lib/realtime';

interface Conv { id: string; channel: string; status: string; last_message_at: string; full_name: string; contact_id: string }
interface Msg { id: string; direction: 'in' | 'out'; sender_type: string; text: string; status: string; created_at: string }

const STATUS: Record<string, string> = { open: 'Đang mở', pending: 'Chờ nhân viên', closed: 'Đã đóng' };

/** Hộp thư hợp nhất: Zalo, Messenger, webchat... AI agent trả lời hoặc soạn nháp, nhân viên duyệt/tiếp quản. */
export default function Inbox() {
  const convs = useApi<Conv[]>('/conversations');
  const [sel, setSel] = useState<string | null>(null);
  const msgs = useApi<Msg[]>(sel ? `/conversations/${sel}/messages` : null);
  const [text, setText] = useState('');
  const [sim, setSim] = useState('Shop ơi kem chống nắng giá bao nhiêu?');
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(() => { void convs.reload(); void msgs.reload(); }, [convs, msgs]);
  useRealtime(useCallback((e: { type: string }) => { if (e.type.startsWith('conversation.')) refresh(); }, [refresh]));

  const run = (fn: () => Promise<unknown>) => async () => { try { setError(null); await fn(); setTimeout(refresh, 400); } catch (e) { setError((e as Error).message); } };
  const current = convs.data?.find((c) => c.id === sel);

  return (
    <>
      <h1>Hộp thư hợp nhất</h1>
      <div className="row card" style={{ marginBottom: 12 }}>
        <span className="muted">Thử như khách nhắn Zalo:</span>
        <input value={sim} onChange={(e) => setSim(e.target.value)} style={{ flex: 1 }} />
        <button className="ghost" onClick={run(async () => { const r = await api<{ conversationId: string }>('/dev/simulate-inbound', { body: { text: sim, displayName: 'Khách demo' } }); setSel(r.conversationId); })}>Gửi thử</button>
      </div>
      {error && <div className="error">{error}</div>}
      <div className="inbox">
        <div className="card list" style={{ padding: 0 }}>
          {convs.data?.map((c) => (
            <div key={c.id} className={`item ${c.id === sel ? 'sel' : ''}`} onClick={() => setSel(c.id)}>
              <b>{c.full_name}</b> <span className="badge">{c.channel}</span>
              <div className="muted">{STATUS[c.status] ?? c.status} · {when(c.last_message_at)}</div>
            </div>
          ))}
          {convs.data?.length === 0 && <div className="item muted">Chưa có hội thoại. Bấm “Gửi thử” để giả lập khách nhắn.</div>}
        </div>
        <div className="card thread">
          {!current ? <span className="muted">Chọn một hội thoại</span> : (
            <>
              <div className="row">
                <h2 style={{ margin: 0 }}>{current.full_name}</h2>
                <span className="badge">{STATUS[current.status]}</span>
                <span style={{ marginLeft: 'auto' }} />
                {current.status !== 'closed' && <button className="ghost" onClick={run(() => api(`/conversations/${current.id}/status`, { body: { status: 'closed' } }))}>Đóng</button>}
                {current.status !== 'open' && <button className="ghost" onClick={run(() => api(`/conversations/${current.id}/status`, { body: { status: 'open' } }))}>Mở lại cho AI</button>}
              </div>
              <div className="msgs">
                {msgs.data?.map((m) => (
                  <div key={m.id} className={`msg ${m.status === 'draft' ? 'draft' : m.direction}`}>
                    {m.status === 'draft' && <div><b>Nháp của AI</b> (chưa gửi)</div>}
                    {m.text}
                    <div style={{ fontSize: 11, opacity: 0.7 }}>{m.sender_type === 'agent' ? 'AI' : m.sender_type === 'user' ? 'Nhân viên' : 'Khách'} · {m.status} · {when(m.created_at)}</div>
                    {m.status === 'draft' && <button style={{ marginTop: 6 }} onClick={run(() => api(`/messages/${m.id}/send-draft`, { body: {} }))}>Duyệt & gửi</button>}
                  </div>
                ))}
              </div>
              <div className="row">
                <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Nhập trả lời (AI sẽ nhường 30 phút)" style={{ flex: 1 }} />
                <button disabled={!text} onClick={run(async () => { await api(`/conversations/${current.id}/reply`, { body: { text } }); setText(''); })}>Gửi</button>
              </div>
            </>
          )}
        </div>
      </div>
    </>
  );
}
