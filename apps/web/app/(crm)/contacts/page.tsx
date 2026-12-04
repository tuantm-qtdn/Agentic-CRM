'use client';
import Link from 'next/link';
import { useState } from 'react';
import { api, when } from '@/lib/api';
import { useApi } from '@/lib/use-api';

interface Contact { id: string; full_name: string; phone: string | null; email: string | null; tags: string[]; created_at: string }

export default function Contacts() {
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const list = useApi<Contact[]>(`/contacts${query ? `?q=${encodeURIComponent(query)}` : ''}`);
  const [form, setForm] = useState({ fullName: '', phone: '', email: '' });
  const [error, setError] = useState<string | null>(null);

  async function create(e: React.FormEvent) {
    e.preventDefault();
    try {
      await api('/contacts', { body: { fullName: form.fullName, phone: form.phone || undefined, email: form.email || undefined } });
      setForm({ fullName: '', phone: '', email: '' });
      void list.reload();
    } catch (err) { setError((err as Error).message); }
  }

  return (
    <>
      <h1>Khách hàng</h1>
      <div className="row" style={{ marginBottom: 12 }}>
        <input placeholder="Tìm tên (có/không dấu), SĐT, email" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && setQuery(q)} style={{ width: 340 }} />
        <button className="ghost" onClick={() => setQuery(q)}>Tìm</button>
      </div>
      <form className="row card" onSubmit={create} style={{ marginBottom: 12 }}>
        <input required placeholder="Họ tên" value={form.fullName} onChange={(e) => setForm({ ...form, fullName: e.target.value })} />
        <input placeholder="SĐT" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} />
        <input placeholder="Email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
        <button type="submit">Thêm khách</button>
      </form>
      {(error || list.error) && <div className="error">{error ?? list.error}</div>}
      <table>
        <thead><tr><th>Họ tên</th><th>SĐT</th><th>Email</th><th>Ngày tạo</th></tr></thead>
        <tbody>
          {list.data?.map((c) => (
            <tr key={c.id}><td><Link href={`/contacts/${c.id}`}>{c.full_name}</Link></td><td>{c.phone}</td><td>{c.email}</td><td>{when(c.created_at)}</td></tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
