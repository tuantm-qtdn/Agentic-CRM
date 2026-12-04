import { API_URL } from '../playwright.config';
import { apiAs, expect, loginPage, test, tokenFor, uniq } from './fixtures';

async function confirmedOrder(api: ReturnType<typeof apiAs>, u: string, priceVnd = 500_000) {
  const product = await api.post('/products', { sku: `TT-${u}`, name: `Quạt đứng ${u}`, priceVnd, vatRate: 0, openingStock: 10 });
  const contact = await api.post('/contacts', { fullName: `Chú Tư ${u}`, phone: `08${String(Date.now()).slice(-8)}` });
  const order = await api.post('/orders', { contactId: contact.id, items: [{ productId: product.id, quantity: 2 }] });
  await api.post(`/orders/${order.id}/confirm`, {});
  return order
}

test('thu tiền nhiều lần trên đơn, hoàn tiền có lý do; sổ thu hiện đủ các khoản', async ({ page, request, consoleErrors: _ }) => {
  const token = await tokenFor(request);
  const api = apiAs(request, token);
  const u = uniq();
  const order = await confirmedOrder(api, u);
  await loginPage(page, token);
  await page.goto(`/orders?open=${order.id}`);
  const drawer = page.locator('.order-drawer');
  await expect(drawer.locator('.order-due')).toHaveText('1.000.000 ₫');

  await drawer.getByRole('button', { name: 'Thu tiền' }).click();
  const pay = page.locator('.record-payment');
  await pay.getByLabel('Số tiền (₫)').fill('400000');
  await pay.getByLabel('Mã giao dịch / số phiếu thu').fill(`PT-${u}`);
  await pay.getByRole('button', { name: 'Ghi nhận' }).click();
  await expect(drawer.locator('.ant-drawer-title')).toContainText('Thu một phần');
  await expect(drawer.locator('.order-due')).toHaveText('600.000 ₫');

  // Lần hai: mặc định đúng số còn nợ
  await drawer.getByRole('button', { name: 'Thu tiền' }).click();
  await expect(pay.getByLabel('Số tiền (₫)')).toHaveValue('600.000');
  await pay.getByRole('button', { name: 'Ghi nhận' }).click();
  await expect(drawer.locator('.ant-drawer-title')).toContainText('Đã thu đủ');
  await expect(drawer.locator('.order-payments .ant-table-row')).toHaveCount(2);

  await drawer.getByRole('button', { name: 'Hoàn tiền' }).click();
  const refund = page.locator('.ant-modal', { hasText: 'Lý do hoàn' });
  await refund.getByLabel('Số tiền hoàn (₫)').fill('100000');
  await refund.getByRole('button', { name: 'Hoàn tiền' }).click();
  await expect(refund).toContainText('Ghi lý do hoàn tiền');
  await refund.getByLabel('Lý do hoàn').fill('Khách trả lại một quạt bị trầy');
  await refund.getByRole('button', { name: 'Hoàn tiền' }).click();
  await expect(drawer.locator('.order-payments .ant-table-row').first()).toContainText('−100.000');
  await expect(drawer.locator('.order-due')).toHaveText('100.000 ₫');

  await page.goto(`/payments?tab=log&q=${order.code}`);
  await expect(page.locator('.ant-table-row')).toHaveCount(3);
});

