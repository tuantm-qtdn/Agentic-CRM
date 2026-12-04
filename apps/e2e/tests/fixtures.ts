import { test as base, expect, type APIRequestContext, type Page } from '@playwright/test';
import { API_URL } from '../playwright.config';

export const OWNER = 'chu@shop-demo.vn';
export const TENANT = 'shop-demo';

/** Đăng nhập dev qua API, trả token. */
export async function tokenFor(request: APIRequestContext, email = OWNER) {
  const r = await request.post(`${API_URL}/api/v1/auth/dev-login`, { data: { tenantSlug: TENANT, email } });
  expect(r.ok(), await r.text()).toBeTruthy();
  return (await r.json()).token as string;
}

/** Gọi API với token (để chuẩn bị dữ liệu nhanh, không qua giao diện). */
export function apiAs(request: APIRequestContext, token: string) {
  const headers = { Authorization: `Bearer ${token}` };
  const ok = async (p: Promise<import('@playwright/test').APIResponse>) => { const r = await p; expect(r.ok(), await r.text()).toBeTruthy(); return r.status() === 204 ? null : r.json(); };
  return {
    get: (path: string, params?: Record<string, string>) => ok(request.get(`${API_URL}/api/v1${path}`, { headers, params })),
    post: (path: string, data: unknown) => ok(request.post(`${API_URL}/api/v1${path}`, { headers, data })),
    put: (path: string, data: unknown) => ok(request.put(`${API_URL}/api/v1${path}`, { headers, data })),
    patch: (path: string, data: unknown) => ok(request.patch(`${API_URL}/api/v1${path}`, { headers, data })),
    del: (path: string) => ok(request.delete(`${API_URL}/api/v1${path}`, { headers })),
  };
}

/** Mở trình duyệt đã đăng nhập sẵn (đặt token vào localStorage trước khi trang chạy). */
export async function loginPage(page: Page, token: string) {
  await page.addInitScript((t) => localStorage.setItem('crm_token', t), token);
}

/** Lỗi console/JS trên trang: test nào cũng kiểm không có. */
export const test = base.extend<{ consoleErrors: string[] }>({
  consoleErrors: async ({ page }, use) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
    await use(errors);
    expect(errors, 'Không được có lỗi JavaScript trên trang').toEqual([]);
  },
});
export { expect };

export const uniq = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
