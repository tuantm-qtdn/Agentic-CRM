import { apiAs, expect, loginPage, test, tokenFor, uniq } from './fixtures';

test('báo giá bằng câu lệnh: trợ lý tắt thì nút khóa kèm lời nhắc bật; bật thì tạo báo giá nháp đúng giá danh mục và báo dòng chưa tìm thấy', async ({ page, request, consoleErrors: _ }) => {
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
  // Trợ lý tắt: nút khóa, rê chuột thấy lời nhắc và link trang Agent AI (chủ cửa hàng), không báo lỗi
  const off = page.locator('.quote-ai-off');
  await expect(off).toBeDisabled();
  await off.hover({ force: true });
  await expect(page.locator('.ant-tooltip')).toContainText('Chủ cửa hàng bật Trợ lý nhân viên ở trang Agent AI');
  await expect(page.locator('.ant-tooltip').getByRole('link', { name: 'Mở trang Agent AI' })).toBeVisible();

  await api.patch('/agents/copilot', { autonomy: 'draft' });
  await page.reload();
  await page.getByRole('button', { name: 'Tạo bằng AI' }).click();
  const modal = page.locator('.ant-modal', { hasText: 'Tạo báo giá bằng AI' });
  await modal.getByLabel('Câu lệnh').fill(`báo giá cho chị Mai ${phone}: 1 may loc nuoc ${tag}, 3 loi loc ${tag}, 1 binh nong lanh, hiệu lực 10 ngày`);
  await modal.getByRole('button', { name: 'Tạo báo giá nháp' }).click();
  await expect(page.locator('.ant-message')).toContainText('Chưa tìm thấy: binh nong lanh');
  const drawer = page.locator('.quote-drawer');
  await expect(drawer).toContainText(`Chị Mai ${tag}`);
  await expect(drawer.locator('.quote-items .ant-table-row')).toHaveCount(2);
  await expect(drawer).toContainText('5.600.000');
  await expect(drawer.locator('.ant-drawer-title')).toContainText('Nháp');
  await api.patch('/agents/copilot', { autonomy: 'off' });
});

test('báo giá nội thất bằng câu lệnh: số lẻ "3,25 md", số lượng sau tên, giảm 5% (L5)', async ({ page, request, consoleErrors: _ }) => {
  const token = await tokenFor(request);
  const api = apiAs(request, token);
  const tag = uniq().replace(/\d/g, (d) => 'abcdefghij'[Number(d)]!);
  const phone = `09${String(Date.now()).slice(-8)}`;
  const settings = (await api.get('/commerce/settings')) as any;
  await api.patch('/commerce/settings', { quantityDecimals: { ...(settings.quantityDecimals ?? {}), md: 2 } });
  await api.post('/products', { sku: `TBD-${tag}`, name: `Tủ bếp dưới ${tag}`, unit: 'md', priceVnd: 4_000_000, vatRate: 0, trackStock: false });
  await api.post('/products', { sku: `TBT-${tag}`, name: `Tủ bếp trên bóng gương ${tag}`, unit: 'md', priceVnd: 3_500_000, vatRate: 0, trackStock: false });
  await api.post('/products', { sku: `MDB-${tag}`, name: `Mặt đá bếp granite ${tag}`, unit: 'md', priceVnd: 2_000_000, vatRate: 0, trackStock: false });
  await api.post('/products', { sku: `MHM-${tag}`, name: `Máy hút mùi âm tủ ${tag}`, unit: 'cái', priceVnd: 6_000_000, vatRate: 0, openingStock: 5 });
  await api.post('/contacts', { fullName: `Anh Hùng ${tag}`, phone });
  await api.patch('/agents/copilot', { autonomy: 'draft' });

  await loginPage(page, token);
  await page.goto('/sales/quotes');
  await page.getByRole('button', { name: 'Tạo bằng AI' }).click();
  const modal = page.locator('.ant-modal', { hasText: 'Tạo báo giá bằng AI' });
  await modal.getByLabel('Câu lệnh').fill(`báo giá cho anh Hùng ${phone}: tủ bếp dưới ${tag} 3,25 md, mặt đá ${tag} 3,25 md, 1 máy hút mùi ${tag}, giảm 5%`);
  await modal.getByRole('button', { name: 'Tạo báo giá nháp' }).click();
  const drawer = page.locator('.quote-drawer');
  await expect(drawer).toContainText(`Anh Hùng ${tag}`);
  const rows = drawer.locator('.quote-items .ant-table-row');
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0)).toContainText(`Tủ bếp dưới ${tag}`);
  await expect(rows.nth(0)).toContainText('3,25');
  await expect(rows.nth(1)).toContainText(`Mặt đá bếp granite ${tag}`);
  await expect(rows.nth(2)).toContainText(`Máy hút mùi âm tủ ${tag}`);
  // (4.000.000 + 2.000.000) x 3,25 + 6.000.000 = 25.500.000, giảm 5% = 24.225.000
  await expect(drawer).toContainText('24.225.000');
  await api.patch('/agents/copilot', { autonomy: 'off' });
});
