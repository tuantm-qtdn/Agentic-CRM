import { apiAs, expect, loginPage, test, tokenFor, uniq } from './fixtures';

test('sản phẩm: thêm có tồn đầu, nhập kho, kiểm kho có lý do, xem lịch sử nhập xuất, tìm không dấu', async ({ page, request, consoleErrors: _ }) => {
  const token = await tokenFor(request);
  const u = uniq();
  const sku = `VT-${u}`.toUpperCase();
  await loginPage(page, token);
  await page.goto('/products');

  await page.getByRole('button', { name: 'Thêm sản phẩm' }).click();
  const form = page.locator('.ant-drawer', { hasText: 'Thêm sản phẩm' });
  await form.getByLabel('Mã SKU').fill(sku);
  await form.getByLabel('Tên sản phẩm').fill(`Ván trượt gỗ ${u}`);
  await form.getByLabel('Giá bán (₫)').fill('850000');
  await form.getByLabel('Giá vốn (₫)').fill('500000');
  await form.getByLabel('Tồn đầu').fill('5');
  await form.getByRole('button', { name: 'Lưu' }).click();

  const drawer = page.locator('.product-drawer');
  await expect(drawer.locator('.ant-drawer-title')).toContainText(`Ván trượt gỗ ${u}`);
  await expect(drawer).toContainText('500.000');
  await drawer.getByRole('tab', { name: 'Tồn theo chi nhánh' }).click();
  await expect(drawer.locator('.stock-levels .ant-table-row').first()).toContainText('5');

  // Nhập kho thêm 10
  await drawer.getByRole('button', { name: 'Nhập kho' }).click();
  const receive = page.locator('.ant-modal', { hasText: 'Nhập kho' });
  await receive.getByLabel(/Số lượng/).fill('10');
  await receive.getByLabel('Ghi chú').fill('Lô hàng tháng 12');
  await receive.getByRole('button', { name: 'Lưu' }).click();
  await expect(drawer.locator('.stock-levels .ant-table-row').first()).toContainText('15');

  // Kiểm kho: bắt lý do, điều chỉnh về 12
  await drawer.getByRole('button', { name: 'Kiểm kho' }).click();
  const adjust = page.locator('.ant-modal', { hasText: 'Kiểm kho' });
  await adjust.getByLabel('Số đếm thực tế').fill('12');
  await adjust.getByRole('button', { name: 'Lưu' }).click();
  await expect(adjust).toContainText('Ghi lý do');
  await adjust.getByLabel('Lý do').fill('Kiểm kho cuối tháng, hỏng 3');
  await adjust.getByRole('button', { name: 'Lưu' }).click();
  await expect(drawer.locator('.stock-levels .ant-table-row').first()).toContainText('12');

  await drawer.getByRole('tab', { name: 'Nhập xuất' }).click();
  const moves = drawer.locator('.stock-movements .ant-table-row');
  await expect(moves).toHaveCount(3);
  await expect(moves.nth(0)).toContainText('Kiểm kho');
  await expect(moves.nth(0)).toContainText('-3');
  await expect(moves.nth(1)).toContainText('+10');
  await expect(moves.nth(2)).toContainText('Tồn đầu');

  // Tìm không dấu trên danh sách
  await page.locator('.ant-drawer-close').click();
  await expect(drawer).toBeHidden();
  await page.getByPlaceholder('Tên (gõ không dấu được) hoặc mã SKU').fill(`van truot go ${u}`);
  await page.getByPlaceholder('Tên (gõ không dấu được) hoặc mã SKU').press('Enter');
  await expect(page.locator('.ant-table-row')).toHaveCount(1);
  await expect(page.locator('.ant-table-row')).toContainText(sku);
});

test('cài đặt sản phẩm và kho: thêm danh mục, đổi ngưỡng sắp hết; sản phẩm ít hàng hiện ở nút Sắp hết', async ({ page, request, consoleErrors: _ }) => {
  const token = await tokenFor(request);
  const api = apiAs(request, token);
  const u = uniq();
  const before = await api.get('/commerce/settings');
  try {
    await loginPage(page, token);
    await page.goto('/admin/sales');
    await page.getByRole('tab', { name: 'Sản phẩm & kho' }).click();
    await page.locator('.product-categories').getByRole('button', { name: 'Thêm danh mục' }).click();
    const d = page.locator('.ant-drawer', { hasText: 'Thêm danh mục' });
    await d.getByLabel('Tên danh mục').fill(`Đồ chơi ${u}`);
    await d.getByRole('button', { name: 'Lưu' }).click();
    await expect(page.locator('.product-categories')).toContainText(`Đồ chơi ${u}`);
    const threshold = page.locator('.commerce-settings').getByLabel('Báo sắp hết khi tồn có thể bán còn');
    await threshold.fill('9');
    await page.locator('.commerce-settings').getByRole('button', { name: 'Lưu' }).click();
    await expect(page.locator('.ant-message')).toContainText('Đã lưu cấu hình');

    await api.post('/products', { sku: `LOW-${u}`, name: `Vợt cầu lông ${u}`, priceVnd: 300_000, openingStock: 8 });
    await page.goto('/products');
    await page.getByRole('button', { name: /Sắp hết \(≤ 9\)/ }).click();
    // Tìm đúng sản phẩm vừa tạo: DB dùng lại qua nhiều lượt chạy có thể có nhiều trang hàng sắp hết
    await page.getByPlaceholder(/Tên \(gõ không dấu/).fill(`Vợt cầu lông ${u}`);
    await page.getByPlaceholder(/Tên \(gõ không dấu/).press('Enter');
    await expect(page.locator('.ant-table-row', { hasText: `Vợt cầu lông ${u}` })).toBeVisible();
    await expect(page.locator('.ant-table-row', { hasText: `Vợt cầu lông ${u}` })).toContainText('Sắp hết · 8');
  } finally {
    await api.patch('/commerce/settings', before);
  }
});