test('tiền về tài khoản không ghi mã đơn: hiện ở giao dịch chưa khớp, nhân viên khớp tay vào đơn; công nợ giảm theo', async ({ page, request, consoleErrors: _ }) => {
  const token = await tokenFor(request);
  const api = apiAs(request, token);
  const u = uniq();
  const order = await confirmedOrder(api, u, 300_000);
  const me = await api.get('/auth/me');
  const hook = await request.post(`${API_URL}/webhooks/payment/mock/${me.tenantId}`, { data: { providerTxnId: `FT-${u}`, amountVnd: 600_000, content: `chu tu chuyen tien quat ${u}` } });
  expect(hook.ok()).toBeTruthy();

  await loginPage(page, token);
  await page.goto('/payments');
  await expect(page.locator('.payment-summary')).toContainText('Giao dịch chưa khớp');
  await page.getByRole('tab', { name: /Giao dịch ngân hàng/ }).click();
  await page.getByPlaceholder('Nội dung hoặc mã giao dịch').fill(`FT-${u}`);
  await page.getByPlaceholder('Nội dung hoặc mã giao dịch').press('Enter');
  const row = page.locator('.ant-table-row', { hasText: `FT-${u}` });
  await expect(row).toHaveCount(1);
  await expect(row).toContainText('Chưa khớp');
  await row.getByRole('button', { name: 'Khớp đơn' }).click();
  const modal = page.locator('.ant-modal', { hasText: 'Khớp giao dịch vào đơn' });
  await modal.locator('.match-order').click();
  await page.keyboard.type(order.code);
  await page.locator('.ant-select-item-option', { hasText: order.code }).click();
  await modal.getByRole('button', { name: 'Khớp' }).click();
  await expect(row).toContainText('Đã khớp');
  await expect(row).toContainText(order.code);
  expect(await api.get(`/orders/${order.id}`)).toMatchObject({ payment_status: 'paid', paid_vnd: 600_000 });
});

test('cấu hình thanh toán: VietQR hiện mã QR cho số còn nợ; secret Tingee nhập trên trang Tích hợp chỉ hiện 4 ký tự cuối', async ({ page, request, consoleErrors: _ }) => {
  const token = await tokenFor(request);
  const api = apiAs(request, token);
  const u = uniq();
  const order = await confirmedOrder(api, u, 250_000);
  await loginPage(page, token);
  try {
    await page.goto('/integrations');
    const vietqr = page.locator('.integrations-payment .ant-table-row', { hasText: 'VietQR' });
    await vietqr.getByRole('button', { name: 'Cấu hình' }).click();
    const form = page.locator('.ant-drawer', { hasText: 'Cấu hình VietQR' });
    await form.getByLabel('Mã BIN ngân hàng').fill('970436');
    await form.getByLabel('Số tài khoản nhận').fill('0011001234567');
    await form.getByLabel('Tên chủ tài khoản').fill('CUA HANG DEMO');
    await form.getByRole('button', { name: 'Lưu và bật' }).click();
    await expect(vietqr.getByRole('switch')).toBeChecked();

    const tingee = page.locator('.integrations-payment .ant-table-row', { hasText: 'Tingee' });
    await tingee.getByRole('button', { name: 'Cấu hình' }).click();
    const tf = page.locator('.ant-drawer', { hasText: 'Cấu hình Tingee' });
    await tf.getByLabel('Số tài khoản định danh (VA)').fill('9620000123');
    await tf.getByLabel('Mã BIN ngân hàng của VA').fill('970418');
    await tf.getByLabel('Client ID').fill(`client-${u}`);
    await tf.getByLabel('Secret Token').fill('bi-mat-khong-hien-lai-9x7z');
    await expect(tf).toContainText(`/webhooks/payment/tingee/`);
    await tf.getByRole('button', { name: 'Lưu và bật' }).click();
    await expect(tingee).toContainText('secretToken: …9x7z');
    await expect(page.locator('body')).not.toContainText('bi-mat-khong-hien-lai');
    const list = await api.get('/integrations');
    expect(JSON.stringify(list)).not.toContain('bi-mat-khong-hien-lai');
    // Tắt Tingee để QR dùng VietQR (không gọi Tingee thật trong test)
    await tingee.getByRole('switch').click();
    await expect(tingee.getByRole('switch')).not.toBeChecked();

    await page.goto(`/orders?open=${order.id}`);
    await page.locator('.order-drawer').getByRole('button', { name: 'QR thanh toán' }).click();
    const qr = page.locator('.payment-qr');
    await expect(qr.locator('img.pay-qr')).toBeVisible();
    await expect(qr).toContainText('500.000 ₫');
    await expect(qr).toContainText(order.code);
    await expect(qr).toContainText('STK 0011001234567');
  } finally {
    for (const adapter of ['vietqr', 'tingee']) await api.put('/integrations', { kind: 'payment', adapter, enabled: false, settings: {} });
  }
});
