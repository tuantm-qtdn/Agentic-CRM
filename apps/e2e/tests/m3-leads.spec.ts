import { API_URL } from '../playwright.config';
import { apiAs, expect, loginPage, test, tokenFor, uniq } from './fixtures';

test('lead: xem lý do điểm, ghi nhận liên hệ, không phù hợp có lý do, mở lại, tạo đơn ngay', async ({ page, request, consoleErrors: _ }) => {
  const token = await tokenFor(request);
  const api = apiAs(request, token);
  const u = uniq();
  const c = await api.post('/contacts', { fullName: `Khách lead ${u}`, phone: `09${String(Date.now()).slice(-8)}` });
  const { lead } = await api.post('/leads', { contactId: c.id, source: 'referral', need: 'Cần 20 áo đồng phục', estimatedValueVnd: 12_000_000 });

  await loginPage(page, token);
  await page.goto(`/sales/leads?open=${lead.id}`);
  const drawer = page.locator('.ant-drawer', { hasText: `Khách lead ${u}` });
  await expect(drawer).toContainText('Vì sao điểm');
  await expect(drawer.locator('.lead-breakdown')).toContainText('Nguồn giới thiệu');
  await expect(drawer).toContainText('Nóng');

  // Đã liên hệ: dừng đếm hạn, sang "Đang liên hệ"
  await drawer.getByRole('button', { name: 'Đã liên hệ' }).click();
  await page.locator('.ant-modal').getByRole('textbox').fill('Đã gọi, khách hẹn thứ 7');
  await page.locator('.ant-modal').getByRole('button', { name: 'Ghi nhận' }).click();
  await expect(drawer.locator('.ant-drawer-title')).toContainText('Đang liên hệ');
  await expect(drawer).toContainText('Đã gọi, khách hẹn thứ 7');

  // Không phù hợp bắt chọn lý do
  await drawer.getByRole('button', { name: 'Không phù hợp' }).click();
  const modal = page.locator('.ant-modal', { hasText: 'Lead không phù hợp' });
  await modal.getByRole('button', { name: 'Đánh dấu không phù hợp' }).click();
  await expect(modal).toContainText('Chọn lý do');
  await modal.locator('.ant-select').first().click();
  await page.locator('.ant-select-item-option', { hasText: 'Chưa có nhu cầu' }).click();
  await modal.getByRole('button', { name: 'Đánh dấu không phù hợp' }).click();
  await expect(drawer).toContainText('Không phù hợp: Chưa có nhu cầu');

  // Mở lại rồi tạo đơn ngay: giá lấy từ danh mục
  await drawer.getByRole('button', { name: 'Mở lại lead' }).click();
  await expect(drawer.locator('.ant-drawer-title')).toContainText('Mới');
  await drawer.getByRole('button', { name: 'Tạo đơn ngay' }).click();
  const order = page.locator('.ant-modal', { hasText: 'Tạo đơn ngay từ lead' });
  await order.locator('.ant-table-row').first().locator('input').fill('1');
  await order.getByRole('button', { name: 'Tạo đơn' }).click();
  await expect(drawer.locator('.ant-drawer-title')).toContainText('Đã chuyển');
  await expect(drawer).toContainText('đơn hàng');

  // Danh sách: lọc đã chuyển có lead này
  await page.locator('.ant-drawer-close').click();
  await page.getByRole('button', { name: /Đã chuyển 30 ngày/ }).click();
  await expect(page.locator('.ant-table-row', { hasText: `Khách lead ${u}` })).toBeVisible();
});

test('cài đặt bán hàng: tắt bước cơ hội, tạo form web rồi khách gửi form thành lead', async ({ page, request, consoleErrors: _ }) => {
  const token = await tokenFor(request);
  const api = apiAs(request, token);
  const u = uniq();
  const before = await api.get('/sales/settings');
  try {
    await loginPage(page, token);
    await page.goto('/admin/sales');
    await page.getByRole('switch', { name: 'Bước cơ hội (pipeline)' }).click();
    await page.getByRole('button', { name: 'Lưu cài đặt' }).click();
    await expect(page.getByText('Đã lưu cài đặt bán hàng')).toBeVisible();
    expect((await api.get('/sales/settings')).features.deals).toBe(false);

    // Form web
    await page.getByRole('tab', { name: 'Form web' }).click();
    await page.getByRole('button', { name: 'Thêm form' }).click();
    const d = page.locator('.ant-drawer', { hasText: 'Thêm form web' });
    await d.getByLabel('Tên form').fill(`Form ${u}`);
    await d.getByLabel('Nguồn ghi vào lead').fill('landing_e2e');
    await d.getByRole('button', { name: 'Lưu' }).click();
    const row = page.locator('.ant-table-row', { hasText: `Form ${u}` });
    await row.getByRole('button', { name: 'Mã nhúng' }).click();
    await expect(page.locator('.lead-snippet')).toContainText('name="fullName"');

    const s = await api.get('/sales/settings');
    const f = s.forms.find((x: any) => x.name === `Form ${u}`);
    const me = await api.get('/auth/me');
    const r = await request.post(`${API_URL}/api/v1/public/forms/${me.tenantId}/${f.id}?token=${f.token}`, { data: { fullName: `Khách form ${u}`, phone: `08${String(Date.now()).slice(-8)}`, need: 'Tư vấn gói quà Tết' } });
    expect(r.status()).toBe(202);

    // Lead mới hiện trong danh sách; bước cơ hội đang tắt nên không có nút chuyển
    await page.goto('/sales/leads?status=open');
    await page.locator('.ant-table-row', { hasText: `Khách form ${u}` }).click();
    const drawer = page.locator('.ant-drawer', { hasText: `Khách form ${u}` });
    await expect(drawer).toContainText('Tư vấn gói quà Tết');
    await expect(drawer.getByRole('button', { name: 'Tạo đơn ngay' })).toBeVisible();
    await expect(drawer.getByRole('button', { name: 'Chuyển thành cơ hội' })).toHaveCount(0);
  } finally {
    await api.patch('/sales/settings', { features: before.features, forms: before.forms.map(({ id, name, source, active }: any) => ({ id, name, source, active })) });
  }
});
