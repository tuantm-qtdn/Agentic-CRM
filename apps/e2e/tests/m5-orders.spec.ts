import { apiAs, expect, loginPage, test, tokenFor, uniq } from './fixtures';

test('đơn hàng: tạo đơn chọn khách và sản phẩm, tổng do server tính, xác nhận giữ hàng, giao trừ kho, hủy nhập lại kho', async ({ page, request, consoleErrors: _ }) => {
  const token = await tokenFor(request);
  const api = apiAs(request, token);
  const u = uniq();
  const sku = `XE-${u}`.toUpperCase();
  const product = await api.post('/products', { sku, name: `Xe đạp trẻ em ${u}`, priceVnd: 1_200_000, vatRate: 0, openingStock: 5 });
  await api.post('/contacts', { fullName: `Anh Bình ${u}`, phone: `09${String(Date.now()).slice(-8)}`, address: '8 Hùng Vương, Đà Nẵng' });
  await loginPage(page, token);
  await page.goto('/orders');

  await page.getByRole('button', { name: 'Tạo đơn' }).click();
  const form = page.locator('.create-order');
  await form.locator('.order-contact').click();
  await page.keyboard.type(`Anh Bình ${u}`);
  await page.locator('.ant-select-item-option', { hasText: `Anh Bình ${u}` }).click();
  await form.locator('.line-product-picker').click();
  await page.keyboard.type(sku);
  await page.locator('.ant-select-item-option', { hasText: `Xe đạp trẻ em ${u}` }).click();
  const line = form.locator('.order-lines .ant-table-row');
  await expect(line).toContainText(`Xe đạp trẻ em ${u}`);
  await line.locator('input').first().fill('2');
  await form.locator('.order-shipping input').fill('30000');
  await expect(form.locator('.order-total')).toHaveText('2.430.000 ₫');
  await form.getByRole('button', { name: 'Tạo và xác nhận' }).click();

  const drawer = page.locator('.order-drawer');
  await expect(drawer.locator('.ant-drawer-title')).toContainText('Đã xác nhận');
  await expect(drawer).toContainText('8 Hùng Vương, Đà Nẵng');
  await expect(drawer.locator('.order-due')).toHaveText('2.430.000 ₫');
  expect((await api.get(`/products/${product.id}`)).available).toBe(3);

  await drawer.getByRole('button', { name: 'Giao hàng', exact: true }).click();
  await expect(drawer.locator('.ant-drawer-title')).toContainText('Đang giao');
  expect(await api.get(`/products/${product.id}`)).toMatchObject({ on_hand: 3, reserved: 0 });

  await drawer.getByRole('button', { name: 'Hủy đơn' }).click();
  const cancel = page.locator('.ant-modal', { hasText: 'Lý do hủy' });
  await expect(cancel).toContainText('nhập lại kho');
  await cancel.locator('.cancel-reason').click();
  await page.locator('.ant-select-item-option', { hasText: 'Khách không nhận hàng' }).click();
  await cancel.getByRole('button', { name: 'Hủy đơn' }).click();
  await expect(drawer.locator('.ant-drawer-title')).toContainText('Đã hủy');
  await expect(drawer).toContainText('Đã hủy: Khách không nhận hàng');
  expect(await api.get(`/products/${product.id}`)).toMatchObject({ on_hand: 5, reserved: 0 });

  // Danh sách: lọc đơn đã hủy thấy đơn vừa hủy
  await page.locator('.ant-drawer-close').click();
  await expect(drawer).toBeHidden();
  await page.getByPlaceholder('Mã đơn, tên hoặc SĐT khách').fill(`Anh Bình ${u}`);
  await page.getByPlaceholder('Mã đơn, tên hoặc SĐT khách').press('Enter');
  await expect(page.locator('.ant-table-row')).toHaveCount(1);
  await expect(page.locator('.ant-table-row')).toContainText('Đã hủy');
});

test('đơn vượt tồn kho: lưu nháp được nhưng không xác nhận được, báo rõ sản phẩm thiếu', async ({ page, request, consoleErrors: _ }) => {
  const token = await tokenFor(request);
  const api = apiAs(request, token);
  const u = uniq();
  const product = await api.post('/products', { sku: `BONG-${u}`, name: `Bóng rổ ${u}`, priceVnd: 400_000, vatRate: 8, openingStock: 1 });
  const contact = await api.post('/contacts', { fullName: `Chị Mai ${u}` });
  const order = await api.post('/orders', { contactId: contact.id, items: [{ productId: product.id, quantity: 3 }] });
  await loginPage(page, token);
  await page.goto(`/orders?open=${order.id}`);
  const drawer = page.locator('.order-drawer');
  await expect(drawer).toContainText('Đơn nháp chưa giữ hàng');
  await drawer.getByRole('button', { name: 'Xác nhận' }).click();
  await expect(page.locator('.ant-message')).toContainText(`Kho không đủ hàng: Bóng rổ ${u} (cần 3, còn 1)`);
  await expect(drawer.locator('.ant-drawer-title')).toContainText('Nháp');
});

