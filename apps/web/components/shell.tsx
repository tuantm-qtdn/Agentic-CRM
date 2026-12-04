'use client';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
import { clearSession, getToken } from '@/lib/api';

const NAV = [
  ['/', 'Tổng quan'],
  ['/inbox', 'Hộp thư hợp nhất'],
  ['/contacts', 'Khách hàng'],
  ['/pipeline', 'Cơ hội bán hàng'],
  ['/orders', 'Đơn hàng & sản phẩm'],
  ['/tasks', 'Công việc'],
  ['/agents', 'AI Agent'],
  ['/integrations', 'Tích hợp'],
] as const;

export function Shell({ children }: { children: ReactNode }) {
  const path = usePathname();
  const router = useRouter();
  const [user, setUser] = useState<{ name: string; role: string } | null>(null);

  useEffect(() => {
    if (!getToken()) { router.replace('/login'); return; }
    setUser(JSON.parse(localStorage.getItem('crm_user') ?? 'null'));
  }, [router]);

  if (!user) return null;
  return (
    <div className="app">
      <nav className="side">
        <div className="logo">Agentic CRM</div>
        {NAV.map(([href, label]) => (
          <Link key={href} href={href} className={path === href || (href !== '/' && path.startsWith(href)) ? 'active' : ''}>{label}</Link>
        ))}
        <div className="foot">
          {user.name} · {user.role}
          <br />
          <a href="#" onClick={(e) => { e.preventDefault(); clearSession(); router.replace('/login'); }}>Đăng xuất</a>
        </div>
      </nav>
      <main className="main">{children}</main>
    </div>
  );
}
