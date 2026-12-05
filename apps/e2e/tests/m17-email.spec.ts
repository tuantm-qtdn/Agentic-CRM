import { apiAs, expect, loginPage, test, tokenFor, uniq } from './fixtures';

test('email giả lập: gửi theo mẫu từ hồ sơ khách, xem lại email, thêm mẫu, nhật ký', async ({ page, request, consoleErrors: _ }) => {
  const token = await tokenFor(request);
  const api = apiAs(request, token);
  const tag = uniq();
  const c = await api.post('/contacts', { fullName: `Khách Email ${tag}`, email: `e2e.${tag.toLowerCase()}@khach.test` });

  await loginPage(page, token);
  await page.goto(`/contacts/${c.id}`);
  await page.locator('.email-btn').first().click();
  const dr = page.locator('.ant-drawer', { hasText: 'Gửi email' });
  await dr.getByLabel('Mẫu email').click();
  await page.locator('.ant-select-item-option', { hasText: 'Xác nhận đơn hàng' }).click();
  await dr.getByLabel('order_code').fill(`DH${tag}`);
  await dr.getByLabel('total').fill('1.500.000đ');
  await expect(dr.locator('.email-preview-subject')).toContainText(`xác nhận đơn DH${tag}`);
  await expect(dr.frameLocator('iframe.email-frame').locator('body')).toContainText('1.500.000đ');
  await dr.getByRole('button', { name: 'Gửi', exact: true }).click();
  await expect(page.locator('.ant-message')).toContainText('Đã xếp email vào hàng gửi');

  await page.getByRole('tab', { name: 'Email' }).click();
  const panel = page.getByRole('tabpanel', { name: 'Email' });
  await panel.getByText(`xác nhận đơn DH${tag}`).click();
  const view = page.locator('.ant-drawer', { hasText: `Khách Email ${tag} <e2e.` });
  await expect(view.frameLocator('iframe.email-frame').locator('body')).toContainText('Hủy nhận email');

  // Thêm mẫu email
  await page.goto('/email?view=templates');
  await page.getByRole('button', { name: 'Thêm mẫu' }).click();
  const dlg = page.getByRole('dialog', { name: 'Thêm mẫu email' });
  await dlg.getByLabel('Mã mẫu', { exact: true }).fill(`chao_${tag.toLowerCase().replace(/[^a-z0-9]/g, '')}`);
  await dlg.getByLabel('Tên mẫu').fill(`Chào mừng ${tag}`);
  await dlg.getByLabel('Tiêu đề').fill('Chào mừng {name}');
  await dlg.getByLabel('Nội dung (HTML)').fill('<p>Chào {name}, cảm ơn bạn đã đăng ký.</p>');
  await dlg.getByRole('button', { name: 'Lưu' }).click();
  await expect(page.locator('.ant-table-row', { hasText: `Chào mừng ${tag}` })).toBeVisible();

  // Nhật ký
  await page.goto('/email');
  await page.getByPlaceholder('Tìm theo email, tên khách, tiêu đề').fill(`DH${tag}`);
  await expect(page.locator('.ant-table-row', { hasText: `DH${tag}` })).toContainText(/Chờ gửi|Đã gửi/);
});
