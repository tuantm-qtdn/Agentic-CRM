import { API_URL as API } from '../playwright.config';
import { apiAs, expect, loginPage, test, tokenFor, uniq } from './fixtures';

test('lịch hẹn: xem theo nhân viên, đặt nhanh ở ô trống, khách đến, xong, link iCal', async ({ page, request, consoleErrors: _ }) => {
  const token = await tokenFor(request);
  const api = apiAs(request, token);
  const tag = uniq();
  const me = await api.get('/auth/me');
  // Ngày xa ngẫu nhiên để không trùng lịch của lần chạy trước
  const day = new Date(Date.UTC(2032, 0, 1) + Math.floor(Math.random() * 3000) * 86_400_000);
  const ymd = day.toISOString().slice(0, 10);
  const at = (h: number) => new Date(`${ymd}T${String(h).padStart(2, '0')}:00:00+07:00`).toISOString();
  const c = await api.post('/contacts', { fullName: `Chị Thu ${tag}` });
  const a = await api.post('/appointments', { contactId: c.id, staffId: me.userId, startsAt: at(10), durationMinutes: 60 });
  // Trùng giờ của cùng nhân viên bị chặn
  const clash = await request.post(`${API}/api/v1/appointments`, { headers: { authorization: `Bearer ${token}` }, data: { contactId: c.id, staffId: me.userId, startsAt: at(10) } });
  expect(clash.status()).toBe(409);

  await loginPage(page, token);
  await page.goto(`/calendar?d=${ymd}`);
  const block = page.getByTestId(`appt-${a.id}`);
  await expect(block).toContainText(`Chị Thu ${tag}`);

  // Khách đến rồi xong
  await block.click();
  const drawer = page.getByRole('dialog', { name: a.title });
  await drawer.getByRole('button', { name: 'Khách đến' }).click();
  await expect(drawer.getByText('Khách đã đến')).toBeVisible();
  await drawer.getByRole('button', { name: 'Xong' }).click();
  await page.getByRole('dialog', { name: 'Xong lịch hẹn' }).getByRole('button', { name: 'Xong' }).click();
  await expect(drawer.locator('.ant-descriptions').getByText('Xong', { exact: true })).toBeVisible();
  await expect(drawer.getByText('Chưa gửi tin nào')).toBeVisible();
  await drawer.getByRole('button', { name: /^(Close|Đóng)$/ }).click();

  // Đặt nhanh: bấm ô 14:00 ở cột của mình
  const col = page.locator('.cal-col').filter({ has: page.getByTestId(`appt-${a.id}`) });
  const area = col.locator('> div').nth(1);
  const box = (await area.boundingBox())!;
  await area.click({ position: { x: box.width / 2, y: 6 * 56 + 5 } }); // 08:00 + 6 giờ
  const book = page.getByRole('dialog', { name: 'Đặt lịch hẹn' });
  await expect(book.getByLabel('Giờ hẹn')).toHaveValue(`${ymd.split('-').reverse().join('/')} 14:00`);
  await book.getByLabel('Khách hàng').fill(`Chị Thu ${tag}`);
  await page.locator('.ant-select-item-option', { hasText: `Chị Thu ${tag}` }).click();
  await book.getByRole('button', { name: 'Đặt lịch' }).click();
  await expect(col.locator('.cal-appt', { hasText: '14:00' })).toBeVisible();

  // Hồ sơ khách: tab Lịch hẹn
  await page.goto(`/contacts/${c.id}`);
  await page.getByRole('tab', { name: 'Lịch hẹn' }).click();
  await expect(page.getByRole('row').filter({ hasText: 'Xong' })).toHaveCount(1);

  // Link iCal riêng: lịch, việc từ 30 ngày trước đến 90 ngày tới
  await api.post('/tasks', { title: `Gọi chị Thu ${tag}`, dueAt: new Date(Date.now() + 86_400_000).toISOString() });
  await page.goto(`/calendar?d=${ymd}`);
  await page.getByRole('button', { name: 'Nhắc của tôi' }).click();
  await page.getByRole('button', { name: /Tạo (lại )?link/ }).click();
  const link = (await page.locator('.ical-link').innerText()).trim();
  const ics = await request.get(link);
  expect(ics.status()).toBe(200);
  expect(await ics.text()).toContain(`SUMMARY:Việc: Gọi chị Thu ${tag}`);
});
