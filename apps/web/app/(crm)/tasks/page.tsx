'use client';
import { useState } from 'react';
import { api, when } from '@/lib/api';
import { useApi } from '@/lib/use-api';

interface Task { id: string; title: string; due_at: string | null; status: string; created_by_type: string }

export default function Tasks() {
  const list = useApi<Task[]>('/tasks');
  const [title, setTitle] = useState('');
  return (
    <>
      <h1>Công việc</h1>
      <form className="row card" style={{ marginBottom: 12 }} onSubmit={async (e) => { e.preventDefault(); await api('/tasks', { body: { title } }); setTitle(''); void list.reload(); }}>
        <input required placeholder="Việc cần làm" value={title} onChange={(e) => setTitle(e.target.value)} style={{ flex: 1 }} />
        <button type="submit">Thêm</button>
      </form>
      <table>
        <thead><tr><th>Việc</th><th>Hạn</th><th>Tạo bởi</th><th /></tr></thead>
        <tbody>
          {list.data?.map((t) => (
            <tr key={t.id}>
              <td>{t.title}</td><td>{when(t.due_at)}</td><td>{t.created_by_type === 'agent' ? 'AI' : t.created_by_type}</td>
              <td><button className="ghost" onClick={async () => { await api(`/tasks/${t.id}/done`, { body: {} }); void list.reload(); }}>Xong</button></td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
