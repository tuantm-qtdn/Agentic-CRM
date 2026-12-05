import { apiAs, expect, loginPage, test, tokenFor, uniq } from './fixtures';

test('việc của tôi: thêm nhanh, xong chọn kết quả, chi tiết, danh sách kiểm, tab Việc trong hồ sơ', async ({ page, request, consoleErrors: _ }) => {
  const token = await tokenFor(request);
  const api = apiAs(request, token);
  const tag = uniq();
  const types = await api.get('/tasks/types');
  const call = types.find((t: any) => t.code === 'call');
  const contact = await api.post('/contacts', { fullName: `Chị Lan ${tag}` });
  // Việc quá hạn loại Gọi điện (có kết quả bắt buộc) và việc có danh sách kiểm
  const overdue = await api.post('/tasks', { title: `Gọi lại ${tag}`, typeId: call.id, contactId: contact.id, dueAt: new Date(Date.now() - 3_600_000).toISOString() });
  await api.post('/tasks', { title: `Giao hàng ${tag}`, checklist: ['Gọi trước', 'Khách ký'], dueAt: new Date(Date.now() + 2 * 86_400_000).toISOString(), priority: 'high' });

  await loginPage(page, token);
  await page.goto('/tasks');
  const overdueBox = page.locator('.task-section-overdue');
  await expect(overdueBox.getByText(`Gọi lại ${tag}`)).toBeVisible();

  // Thêm nhanh
  await page.locator('.task-quick-add input').fill(`Nhắn khách ${tag}`);
  await page.locator('.task-quick-add input').press('Enter');
  await expect(page.getByText(`Nhắn khách ${tag}`)).toBeVisible();

  // Xong việc Gọi điện: phải chọn kết quả
  await page.getByTestId(`task-${overdue.id}`).locator('.task-done-btn').click();
  const dlg = page.getByRole('dialog', { name: `Xong: Gọi lại ${tag}` });
  await dlg.getByRole('button', { name: 'Xong' }).click();
  await expect(dlg.getByText('Chọn kết quả')).toBeVisible();
  await dlg.getByText('Hẹn gọi lại').click();
  await dlg.getByRole('button', { name: 'Xong' }).click();
  await expect(overdueBox.getByText(`Gọi lại ${tag}`)).toHaveCount(0);
  // Gợi ý gọi lại sáng mai: bỏ qua
  await page.locator('.next-task-modal').getByRole('button', { name: 'Bỏ qua' }).click();

  // Chi tiết: bắt đầu làm, đánh dấu một bước
  await page.getByText(`Giao hàng ${tag}`).click();
  const drawer = page.getByRole('dialog', { name: `Giao hàng ${tag}` });
  await drawer.getByRole('button', { name: /Bắt đầu/ }).click();
  await expect(drawer.getByText('Đang làm')).toBeVisible();
  await drawer.getByText('Gọi trước').click();
  await expect(drawer.locator('.task-checklist .ant-checkbox-checked')).toHaveCount(1);
  await drawer.getByRole('button', { name: 'Close' }).click();

  // Bảng tất cả việc: lọc đã xong thấy kết quả
  // Tìm theo mã của lần chạy này: DB test dồn nhiều việc đã xong từ các lần chạy trước
  await page.goto(`/tasks?view=all&status=done&q=${tag}`);
  await expect(page.getByRole('row', { name: new RegExp(`Gọi lại ${tag}`) }).getByText('Hẹn gọi lại')).toBeVisible();

  // Hồ sơ khách: tab Việc, thêm việc gắn sẵn khách; dòng thời gian có việc đã xong
  await page.goto(`/contacts/${contact.id}`);
  await expect(page.getByText(/Xong việc Gọi điện: Gọi lại .*Hẹn gọi lại/)).toBeVisible();
  await page.getByRole('tab', { name: 'Việc' }).click();
  await page.getByRole('button', { name: 'Thêm việc' }).click();
  await page.getByLabel('Việc cần làm').fill(`Gửi báo giá ${tag}`);
  await page.getByRole('button', { name: 'Lưu' }).click();
  await expect(page.getByRole('row', { name: new RegExp(`Gửi báo giá ${tag}`) })).toBeVisible();
});

test('cài đặt loại việc: thêm loại có kết quả, dùng khi tạo việc', async ({ page, request, consoleErrors: _ }) => {
  const token = await tokenFor(request);
  const tag = uniq();
  await loginPage(page, token);
  await page.goto('/admin/task-types');
  await expect(page.getByRole('row', { name: /Gọi điện/ })).toBeVisible();
  await page.getByRole('button', { name: 'Thêm loại' }).click();
  await page.getByLabel('Tên loại').fill(`Khảo sát ${tag}`);
  await page.getByLabel(/Kết quả khi xong/).fill('Đạt\nKhông đạt');
  await page.getByRole('button', { name: 'Lưu' }).click();
  await expect(page.getByRole('row', { name: new RegExp(`Khảo sát ${tag}`) }).getByText('Không đạt')).toBeVisible();

  const api = apiAs(request, token);
  const t = (await api.get('/tasks/types')).find((x: any) => x.name === `Khảo sát ${tag}`);
  const task = await api.post('/tasks', { title: `Khảo sát nhà ${tag}`, typeId: t.id });
  expect(task.type_name).toBe(`Khảo sát ${tag}`);
});
