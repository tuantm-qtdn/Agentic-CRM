import { API_URL } from '../playwright.config';
import { apiAs, expect, loginPage, test, tokenFor, uniq } from './fixtures';

test('tệp Telegram: ảnh và PDF khách gửi mở được trong hộp thư và hồ sơ khách; nút Đang trực / Tạm vắng', async ({ page, request, consoleErrors: _ }) => {
  const token = await tokenFor(request);
  const api = apiAs(request, token);
  const me = await api.get('/auth/me');
  const u = uniq();
  const r = await request.post(`${API_URL}/webhooks/messaging/mock-telegram/${me.tenantId}`, {
    data: { userId: `tg-media-${u}`, name: `Khách tệp ${u}`, text: 'gửi shop ảnh mẫu',
      attachments: [{ type: 'image', mediaId: `mock-anh-${u}` }, { type: 'file', name: 'bao-gia.pdf', mediaId: `mock-pdf-${u}` }] },
  });
  expect(r.ok(), await r.text()).toBeTruthy();

  await loginPage(page, token);
  await page.goto('/inbox');
  await page.getByRole('searchbox', { name: 'Tìm hội thoại' }).fill(u);
  await page.getByRole('searchbox', { name: 'Tìm hội thoại' }).press('Enter');
  await page.locator('.conv-item', { hasText: `Khách tệp ${u}` }).click();
  const chat = page.locator('.inbox-chat');
  await expect(chat.getByRole('img', { name: `mock-anh-${u}.png` })).toBeVisible({ timeout: 20_000 });
  await expect(chat.locator('.auth-file', { hasText: 'bao-gia.pdf' })).toBeVisible();

  // Trạng thái trực
  const toggle = page.locator('.presence-toggle .ant-switch');
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  await toggle.click();
  await expect(page.locator('.ant-message')).toContainText('Tạm vắng');
  await expect(toggle).toHaveAttribute('aria-checked', 'false');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-checked', 'true');

  // Hồ sơ khách: tab Tệp đính kèm có tệp vừa tải
  await chat.getByRole('link', { name: `Khách tệp ${u}` }).click();
  await page.getByRole('tab', { name: 'Tệp đính kèm' }).click();
  await expect(page.getByText('bao-gia.pdf')).toBeVisible();
});

test('nhật ký webhook: webhook sai chữ ký hiện "Sai chữ ký"; nút Kiểm tra kết nối giả lập', async ({ page, request, consoleErrors: _ }) => {
  const token = await tokenFor(request);
  const me = await apiAs(request, token).get('/auth/me');
  const bad = await request.post(`${API_URL}/webhooks/messaging/mock-zalo/${me.tenantId}`, { headers: { 'x-mock-signature': 'sai' }, data: { userId: `sai-${uniq()}`, text: 'x' } });
  expect(bad.status()).toBe(403);

  await loginPage(page, token);
  await page.goto('/integrations');
  await page.getByText('Cài đặt nâng cao và nhật ký webhook', { exact: true }).click();
  const logs = page.locator('.webhook-logs');
  await logs.locator('.ant-select', { hasText: 'Kết quả' }).click();
  await page.locator('.ant-select-item-option', { hasText: 'Sai chữ ký' }).click();
  const row = logs.locator('.ant-table-row').first();
  await expect(row).toContainText('Sai chữ ký');
  await expect(row).toContainText('mock-zalo');

  await page.locator('.integrations-messaging tr', { hasText: 'mock-telegram' }).getByRole('button', { name: 'Kiểm tra' }).click();
  await expect(page.locator('.ant-message')).toContainText('luôn sẵn sàng');
});
