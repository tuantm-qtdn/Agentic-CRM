'use client';
import { useState } from 'react';
import { api, vnd } from '@/lib/api';
import { useApi } from '@/lib/use-api';

interface Deal { id: string; title: string; amount_vnd: string; stage_id: string }
interface Stage { id: string; name: string; is_lost: boolean; deals: Deal[] }

export default function Pipeline() {
  const pipelines = useApi<{ id: string; name: string }[]>('/pipelines');
  const pid = pipelines.data?.[0]?.id;
  const board = useApi<Stage[]>(pid ? `/pipelines/${pid}/board` : null);
  const contacts = useApi<{ id: string; full_name: string }[]>('/contacts');
  const [form, setForm] = useState({ title: '', contactId: '', amountVnd: '' });
  const [error, setError] = useState<string | null>(null);

  const move = async (deal: Deal, stage: Stage) => {
    try {
      const lostReason = stage.is_lost ? prompt('Lý do thua?') ?? undefined : undefined;
      await api(`/deals/${deal.id}/stage`, { body: { stageId: stage.id, lostReason } });
      void board.reload();
    } catch (e) { setError((e as Error).message); }
  };

  return (
    <>
      <h1>Cơ hội bán hàng</h1>
      <form className="row card" style={{ marginBottom: 12 }} onSubmit={async (e) => {
        e.preventDefault();
        try { await api('/deals', { body: { title: form.title, contactId: form.contactId, pipelineId: pid, amountVnd: Number(form.amountVnd || 0) } }); setForm({ title: '', contactId: '', amountVnd: '' }); void board.reload(); } catch (err) { setError((err as Error).message); }
      }}>
        <input required placeholder="Tên cơ hội" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />
        <select required value={form.contactId} onChange={(e) => setForm({ ...form, contactId: e.target.value })}>
          <option value="">Chọn khách</option>
          {contacts.data?.map((c) => <option key={c.id} value={c.id}>{c.full_name}</option>)}
        </select>
        <input placeholder="Giá trị (đ)" value={form.amountVnd} onChange={(e) => setForm({ ...form, amountVnd: e.target.value })} />
        <button type="submit" disabled={!pid}>Thêm cơ hội</button>
      </form>
      {error && <div className="error">{error}</div>}
      <div className="board">
        {board.data?.map((s, i) => (
          <div key={s.id} className="col">
            <h2>{s.name} <span className="muted">({s.deals.length})</span></h2>
            {s.deals.map((d) => (
              <div key={d.id} className="deal">
                <b>{d.title}</b>
                <div className="muted">{vnd(d.amount_vnd)}</div>
                <div className="row" style={{ marginTop: 6 }}>
                  {i > 0 && <button className="ghost" onClick={() => move(d, board.data![i - 1])}>←</button>}
                  {i < board.data!.length - 1 && <button className="ghost" onClick={() => move(d, board.data![i + 1])}>→</button>}
                </div>
              </div>
            ))}
          </div>
        ))}
      </div>
    </>
  );
}
