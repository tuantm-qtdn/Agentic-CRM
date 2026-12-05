import { apiAs, expect, loginPage, test, tokenFor, uniq } from './fixtures';

test('tạo cửa hàng mới chọn ngành Spa: có sẵn pipeline, tên gọi, trường nhạy cảm của ngành; ngành không đổi được', async ({ page, request, consoleErrors: _ }) => {
  const token = await tokenFor(request);
  const tag = uniq();
  await loginPage(page, token);
  await page.goto('/new-store');
  await expect(page.locator('.industry-cards [role=radio]')).toHaveCount(6);
  await page.locator('.industry-card-spa').click();
  await expect(page.locator('.industry-card-spa')).toHaveAttribute('aria-checked', 'true');
  await page.getByLabel('Tên cửa hàng').fill(`Spa Hoa ${tag}`);
  await page.getByRole('button', { name: 'Tạo cửa hàng' }).click();

  // Vào cửa hàng mới: tên gọi theo ngành trên menu
  await expect(page.locator('.brand-text')).toContainText(`Spa Hoa ${tag}`);
  await page.goto('/sales/pipeline');
  await expect(page.getByText('Đặt lịch trải nghiệm').first()).toBeVisible();

  // Cài đặt cửa hàng: ngành cố định, đang ở phiên bản mới nhất
  await page.goto('/admin/store');
  await expect(page.locator('.industry-name')).toHaveText('Spa và làm đẹp');
  await expect(page.getByRole('button', { name: /Áp bổ sung/ })).toHaveCount(0);

  // Trường nhạy cảm của gói
  await page.goto('/admin/custom-fields');
  await expect(page.locator('tr', { hasText: 'Dị ứng, lưu ý sức khỏe' })).toContainText('Nhạy cảm');

  // Cửa hàng cũ vẫn nguyên ngành bán lẻ
  const api = apiAs(request, token);
  expect((await api.get('/settings/industry')).industry).toBe('retail');
});
