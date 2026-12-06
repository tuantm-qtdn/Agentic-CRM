import { apiAs, expect, loginPage, test, tokenFor, uniq } from './fixtures';

test('thêm khách bằng form, tìm không dấu, sửa hồ sơ, xem lịch sử thay đổi', async ({ page, request, consoleErrors: _ }) => {
  await loginPage(page, await tokenFor(request));
  const name = `Phạm Thị Ngọc ${uniq()}`;
  await page.goto('/contacts');
  await page.getByRole('button', { name: /Thêm khách/ }).click();
  const drawer = page.locator('.ant-drawer');
  await drawer.locator('#fullName').fill(name);
  await drawer.locator('#phone').fill(`09${String(Date.now()).slice(-8)}`);
  await drawer.getByRole('button', { name: 'Lưu' }).click();
  await expect(drawer).toBeHidden();

  // Tìm không dấu, trạng thái tìm nằm trên URL
  await page.getByPlaceholder('Tìm khách hàng').fill(name.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase());
  await page.getByPlaceholder('Tìm khách hàng').press('Enter');
  await expect(page).toHaveURL(/q=pham/);
  await expect(page.locator('.ant-table-row')).toHaveCount(1);
  await page.getByRole('link', { name }).click();

  await expect(page.getByRole('heading', { name })).toBeVisible();
  await page.getByRole('button', { name: 'Sửa' }).click();
  await page.locator('.ant-drawer #tags').fill('vip');
  await page.locator('.ant-drawer #tags').press('Enter');
  await page.locator('.ant-drawer').getByRole('button', { name: 'Lưu' }).click();
  await expect(page.locator('.ant-drawer')).toBeHidden();
  await expect(page.locator('.ant-descriptions').getByText('vip')).toBeVisible();

  await page.getByRole('tab', { name: 'Lịch sử thay đổi' }).click();
  await expect(page).toHaveURL(/tab=history/);
  await expect(page.getByRole('cell', { name: 'Sửa khách' })).toBeVisible();
  await page.getByRole('cell', { name: 'Sửa khách' }).click();
  await expect(page.locator('.ant-drawer').getByRole('cell', { name: 'Nhãn' })).toBeVisible();
});

test('danh sách phân trang và sắp xếp phía server, giữ trạng thái khi tải lại', async ({ page, request, consoleErrors: _ }) => {
  const token = await tokenFor(request);
  const api = apiAs(request, token);
  const tag = `pt${uniq()}`;
  for (let i = 0; i < 25; i++) await api.post('/contacts', { fullName: `Khách phân trang ${String(i).padStart(2, '0')}`, tags: [tag] });
  await loginPage(page, token);
  await page.goto(`/contacts?tag=${tag}&pageSize=20&sort=full_name:asc`);
  await expect(page.getByText('25 bản ghi')).toBeVisible();
  await expect(page.locator('.ant-table-row')).toHaveCount(20);
  await page.getByRole('button', { name: 'Trang 2' }).first().click();
  await expect(page).toHaveURL(/page=2/);
  await expect(page.locator('.ant-table-row')).toHaveCount(5);
  await page.reload();
  await expect(page.locator('.ant-table-row').first()).toContainText('Khách phân trang 20');
});

test('hồ sơ mở từ URL có thể thử lại sau khi API quá thời gian', async ({ page, request, consoleErrors: _ }) => {
  test.setTimeout(45_000);
  const token = await tokenFor(request);
  const name = `Khách thử tải lại ${uniq()}`;
  const contact = await apiAs(request, token).post('/contacts', { fullName: name });
  const url = `**/api/v1/contacts/${contact.id}`;
  await loginPage(page, token);
  await page.route(url, () => {});
  await page.goto(`/contacts/${contact.id}`);

  await expect(page.locator('.crumb')).toContainText('Chi tiết khách hàng');
  await expect(page.locator('main .ant-skeleton')).toBeVisible();
  await expect(page.getByText('Máy chủ phản hồi quá lâu. Vui lòng thử lại.')).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('main .ant-skeleton')).toHaveCount(0);

  await page.unroute(url);
  await page.getByRole('button', { name: 'Thử lại' }).click();
  await expect(page.getByRole('heading', { name })).toBeVisible();
  await expect(page.locator('.crumb')).toContainText(name);
});
