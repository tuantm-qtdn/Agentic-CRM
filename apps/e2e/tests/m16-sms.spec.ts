import { apiAs, expect, loginPage, test, tokenFor, uniq } from './fixtures';

test('SMS giả lập: gửi theo mẫu từ hồ sơ khách, thêm mẫu tin, nhật ký tin', async ({ page, request, consoleErrors: _ }) => {
  const token = await tokenFor(request);
  const api = apiAs(request, token);
  const tag = uniq();
  const c = await api.post('/contacts', { fullName: `Khách SMS ${tag}`, phone: `09${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}` });

  await loginPage(page, token);
  await page.goto(`/contacts/${c.id}`);
  await page.locator('.sms-btn').first().click();
  const dr = page.locator('.ant-drawer', { hasText: 'Gửi SMS' });
  await dr.getByLabel('Mẫu tin').fill('Xác nhận đơn');
  await page.locator('.ant-select-item-option', { hasText: 'Xác nhận đơn hàng' }).click();
  await dr.getByLabel('order_code').fill(`DH${tag}`);
  await dr.getByLabel('total').fill('500.000d');
  await expect(dr.locator('.sms-bubble')).toContainText(`Don DH${tag} cua quy khach da duoc xac nhan, tong 500.000d`);
  await expect(dr).toContainText('1 phần tin');
  await dr.getByRole('button', { name: 'Gửi', exact: true }).click();
  await expect(page.locator('.ant-message')).toContainText('Đã xếp tin vào hàng gửi');
  await page.getByRole('tab', { name: 'SMS' }).click();
  await expect(page.getByRole('tabpanel', { name: 'SMS' })).toContainText(`Don DH${tag}`);

  // Thêm mẫu tin
  await page.goto('/sms?view=templates');
  await page.getByRole('button', { name: 'Thêm mẫu' }).click();
  const dlg = page.getByRole('dialog', { name: 'Thêm mẫu SMS' });
  await dlg.getByLabel('Mã mẫu', { exact: true }).fill(`sinh_nhat_${tag.toLowerCase().replace(/[^a-z0-9]/g, '')}`);
  await dlg.getByLabel('Tên mẫu').fill(`Sinh nhật ${tag}`);
  await dlg.getByLabel('Nội dung').fill('{shop} chuc mung sinh nhat {name}, tang ma {code}');
  await dlg.getByRole('button', { name: 'Lưu' }).click();
  await expect(page.locator('.ant-table-row', { hasText: `Sinh nhật ${tag}` })).toBeVisible();

  // Nhật ký
  await page.goto('/sms');
  await page.getByPlaceholder('Tìm theo SĐT, tên khách, nội dung').fill(`DH${tag}`);
  await expect(page.locator('.ant-table-row', { hasText: `DH${tag}` })).toContainText(/Chờ gửi|Đã gửi/);
});