test('báo giá: tạo, in, sửa bản đã gửi thành bản mới, khách đồng ý thì tạo đơn đúng giá đã báo', async ({ page, request, consoleErrors: _ }) => {
  const token = await tokenFor(request);
  const api = apiAs(request, token);
  const u = uniq();
  const product = await api.post('/products', { sku: `LO-${u}`, name: `Lò vi sóng ${u}`, priceVnd: 2_000_000, vatRate: 10, openingStock: 20 });
  const contact = await api.post('/contacts', { fullName: `Công ty An Phát ${u}`, email: `mua.${u}@anphat.vn` });
  const q = await api.post('/quotes', { contactId: contact.id, items: [{ productId: product.id, quantity: 2, discountPct: 5 }], note: 'Giao trong 3 ngày' });
  expect(q.total_vnd).toBe(3_800_000);

  await loginPage(page, token);
  // Trang in: không có menu, có số tiền bằng chữ
  await page.goto(`/quotes/${q.id}/print`);
  await expect(page.locator('.print-doc h1')).toHaveText('BÁO GIÁ');
  await expect(page.locator('.print-doc')).toContainText('Ba triệu tám trăm nghìn đồng');
  await expect(page.locator('.print-doc')).toContainText(`Công ty An Phát ${u}`);
  await expect(page.getByRole('button', { name: 'In / Lưu PDF' })).toBeVisible();

  await page.goto(`/sales/quotes?open=${q.id}`);
  const drawer = page.locator('.quote-drawer');
  await drawer.getByRole('button', { name: 'Đã gửi khách' }).click();
  await expect(drawer.locator('.ant-drawer-title')).toContainText('Đã gửi');

  // Sửa bản đã gửi: tạo bản 2
  await drawer.getByRole('button', { name: 'Sửa' }).click();
  const edit = page.locator('.quote-form');
  await expect(edit).toContainText('tạo phiên bản mới');
  await edit.locator('.order-lines .ant-table-row input').first().fill('3');
  await expect(edit.locator('.order-total')).toHaveText('5.700.000 ₫');
  await edit.getByRole('button', { name: 'Lưu thành bản mới' }).click();
  await expect(drawer.locator('.ant-drawer-title')).toContainText('bản 2');
  await expect(drawer).toContainText('Các phiên bản');

  // Danh mục tăng giá sau khi báo: đơn vẫn theo giá đã báo
  await api.patch(`/products/${product.id}`, { priceVnd: 2_500_000 });
  await drawer.getByRole('button', { name: 'Khách đồng ý, tạo đơn' }).click();
  await expect(page).toHaveURL(/\/orders\?open=/);
  const order = page.locator('.order-drawer');
  await expect(order.locator('.ant-drawer-title')).toContainText('Nháp');
  await expect(order.locator('.order-total')).toHaveText('5.700.000 ₫');
  await expect(order).toContainText('Từ báo giá');
});

test('đơn hàng hiển thị lỗi tải và cho thử lại bảng cùng thống kê', async ({ page, request, consoleErrors: _ }) => {
  test.setTimeout(50_000);
  await loginPage(page, await tokenFor(request));
  const list = /\/api\/v1\/orders(?:\?|$)/;
  const counts = /\/api\/v1\/orders\/counts(?:\?|$)/;
  await page.route(list, () => {});
  await page.route(counts, () => {});
  await page.goto('/orders');

  await expect(page.getByRole('button', { name: 'Tạo đơn' })).toBeVisible();
  await expect(page.getByPlaceholder('Từ ngày')).toBeVisible();
  await expect(page.getByPlaceholder('Đến ngày')).toBeVisible();
  await expect(page.getByRole('columnheader', { name: 'Khách hàng' })).toHaveCSS('white-space', 'nowrap');
  await expect(page.getByRole('button', { name: 'Tải lại thống kê' })).toBeVisible({ timeout: 25_000 });
  await expect(page.getByRole('button', { name: 'Tải lại danh sách' })).toBeVisible();
  await expect(page.locator('main .ant-spin-spinning')).toHaveCount(0);

  await page.unroute(list);
  await page.unroute(counts);
  const listResult = page.waitForResponse((r) => list.test(r.url()) && r.ok());
  const countsResult = page.waitForResponse((r) => counts.test(r.url()) && r.ok());
  await page.getByRole('button', { name: 'Tải lại danh sách' }).click();
  await page.getByRole('button', { name: 'Tải lại thống kê' }).click();
  await Promise.all([listResult, countsResult]);
  await expect(page.getByRole('button', { name: /^Nháp: \d/ })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Tải lại danh sách' })).toHaveCount(0);
});
