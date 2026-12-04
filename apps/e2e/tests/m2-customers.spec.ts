import { apiAs, expect, loginPage, test, tokenFor, uniq } from './fixtures';

test('gộp hồ sơ trùng SĐT ở màn Gộp trùng, link cũ chuyển sang hồ sơ giữ lại, hoàn tác được', async ({ page, request, consoleErrors: _ }) => {
  const token = await tokenFor(request);
  const api = apiAs(request, token);
  const u = uniq();
  const phone = `07${String(Date.now()).slice(-8)}`;
  const keep = await api.post('/contacts', { fullName: `Trùng Giữ ${u}`, phone });
  const dup = await api.post('/contacts', { fullName: `Trùng Gộp ${u}`, email: `gop.${u}@x.vn` });
  // Hồ sơ thứ hai nhận cùng SĐT sau (ví dụ khách gõ trong chat)
  await api.patch(`/contacts/${dup.id}`, { phone })
  await api.post('/duplicates/scan', {});

  await loginPage(page, token);
  await page.goto(`/duplicates?q=${encodeURIComponent(`Trùng Giữ ${u}`)}`);
  const row = page.locator('.ant-table-row', { hasText: `Trùng Giữ ${u}` });
  await expect(row).toContainText('Trùng số điện thoại');
  await row.getByRole('button', { name: 'So sánh và gộp' }).click();
  const dlg = page.getByRole('dialog', { name: 'So sánh và gộp hồ sơ' });
  // Giữ hồ sơ "Trùng Giữ" (cột tương ứng), email trống nên tự lấy từ hồ sơ kia
  const keepCol = (await dlg.locator('thead').textContent())!.indexOf('Giữ hồ sơ 1') >= 0 && (await dlg.locator('tbody tr').first().textContent())!.includes(`Trùng Giữ ${u}`) ? 'Giữ hồ sơ 1' : 'Giữ hồ sơ 2';
  await dlg.getByRole('radio', { name: keepCol }).check();
  await dlg.getByRole('button', { name: 'Gộp hồ sơ' }).click();
  await expect(dlg).toHaveCount(0);

  await page.goto(`/contacts/${dup.id}`);
  await expect(page).toHaveURL(new RegExp(`/contacts/${keep.id}`));
  await expect(page.getByRole('heading', { name: `Trùng Giữ ${u}` })).toBeVisible();
  await expect(page.locator('.ant-descriptions').getByText(`gop.${u}@x.vn`)).toBeVisible();

  await page.getByRole('tab', { name: 'Gộp hồ sơ' }).click();
  await page.getByRole('button', { name: /Hoàn tác/ }).click();
  await page.locator('.ant-popconfirm').getByRole('button', { name: 'Hoàn tác' }).click();
  await expect(page.getByText(`Đã tách lại hồ sơ Trùng Gộp ${u}`)).toBeVisible();
  const back = await api.get(`/contacts/${dup.id}`);
  expect(back.full_name).toBe(`Trùng Gộp ${u}`);
});

test('công ty: tạo, gắn người liên hệ, trang công ty thấy người liên hệ', async ({ page, request, consoleErrors: _ }) => {
  const token = await tokenFor(request);
  const api = apiAs(request, token);
  const u = uniq();
  await loginPage(page, token);
  await page.goto('/companies');
  await page.getByRole('button', { name: 'Thêm công ty' }).click();
  const drawer = page.locator('.ant-drawer');
  await drawer.locator('#name').fill(`Công ty Thử ${u}`);
  await drawer.locator('#taxCode').fill(`01${String(Date.now()).slice(-8)}`);
  await drawer.getByRole('button', { name: 'Lưu' }).click();
  await expect(page.getByRole('heading', { name: `Công ty Thử ${u}` })).toBeVisible();
  const companyId = page.url().split('/companies/')[1]!.split(/[?#]/)[0]!;
  const c = await api.post('/contacts', { fullName: `Liên hệ ${u}`, companyId });
  await page.reload();
  await expect(page.getByRole('link', { name: `Liên hệ ${u}` })).toBeVisible();
  await page.getByRole('link', { name: `Liên hệ ${u}` }).click();
  await expect(page).toHaveURL(new RegExp(`/contacts/${c.id}`));
  await expect(page.locator('.ant-descriptions').getByRole('link', { name: `Công ty Thử ${u}` })).toBeVisible();
});

test('lọc nâng cao rồi lưu thành phân khúc, chọn lại phân khúc ra đúng khách', async ({ page, request, consoleErrors: _ }) => {
  const token = await tokenFor(request);
  const api = apiAs(request, token);
  const u = uniq();
  const tag = `pk${u}`;
  await api.post('/contacts', { fullName: `Phân khúc Nữ ${u}`, tags: [tag], gender: 'female' });
  await api.post('/contacts', { fullName: `Phân khúc Nam ${u}`, tags: [tag], gender: 'male' });
  await loginPage(page, token);
  await page.goto(`/contacts?tags=${tag}&gender=female`);
  await expect(page.locator('.ant-table-row')).toHaveCount(1);
  await page.getByRole('button', { name: 'Lưu phân khúc' }).click();
  const dlg = page.getByRole('dialog', { name: 'Lưu thành phân khúc' });
  await dlg.getByLabel('Tên phân khúc').fill(`Khách nữ ${u}`);
  await dlg.getByRole('button', { name: 'Lưu' }).click();
  await expect(page).toHaveURL(/segmentId=/);
  await expect(page.locator('.ant-table-row')).toHaveCount(1);
  await expect(page.locator('.ant-table-row')).toContainText(`Phân khúc Nữ ${u}`);
});
