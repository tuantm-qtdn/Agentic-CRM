import { apiAs, expect, loginPage, test, tokenFor, uniq } from './fixtures';

test('đơn sàn thiếu hàng ở kho sàn: hiện "Chưa cập nhật được" kèm lý do, có nút Thử lại và thông báo', async ({ page, request, consoleErrors: _ }) => {
  const token = await tokenFor(request);
  const api = apiAs(request, token);
  const u = uniq();
  await api.post('/products', { sku: `TT-${u}`.toUpperCase(), name: `Ốp lưng ${u}`, priceVnd: 90_000, vatRate: 8, openingStock: 30 });
  // Shop TikTok giả lập riêng cho test này; kho sàn đổi sang chi nhánh mới chưa có hàng
  const shop = await api.post('/marketplaces/mock', { platform: 'tiktok_shop' });
  const empty = await api.post('/admin/branches', { name: `Kho trống ${u}` });
  const before = shop.branch_id;
  await api.patch(`/marketplaces/${shop.id}`, { branchId: empty.id });
  try {
    const r = await api.post(`/marketplaces/${shop.id}/mock-order`, { status: 'confirmed' });
    expect(r.orderId).toBeTruthy();

    await loginPage(page, token);
    await page.goto('/marketplaces?tab=orders&syncFailed=1');
    await expect(page.locator('.mp-sync-failed-count')).toContainText('chưa cập nhật được');
    const row = page.locator('.mp-orders .ant-table-row', { hasText: r.externalOrderId });
    await expect(row.locator('.mp-sync-error')).toContainText('Chưa cập nhật được');
    await row.getByRole('button', { name: 'Thử lại' }).click();
    await expect(page.locator('.ant-message')).toContainText('Vẫn chưa cập nhật được');

    await page.getByRole('tab', { name: 'Shop' }).click();
    await expect(page.locator('.mp-shop', { hasText: 'TikTok' }).locator('.mp-shop-sync-failed')).toContainText('Thử lại');
  } finally {
    await api.patch(`/marketplaces/${shop.id}`, { branchId: before });
  }
});
