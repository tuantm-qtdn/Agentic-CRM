import { apiAs, expect, loginPage, test, tokenFor, uniq } from './fixtures';

test('K9: mở mục không có quyền thì thấy trang báo chưa có quyền, không trắng trang', async ({ page, request, consoleErrors: _ }) => {
  const owner = apiAs(request, await tokenFor(request));
  const u = uniq();
  await owner.put(`/admin/roles/chi_khach_${u}`, { name: `Chỉ khách ${u}`, permissions: ['contact:read'], dataScope: 'own' });
  const email = `k9.${u}@shop-demo.vn`;
  await owner.post('/admin/users', { email, fullName: `Nhân viên K9 ${u}`, role: `chi_khach_${u}` });
  await loginPage(page, await tokenFor(request, email));
  for (const path of ['/orders', '/admin/users', '/sales/reports']) {
    await page.goto(path);
    await expect(page.locator('.no-access')).toContainText('Bạn chưa có quyền xem mục này');
  }
  await page.getByRole('button', { name: 'Về trang chính' }).click();
  await expect(page.locator('.no-access')).toHaveCount(0);
});

test('K7: tài khoản chỉ có email được hỏi tên ở lần đăng nhập đầu; "Để sau" thì không hỏi lại trong phiên', async ({ page, request, consoleErrors: _ }) => {
  const owner = apiAs(request, await tokenFor(request));
  const u = uniq();
  const email = `k7.${u}@shop-demo.vn`;
  await owner.post('/admin/users', { email, fullName: email, role: 'sales' });
  const token = await tokenFor(request, email);
  await loginPage(page, token);
  await page.goto('/');
  const modal = page.getByRole('dialog', { name: 'Tên của bạn là gì?' });
  await modal.getByRole('button', { name: 'Để sau' }).click();
  await expect(modal).toHaveCount(0);
  await page.reload();
  await expect(page.locator('.name-prompt')).toHaveCount(0);

  // Phiên mới: hỏi lại, nhập tên thì lưu
  await page.evaluate(() => sessionStorage.clear());
  await page.reload();
  await modal.getByLabel('Họ và tên').fill(`Lê Thị Mai ${u}`);
  await modal.getByRole('button', { name: 'Lưu' }).click();
  await expect(modal).toHaveCount(0);
  const me = await apiAs(request, token).get('/auth/me');
  expect(me.full_name ?? me.fullName).toBe(`Lê Thị Mai ${u}`);
});

test('K5: đặt lịch vào giờ đã qua thì có cảnh báo kiểm tra lại', async ({ page, request, consoleErrors: _ }) => {
  const token = await tokenFor(request);
  const api = apiAs(request, token);
  const me = await api.get('/auth/me');
  const u = uniq();
  // Ngày đã qua ngẫu nhiên, có sẵn một lịch để tìm cột của mình
  const day = new Date(Date.UTC(2021, 0, 1) + Math.floor(Math.random() * 1000) * 86_400_000);
  const ymd = day.toISOString().slice(0, 10);
  const c = await api.post('/contacts', { fullName: `Anh Khoa ${u}` });
  const a = await api.post('/appointments', { contactId: c.id, staffId: me.userId, startsAt: new Date(`${ymd}T16:00:00+07:00`).toISOString(), durationMinutes: 30 });
  await loginPage(page, token);
  await page.goto(`/calendar?d=${ymd}`);
  const col = page.locator('.cal-col').filter({ has: page.getByTestId(`appt-${a.id}`) });
  const area = col.locator('> div').nth(1);
  const box = (await area.boundingBox())!;
  await area.click({ position: { x: box.width / 2, y: 5 } });
  const book = page.getByRole('dialog', { name: 'Đặt lịch hẹn' });
  await expect(book.locator('.book-past-warning')).toContainText('đã qua');
});
