import { apiAs, expect, loginPage, test, tokenFor, uniq } from './fixtures';

test('báo giá bằng câu lệnh: trợ lý tắt thì báo bật; bật thì tạo báo giá nháp đúng giá danh mục và báo dòng chưa tìm thấy', async ({ page, request, consoleErrors: _ }) => {
  const token = await tokenFor(request);
  const api = apiAs(request, token);
  // Tên chỉ có chữ để câu lệnh tách số lượng không nhầm với số trong tên
  const tag = uniq().replace(/\d/g, (d) => 'abcdefghij'[Number(d)]!);
  const phone = `09${String(Date.now()).slice(-8)}`;
  await api.post('/products', { sku: `MLN-${tag}`, name: `Máy lọc nước ${tag}`, priceVnd: 5_000_000, vatRate: 10, openingStock: 5 });
  await api.post('/products', { sku: `LL-${tag}`, name: `Lõi lọc ${tag}`, priceVnd: 200_000, vatRate: 10, openingStock: 50 });
  await api.post('/contacts', { fullName: `Chị Mai ${tag}`, phone });
  await api.patch('/agents/copilot', { autonomy: 'off' });

  await loginPage(page, token);
  await page.goto('/sales/quotes');
  await page.getByRole('button', { name: 'Tạo bằng AI' }).click();
  const modal = page.locator('.ant-modal', { hasText: 'Tạo báo giá bằng AI' });
  await modal.getByLabel('Câu lệnh').fill(`báo giá cho chị Mai ${phone}: 1 may loc nuoc ${tag}, 3 loi loc ${tag}, 1 binh nong lanh, hiệu lực 10 ngày`);
  await modal.getByRole('button', { name: 'Tạo báo giá nháp' }).click();
  await expect(page.locator('.ant-message')).toContainText('Trợ lý AI đang tắt');

  await api.patch('/agents/copilot', { autonomy: 'draft' });
  await modal.getByRole('button', { name: 'Tạo báo giá nháp' }).click();
  await expect(page.locator('.ant-message')).toContainText('Chưa tìm thấy: binh nong lanh');
  const drawer = page.locator('.quote-drawer');
  await expect(drawer).toContainText(`Chị Mai ${tag}`);
  await expect(drawer.locator('.quote-items .ant-table-row')).toHaveCount(2);
  await expect(drawer).toContainText('5.600.000');
  await expect(drawer.locator('.ant-drawer-title')).toContainText('Nháp');
  await api.patch('/agents/copilot', { autonomy: 'off' });
});
