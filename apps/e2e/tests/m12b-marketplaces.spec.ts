import { apiAs, expect, loginPage, test, tokenFor, uniq } from './fixtures';

test('sàn TMĐT: bật shop Shopee giả lập, đơn sàn về Đơn hàng nhãn Shopee, đơn chưa khớp sản phẩm có cảnh báo, khớp tay thì tạo đơn', async ({ page, request, consoleErrors: _ }) => {
  const token = await tokenFor(request);
  const api = apiAs(request, token);
  const u = uniq();
  const sku = `SAN-${u}`.toUpperCase();
  const product = await api.post('/products', { sku, name: `Bình giữ nhiệt ${u}`, priceVnd: 250_000, vatRate: 8, openingStock: 50 });
  // Bật (hoặc bật lại) shop giả lập: lấy sản phẩm sàn, tự khớp theo SKU
  const shop = await api.post('/marketplaces/mock', { platform: 'shopee' });
  // Lần chạy trước có thể đã khớp tay sản phẩm "chỉ có trên sàn": bỏ khớp để thử lại
  const items = await api.get(`/marketplaces/items?shopId=${shop.id}&pageSize=100`);
  const onlyOnShop = items.items.find((i: any) => i.external_item_id === 'GL-KHONG-KHOP');
  if (onlyOnShop?.product_id) await api.patch(`/marketplaces/items/${onlyOnShop.id}`, { productId: null });
  expect(items.items.find((i: any) => i.external_sku === sku)).toMatchObject({ matched_by: 'sku' });

  await loginPage(page, token);
  await page.goto('/marketplaces');
  const card = page.locator('.mp-shop', { hasText: 'Shop Shopee giả lập' });
  await expect(card).toContainText('Giả lập');
  await card.getByRole('button', { name: 'Tạo đơn giả' }).click();
  await expect(page.locator('.ant-message')).toContainText('Đã nhận một đơn sàn giả');

  await page.getByRole('tab', { name: /Đơn sàn/ }).click();
  const row = page.locator('.mp-orders .ant-table-row').first();
  await expect(row).toContainText('Shopee');
  await expect(row).toContainText('Chờ lấy hàng');
  const code = (await row.locator('a').first().textContent())!.trim();
  expect(code).toMatch(/^DH/);

  // Đơn có sản phẩm chưa khớp: cảnh báo, chưa vào Đơn hàng
  await page.getByRole('tab', { name: 'Shop' }).click();
  await card.getByRole('button', { name: 'Đơn có sản phẩm chưa khớp' }).click();
  await expect(page.locator('.ant-message')).toContainText('chưa trừ kho');
  await expect(card.locator('.mp-unmatched')).toContainText('đơn đang chờ khớp');

  await page.goto('/orders');
  await expect(page.locator('.mp-needs-matching')).toContainText('chưa khớp');
  await page.getByPlaceholder('Mã đơn, tên hoặc SĐT khách').fill(code);
  await page.keyboard.press('Enter');
  const orderRow = page.locator('.ant-table-row', { hasText: code });
  await expect(orderRow).toContainText('Shopee');
  await orderRow.click();
  await expect(page.locator('.order-drawer')).toContainText('Shopee');
  await page.locator('.ant-drawer-close').click();

  // Khớp tay sản phẩm sàn với sản phẩm CRM: đơn đang chờ được tạo
  await page.getByRole('link', { name: 'Khớp sản phẩm' }).click();
  await page.getByRole('tab', { name: 'Khớp sản phẩm' }).click();
  // Lọc "Chưa khớp" cho gọn (DB dùng lại nhiều lần có thể có nhiều sản phẩm sàn)
  await page.locator('.mp-items-unmatched').click();
  const item = page.locator('.mp-items .ant-table-row', { hasText: 'Combo quà tặng (chỉ có trên sàn)' }).filter({ hasText: 'Shop Shopee giả lập' });
  await item.locator('.mp-product-picker').click();
  await page.keyboard.type(sku);
  await page.locator('.ant-select-item-option', { hasText: `Bình giữ nhiệt ${u}` }).click();
  await expect(page.locator('.ant-message')).toContainText('Đã khớp');
  const after = await api.get(`/marketplaces/orders?shopId=${shop.id}&needsMatching=1`);
  expect(after.total).toBe(0);
  expect((await api.get(`/products/${product.id}`)).reserved).toBeGreaterThan(0);
});
