'use client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api, setSession } from '@/lib/api';

/** Đăng nhập dev/demo. Production chuyển sang Keycloak (OIDC). */
export default function LoginPage() {
  const router = useRouter();
  const [tenantSlug, setTenant] = useState('shop-demo');
  const [email, setEmail] = useState('chu@shop-demo.vn');
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    try {
      const r = await api<{ token: string; user: unknown }>('/auth/dev-login', { body: { tenantSlug, email } });
      setSession(r.token, r.user);
      router.replace('/');
    } catch (err) { setError((err as Error).message); }
  }

  return (
    <div className="login">
      <form className="card" onSubmit={submit}>
        <h1>Đăng nhập Agentic CRM</h1>
        <label>Mã cửa hàng<br /><input value={tenantSlug} onChange={(e) => setTenant(e.target.value)} style={{ width: '100%' }} /></label>
        <label>Email<br /><input value={email} onChange={(e) => setEmail(e.target.value)} style={{ width: '100%' }} /></label>
        {error && <div className="error">{error}</div>}
        <button type="submit">Đăng nhập</button>
        <span className="muted">Môi trường demo: đăng nhập không cần mật khẩu.</span>
      </form>
    </div>
  );
}
