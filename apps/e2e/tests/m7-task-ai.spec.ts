import { apiAs, expect, loginPage, test, tokenFor, uniq } from './fixtures';

test('nhờ AI tạo việc, xong việc có gợi ý việc tiếp theo, báo cáo công việc', async ({ page, request, consoleErrors: _ }) => {
  const token = await tokenFor(request);
  const api = apiAs(request, token);
  const tag = uniq();
  const name = `Lan${tag}`;
  const c = await api.post('/contacts', { fullName: `Chị ${name}` });
  // Trợ lý tắt: ô nhờ AI bị khóa kèm lời nhắc bật ở trang Agent AI, không báo lỗi
  await api.patch('/agents/copilot', { autonomy: 'off' });
  await loginPage(page, token);
  await page.goto('/tasks');
  await expect(page.locator('.ai-off-hint')).toContainText('Chủ cửa hàng bật Trợ lý nhân viên ở trang Agent AI');
  await expect(page.locator('.task-ai-input input')).toBeDisabled();

  await api.patch('/agents/copilot', { autonomy: 'draft' });
  await page.reload();
  await expect(page.locator('.ai-off-hint')).toHaveCount(0);
  await page.locator('.task-ai-input input').fill(`Gọi lại chị ${name} 3h chiều mai về báo giá sofa, gấp`);
  await page.locator('.task-ai-input').getByRole('button', { name: /Nhờ AI tạo/ }).click();
  await expect(page.locator('.ant-message')).toContainText(`khách Chị ${name}`);
  const line = page.locator('.task-line', { hasText: `Gọi lại chị ${name}` });
  await expect(line).toContainText('Gấp');
  await expect(line).toContainText('Gọi điện');
  await api.patch('/agents/copilot', { autonomy: 'off' });

  // Xong với kết quả "Hẹn gọi lại": gợi ý tạo việc gọi lại sáng mai
  await line.locator('.task-done-btn').click();
  const dlg = page.getByRole('dialog', { name: new RegExp(`Xong: Gọi lại chị ${name}`) });
  await dlg.getByText('Hẹn gọi lại').click();
  await dlg.getByRole('button', { name: 'Xong' }).click();
  const next = page.locator('.next-task-modal');
  await expect(next).toContainText(`Gọi lại Chị ${name}`);
  await next.getByRole('button', { name: 'Tạo việc' }).click();
  await expect(page.locator('.task-line', { hasText: `Gọi lại Chị ${name}` })).toBeVisible();
  const open = await api.get('/tasks', { contactId: c.id });
  expect(open.items).toHaveLength(1);

  // Báo cáo
  await page.goto('/tasks/report');
  await expect(page.getByText('Việc đang trễ (hạn xử lý)')).toBeVisible();
  await expect(page.locator('.report-people')).toContainText('Chủ shop');
});
