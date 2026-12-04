'use client';

const rawApi = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000';
/** Render chỉ truyền host (không scheme) khi dùng fromService: tự thêm https://. */
export const API_URL = /^https?:\/\//.test(rawApi) ? rawApi : `https://${rawApi}`;

export function getToken(): string | null {
  return typeof window === 'undefined' ? null : localStorage.getItem('crm_token');
}

export function setSession(token: string, user: unknown) {
  localStorage.setItem('crm_token', token);
  localStorage.setItem('crm_user', JSON.stringify(user));
}

export function clearSession() {
  localStorage.removeItem('crm_token');
  localStorage.removeItem('crm_user');
}

export class ApiError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

/** Gọi REST api/v1 kèm token; 401 thì quay về trang đăng nhập. */
export async function api<T = unknown>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const res = await fetch(`${API_URL}/api/v1${path}`, {
    method: init.method ?? (init.body ? 'POST' : 'GET'),
    headers: { 'content-type': 'application/json', ...(getToken() ? { authorization: `Bearer ${getToken()}` } : {}) },
    body: init.body ? JSON.stringify(init.body) : undefined,
  });
  if (res.status === 401 && typeof window !== 'undefined' && !path.startsWith('/auth/')) {
    clearSession();
    window.location.href = '/login';
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, (data as { error?: string }).error ?? `Lỗi ${res.status}`);
  return data as T;
}

export const vnd = (n: number | string) => `${Number(n).toLocaleString('vi-VN')}đ`;
export const when = (s?: string | null) => (s ? new Date(s).toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' }) : '');
