import { defineConfig, devices } from '@playwright/test';

/**
 * Test giao diện đầu-cuối (K4). Playwright tự bật server API (đã build) và web (Vite dev) trên cổng riêng,
 * dùng DB test (E2E_DATABASE_URL, mặc định TEST_DATABASE_URL), migrate + seed dữ liệu demo khi khởi động.
 * Chạy: pnpm build && TEST_DATABASE_URL=... pnpm e2e
 */
const API_PORT = Number(process.env.E2E_API_PORT ?? 4100);
const WEB_PORT = Number(process.env.E2E_WEB_PORT ?? 4101);
const DB = process.env.E2E_DATABASE_URL ?? process.env.TEST_DATABASE_URL;
if (!DB) throw new Error('Cần E2E_DATABASE_URL hoặc TEST_DATABASE_URL để chạy test giao diện');

export const API_URL = `http://localhost:${API_PORT}`;
const CI = !!process.env.CI;

export default defineConfig({
  testDir: './tests',
  fullyParallel: false,
  workers: 1, // dùng chung một DB và một tenant demo
  forbidOnly: CI,
  retries: CI ? 1 : 0,
  timeout: 30_000,
  expect: { timeout: 7_000 },
  reporter: CI ? [['github'], ['html', { open: 'never' }]] : [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: `http://localhost:${WEB_PORT}`,
    locale: 'vi-VN',
    timezoneId: 'Asia/Ho_Chi_Minh',
    colorScheme: 'light',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    ...devices['Desktop Chrome'],
    viewport: { width: 1440, height: 900 },
  },
  webServer: [
    {
      command: 'node ../server/dist/main.js',
      url: `${API_URL}/readyz`,
      reuseExistingServer: !CI,
      timeout: 60_000,
      env: {
        APP_ENV: 'dev', PORT: String(API_PORT), DATABASE_URL: DB, MIGRATE_ON_START: 'true', SEED_DEMO: 'true',
        AUTH_DEV_SECRET: 'e2e-secret', SERVICES: 'all', EMBED_WORKERS: 'true', LLM_CHAIN: 'mock', LOG_LEVEL: 'warn',
        CORS_ORIGINS: `http://localhost:${WEB_PORT}`, PUBLIC_BASE_URL: `http://localhost:${API_PORT}`, WEB_BASE_URL: `http://localhost:${WEB_PORT}`, SELF_SIGNUP: 'true',
        // Khóa giả chỉ dùng cho test: mã hóa secret tích hợp do chủ cửa hàng nhập
        INTEGRATION_SECRET_KEY: Buffer.alloc(32, 1).toString('base64'),
      },
    },
    {
      command: `pnpm --filter @crm/web exec vite --port ${WEB_PORT} --strictPort`,
      url: `http://localhost:${WEB_PORT}`,
      reuseExistingServer: !CI,
      timeout: 60_000,
      env: { VITE_API_URL: API_URL, VITE_DEV_LOGIN: 'true' },
    },
  ],
});
