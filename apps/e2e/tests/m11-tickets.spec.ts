import { apiAs, expect, loginPage, test, tokenFor, uniq } from './fixtures';

test('ticket CSKH: tạo ticket tự phân loại, trả lời khách, xử lý xong; báo cáo có số liệu', async ({ page, request, consoleErrors: _ }) => {
  const token = await tokenFor(request);
  const api = apiAs(request, token);
  const tag = uniq();
  const c = await api.post('/contacts', { fullName: `Khách TK ${tag}` });

  await loginPage(page, token);
  await page.goto('/tickets');
  await page.getByRole('button', { name: 'Tạo ticket' }).click();
  const dr = page.locator('.ant-drawer', { hasText: 'Tạo ticket' });
  await dr.getByLabel('Khách hàng').fill(`Khách TK ${tag}`);
  await page.locator('.ant-select-item-option', { hasText: `Khách TK ${tag}` }).click();
  await dr.getByLabel('Tiêu đề').fill(`Áo bị rách ${tag}`);
  await dr.getByLabel('Khách phản ánh').fill('Mở hộp thấy áo rách ở vai, thất vọng quá');
  await dr.getByRole('button', { name: 'Tạo', exact: true }).click();
  await expect(page.locator('.ant-message')).toContainText('Đã tạo ticket');

  // Mở chi tiết ngay sau khi tạo: tự phân loại khiếu nại, ưu tiên cao
  const det = page.locator('.ant-drawer', { hasText: 'Diễn biến' });
  await expect(det.locator('.ticket-triage')).toContainText('Tự phân loại: Khiếu nại, ưu tiên Cao, Chất lượng sản phẩm');
  await expect(det.locator('.sla-ok, .sla-at_risk, .sla-breached').first()).toBeVisible();

  await det.getByText('Trả lời khách', { exact: true }).click();
  await det.getByLabel('Nội dung trao đổi').fill('Dạ em xin lỗi, em đổi áo mới cho anh/chị ạ');
  await det.getByRole('button', { name: 'Gửi trả lời' }).click();
  await expect(det.locator('.ticket-event-reply')).toContainText('em đổi áo mới');
  await expect(det).toContainText('Đang xử lý');

  await det.getByRole('button', { name: 'Đã xử lý…' }).click();
  const dlg = page.getByRole('dialog', { name: 'Xử lý xong ticket' });
  await dlg.getByLabel('Hướng xử lý').click();
  await page.locator('.ant-select-item-option', { hasText: 'Đổi hàng' }).click();
  await dlg.getByLabel('Cách xử lý').fill('Gửi áo mới, thu hồi áo lỗi');
  await dlg.getByRole('button', { name: 'Xác nhận' }).click();
  await expect(page.locator('.ant-message')).toContainText('Đã xử lý xong ticket');
  await expect(dlg).toBeHidden();
  await expect(det).toContainText('Đổi hàng: Gửi áo mới, thu hồi áo lỗi');

  // Ticket hiện trong hồ sơ khách qua API
  const list = await api.get(`/contacts/${c.id}/tickets`);
  expect(list[0]).toMatchObject({ status: 'resolved', kind: 'complaint' });

  await page.keyboard.press('Escape');
  await expect(det).toBeHidden();
  await page.getByRole('tab', { name: 'Báo cáo' }).click();
  await expect(page.locator('.ticket-stats')).toContainText('Đạt SLA phản hồi');
});
