import { apiAs, expect, loginPage, test, tokenFor, uniq } from './fixtures';

test('ghi đồng ý nhận tin có bằng chứng ở tab Đồng ý nhận tin, rồi rút đồng ý', async ({ page, request, consoleErrors: _ }) => {
  const token = await tokenFor(request);
  const api = apiAs(request, token);
  const u = uniq();
  const c = await api.post('/contacts', { fullName: `Đồng Ý ${u}`, phone: `08${String(Date.now()).slice(-8)}` });
  await loginPage(page, token);
  await page.goto(`/contacts/${c.id}`);
  await page.getByRole('tab', { name: 'Đồng ý nhận tin' }).click();
  const zalo = page.locator('.ant-table-row', { hasText: 'Zalo' }).first();
  await expect(zalo).toContainText('Chưa rõ');
  await zalo.getByRole('button', { name: 'Ghi đồng ý' }).nth(1).click();
  const drawer = page.locator('.ant-drawer', { hasText: 'Ghi nhận khách đồng ý nhận tin' });
  await drawer.getByRole('button', { name: 'Ghi nhận' }).click();
  await expect(drawer.getByText('Mô tả bằng chứng (ít nhất 5 ký tự)')).toBeVisible();
  await drawer.locator('#evidenceNote').fill('Khách đồng ý qua cuộc gọi, có ghi âm');
  await drawer.getByRole('button', { name: 'Ghi nhận' }).click();
  await expect(drawer).toBeHidden();
  await expect(page.getByText('Khách đồng ý qua cuộc gọi, có ghi âm')).toBeVisible();

  await zalo.getByRole('button', { name: 'Rút' }).click();
  await page.locator('.ant-popconfirm').getByRole('button', { name: 'Rút' }).click();
  await expect(page.getByText('Đã ghi nhận rút đồng ý')).toBeVisible();
  const hist = await api.get(`/contacts/${c.id}/consents`);
  expect(hist[0]).toMatchObject({ channel: 'zalo', purpose: 'marketing', granted: false });
});

test('phiếu yêu cầu xóa dữ liệu: tạo từ hồ sơ, ẩn danh ở màn Yêu cầu, nhật ký truy cập ghi lần xem', async ({ page, request, consoleErrors: _ }) => {
  const token = await tokenFor(request);
  const api = apiAs(request, token);
  const u = uniq();
  const c = await api.post('/contacts', { fullName: `Xóa Dữ Liệu ${u}`, email: `xoa.${u}@x.vn` });
  await loginPage(page, token);
  await page.goto(`/contacts/${c.id}`);
  await page.getByRole('button', { name: 'Yêu cầu của khách' }).click();
  const drawer = page.locator('.ant-drawer', { hasText: 'Ghi nhận yêu cầu của khách' });
  await drawer.locator('#kind').click();
  await page.locator('.ant-select-item-option', { hasText: 'Xóa dữ liệu' }).click();
  await expect(drawer.getByText(/Không khôi phục được/)).toBeVisible();
  await drawer.locator('#verification').fill('Gọi lại đúng SĐT trong hồ sơ');
  await drawer.getByRole('button', { name: 'Tạo phiếu' }).click();
  await expect(page.getByText(/Đã tạo phiếu YC/)).toBeVisible();

  await page.goto(`/privacy?q=${encodeURIComponent(`Xóa Dữ Liệu ${u}`)}`);
  const row = page.locator('.ant-table-row', { hasText: `Xóa Dữ Liệu ${u}` });
  await expect(row).toContainText('Còn 20 ngày');
  await row.click();
  await page.getByRole('button', { name: 'Ẩn danh hồ sơ' }).click();
  await page.locator('.ant-popconfirm').getByRole('button', { name: 'Ẩn danh' }).click();
  await expect(page.getByText('Đã ẩn danh hồ sơ và đóng phiếu')).toBeVisible();

  const after = await api.get(`/contacts/${c.id}`);
  expect(after.full_name).toBe('Khách đã ẩn danh');
  expect(after.email).toBeNull();
  await page.goto(`/contacts/${c.id}`);
  await expect(page.getByText(/Hồ sơ đã ẩn danh ngày/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sửa' })).toHaveCount(0);

  await page.goto('/admin/access-logs?action=view');
  await expect(page.locator('.ant-table-row').first()).toContainText('Xem hồ sơ');
});

test('khách bấm link hủy nhận tin (không đăng nhập) thì rút đồng ý ngay', async ({ browser, request }) => {
  const token = await tokenFor(request);
  const api = apiAs(request, token);
  const u = uniq();
  const c = await api.post('/contacts', { fullName: `Hủy Tin ${u}`, email: `huy.${u}@x.vn` });
  await api.post(`/contacts/${c.id}/consents`, { channel: 'email', purpose: 'marketing', granted: true, source: 'web_form', evidenceNote: 'Form đăng ký nhận bản tin' });
  const { url } = await api.get(`/contacts/${c.id}/unsubscribe-link?channel=email`);
  const t = new URL(url).searchParams.get('t')!;

  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.goto(`/unsubscribe?t=${encodeURIComponent(t)}`);
  await expect(page.getByText(/Hủy nhận tin từ/)).toBeVisible();
  await page.getByRole('button', { name: 'Xác nhận hủy nhận tin' }).click();
  await expect(page.getByText('Bạn đã hủy nhận tin')).toBeVisible();
  await ctx.close();

  const hist = await api.get(`/contacts/${c.id}/consents`);
  expect(hist.find((h: any) => h.channel === 'email' && h.purpose === 'marketing')).toMatchObject({ granted: false, source: 'unsubscribe_link' });
});
