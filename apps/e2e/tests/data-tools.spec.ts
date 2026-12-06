import ExcelJS from 'exceljs';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Thư mục tạm tên ASCII (đường dẫn có dấu tiếng Việt làm ô chọn tệp không nhận). */
const tmp = (name: string) => join(mkdtempSync(join(tmpdir(), 'crm-e2e-')), name);
import { apiAs, expect, loginPage, test, tokenFor, uniq } from './fixtures';

test('trường tùy biến: tạo ở Quản trị, nhập ở form khách, hiện trên hồ sơ', async ({ page, request, consoleErrors: _ }) => {
  const token = await tokenFor(request);
  await loginPage(page, token);
  const u = uniq();
  await page.goto('/admin/custom-fields');
  await page.getByRole('button', { name: /Thêm trường/ }).click();
  const d = page.locator('.ant-drawer');
  await d.locator('#label').fill(`Size áo ${u}`);
  await expect(d.locator('#key')).toHaveValue(`size_ao_${u}`);
  await d.locator('#type').click();
  await page.getByTitle('Chọn một').click();
  await d.locator('#options').fill('S'); await d.locator('#options').press('Enter');
  await d.locator('#options').fill('M'); await d.locator('#options').press('Enter');
  await d.getByRole('button', { name: 'Lưu' }).click();
  await expect(page.locator('.cf-row', { hasText: `Size áo ${u}` })).toBeVisible();

  await page.goto('/contacts');
  await page.getByRole('button', { name: /Thêm khách/ }).click();
  await page.locator('.ant-drawer #fullName').fill(`Khách size ${u}`);
  await page.locator('.ant-drawer').getByLabel(`Size áo ${u}`).click();
  await page.locator('.ant-select-dropdown:visible').getByTitle('M').click();
  await page.locator('.ant-drawer').getByRole('button', { name: 'Lưu' }).click();
  await page.goto(`/contacts?q=${u}`);
  await page.getByRole('link', { name: `Khách size ${u}` }).click();
  await expect(page.locator('.ant-descriptions')).toContainText(`Size áo ${u}`);
  await expect(page.locator('.ant-descriptions')).toContainText('M');

  // Dọn trường để không ảnh hưởng test khác (tệp mẫu nhập Excel)
  const api = apiAs(request, token);
  const defs = await api.get('/custom-fields', { entity: 'contact' });
  for (const f of defs.filter((x: any) => x.key === `size_ao_${u}`)) await api.del(`/admin/custom-fields/${f.id}`);
});

test('nhập Excel: kiểm tra trước, thấy dòng lỗi, ghi rồi tìm thấy khách mới', async ({ page, request, consoleErrors: _ }) => {
  await loginPage(page, await tokenFor(request));
  const u = uniq();
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Khách hàng');
  ws.addRow(['Họ tên', 'Số điện thoại', 'Email', 'Nhãn']);
  ws.addRow([`Nhập Excel A ${u}`, `08${String(Date.now()).slice(-8)}`, '', 'excel']);
  ws.addRow([`Nhập Excel B ${u}`, '', `b.${u}@vidu.vn`, '']);
  ws.addRow([`Sai số ${u}`, '123', '', '']);
  const file = tmp('nhap.xlsx');
  writeFileSync(file, Buffer.from(await wb.xlsx.writeBuffer()));

  await page.goto('/contacts');
  await page.getByRole('button', { name: /Nhập Excel/ }).click();
  const modal = page.getByRole('dialog', { name: 'Nhập khách hàng từ Excel' });
  await expect(modal.getByText('Kéo thả hoặc bấm')).toBeVisible();
  await modal.locator('input[type=file]').setInputFiles(file);
  await expect(modal.getByText('nhap.xlsx')).toBeVisible();
  await modal.getByRole('button', { name: 'Kiểm tra' }).click();
  await expect(modal.getByText('Lỗi, bỏ qua')).toBeVisible();
  await expect(modal.getByText(/Số điện thoại "123" không hợp lệ/)).toBeVisible();
  await modal.getByRole('button', { name: 'Ghi 2 dòng' }).click();
  await expect(modal.getByText('Đã ghi xong')).toBeVisible();
  await modal.locator('.ant-modal-footer').getByRole('button', { name: 'Đóng' }).click();
  await page.goto(`/contacts?q=${u}`);
  await expect(page.locator('.ant-table-row')).toHaveCount(2);
});

test('xuất Excel tải về đúng tệp', async ({ page, request, consoleErrors: _ }) => {
  await loginPage(page, await tokenFor(request));
  await page.goto('/contacts');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: /Xuất Excel/ }).click()]);
  expect(dl.suggestedFilename()).toMatch(/\.xlsx$/);
});

test('tệp đính kèm: tải lên, thấy trong danh sách, xóa', async ({ page, request, consoleErrors: _ }) => {
  const token = await tokenFor(request);
  const c = await apiAs(request, token).post('/contacts', { fullName: `Khách có tệp ${uniq()}` });
  await loginPage(page, token);
  await page.goto(`/contacts/${c.id}?tab=files`);
  await page.locator('input[type=file]').setInputFiles({ name: 'Hợp đồng.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 thử') });
  await expect(page.getByText('Hợp đồng.pdf', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Xóa tệp' }).click();
  await page.locator('.ant-popconfirm').getByRole('button', { name: 'Xóa' }).click();
  await expect(page.getByText('Chưa có tệp')).toBeVisible();
});

test('nhật ký thao tác: lọc theo hành động, mở xem trước/sau', async ({ page, request, consoleErrors: _ }) => {
  await loginPage(page, await tokenFor(request));
  await page.goto('/admin/audit-logs?action=contact.update');
  await expect(page.locator('.ant-table-row').first()).toContainText('Sửa khách');
  await page.locator('.ant-table-row').first().click();
  await expect(page.locator('.ant-drawer').getByText('Người làm')).toBeVisible();
});
