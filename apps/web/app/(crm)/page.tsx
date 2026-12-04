'use client';
import { useApi } from '@/lib/use-api';
import { vnd } from '@/lib/api';

interface Dash { contacts: number; leads: number; openDeals: number; orders: number; paidRevenueVnd: number; pendingConversations: number; pendingApprovals: number; openTasks: number }

export default function Dashboard() {
  const { data, error } = useApi<Dash>('/dashboard');
  const stats: [string, string | number][] = data ? [
    ['Khách hàng', data.contacts], ['Lead', data.leads], ['Cơ hội', data.openDeals], ['Đơn hàng', data.orders],
    ['Doanh thu đã thu', vnd(data.paidRevenueVnd)], ['Hội thoại chờ người', data.pendingConversations],
    ['Agent chờ duyệt', data.pendingApprovals], ['Việc đang mở', data.openTasks],
  ] : [];
  return (
    <>
      <h1>Tổng quan</h1>
      {error && <div className="error">{error}</div>}
      <div className="grid cards">
        {stats.map(([k, v]) => <div key={k} className="card stat"><div className="k">{k}</div><div className="v">{v}</div></div>)}
      </div>
    </>
  );
}
