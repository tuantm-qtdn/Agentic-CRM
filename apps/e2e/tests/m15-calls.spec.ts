import { apiAs, expect, loginPage, test, tokenFor, uniq } from './fixtures';

const phone = () => `09${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;

test('tổng đài giả lập: gọi từ hồ sơ khách, ghi chú trong popup, khách gọi nhỡ tạo việc gọi lại', async ({ page, request, consoleErrors: _ }) => {
  const token = await tokenFor(request);
  const api = apiAs(request, token);
  const tag = uniq();
  const ext = `8${String(Math.floor(Math.random() * 1e5)).padStart(5, '0')}`;
  await api.put('/me/extension', { extension: ext });
  const p1 = phone();
  const c = await api.post('/contacts', { fullName: `Khách gọi ${tag}`, phone: p1 });

  await loginPage(page, token);
  // Gọi ra từ hồ sơ khách
  await page.goto(`/contacts/${c.id}`);
  await page.locator('.call-btn').first().click();
  const pop = page.locator('.call-popup');
  await expect(pop).toContainText(`Gọi đi: ${p1}`);
  await expect(pop).toContainText('Đang quay số');
  await expect(pop).toContainText(`Khách gọi ${tag}`);
  await pop.getByRole('button', { name: 'Nghe máy', exact: true }).click();
  await expect(pop).toContainText('Đang nói chuyện');
  await pop.getByLabel('Kết quả').click();
  await page.locator('.ant-select-item-option', { hasText: 'Hẹn gọi lại' }).click();
  await pop.getByLabel('Ghi chú').fill('Khách hỏi lịch bảo hành');
  await pop.getByRole('button', { name: 'Lưu ghi chú' }).click();
  await expect(page.locator('.ant-message')).toContainText('Đã lưu ghi chú cuộc gọi');
  await pop.getByRole('button', { name: 'Kết thúc' }).click();
  await expect(pop).toContainText('Đã kết thúc');
  await pop.getByRole('button', { name: 'Đóng' }).click();
  await expect(pop).toHaveCount(0);
  await page.getByRole('tab', { name: 'Cuộc gọi' }).click();
  await expect(page.getByRole('tabpanel', { name: 'Cuộc gọi' })).toContainText('Hẹn gọi lại: Khách hỏi lịch bảo hành');

  // Khách lạ gọi đến rồi nhỡ: hồ sơ mới, việc gọi lại
  const p2 = phone();
  await page.goto('/calls');
  await expect(page.getByTestId('my-ext')).toHaveText(ext);
  await page.getByRole('button', { name: 'Giả lập cuộc gọi đến' }).click();
  await page.getByLabel('Số khách gọi').fill(p2);
  await page.getByRole('dialog').getByRole('button', { name: 'Giả lập cuộc gọi đến' }).click();
  await expect(pop).toContainText(`Gọi đến: ${p2}`);
  await pop.getByRole('button', { name: 'Không nghe máy' }).click();
  await expect(pop).toContainText('Nhỡ');
  await pop.getByRole('button', { name: 'Đóng' }).click();
  await expect(page.locator('.ant-table-row', { hasText: p2 })).toContainText('Nhỡ');

  const calls = await api.get('/calls', { q: p2 });
  expect(calls.items).toHaveLength(1);
  const tasks = await api.get('/tasks', { contactId: calls.items[0].contact_id });
  expect(tasks.items.map((t: { title: string }) => t.title)).toContainEqual(expect.stringMatching(new RegExp(`^Gọi lại cho .*${p2}`)));
});
