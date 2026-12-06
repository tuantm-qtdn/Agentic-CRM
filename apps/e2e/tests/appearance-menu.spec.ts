import { apiAs, expect, loginPage, test, tokenFor, uniq } from './fixtures';

/** Tùy chỉnh giao diện: chọn màu menu bên trái, lưu theo tài khoản, về mặc định được. */
test('Giao diện tùy chỉnh: đổi màu nền menu, chữ menu tự đủ tương phản, lưu và về mặc định', async ({ page, request, consoleErrors: _ }) => {
  const owner = apiAs(request, await tokenFor(request));
  const u = uniq();
  const email = `giaodien.${u}@shop-demo.vn`;
  await owner.post('/admin/users', { email, fullName: `Nhân viên giao diện ${u}`, role: 'sales' });
  const token = await tokenFor(request, email);
  await loginPage(page, token);
  await page.goto('/');

  const sider = page.locator('.sidebar');
  const bg = () => sider.evaluate((el) => getComputedStyle(el).backgroundColor);
  await expect.poll(bg).toBe('rgb(255, 255, 255)');

  const openModal = async () => {
    await page.locator('.profile').click();
    await page.getByText('Giao diện (sáng, tối, tùy chỉnh)').click();
    return page.getByRole('dialog', { name: 'Giao diện' });
  };
  let modal = await openModal();
  await modal.getByRole('radio', { name: /Tùy chỉnh/ }).click();
  await modal.getByRole('radio', { name: 'Nền menu: Xanh than' }).click();
  // Xem trước ngay khi chọn
  await expect.poll(bg).toBe('rgb(15, 30, 54)');
  // Chữ mục menu (chưa chọn và đang chọn) phải đủ tương phản WCAG AA (≥ 4,5) với nền
  const ratio = (sel: string) => sider.locator(sel).first().evaluate((el) => {
    const rgb = (s: string) => s.match(/\d+/g)!.slice(0, 3).map(Number);
    const lum = (c: number[]) => { const [r, g, b] = c.map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
    let bgEl: Element | null = el; let bgc = 'rgba(0, 0, 0, 0)';
    while (bgEl && /rgba\(.*, 0\)|transparent/.test(bgc = getComputedStyle(bgEl).backgroundColor)) bgEl = bgEl.parentElement;
    const [x, y] = [lum(rgb(getComputedStyle(el).color)), lum(rgb(bgc))].sort((m, n) => n - m);
    return (x + 0.05) / (y + 0.05);
  });
  // (chờ hiệu ứng chuyển màu của menu chạy xong)
  await expect.poll(() => ratio('.ant-menu-item:not(.ant-menu-item-selected)')).toBeGreaterThanOrEqual(4.5);
  await expect.poll(() => ratio('.ant-menu-item-selected')).toBeGreaterThanOrEqual(4.5);
  await modal.getByRole('button', { name: 'Lưu' }).click();
  await expect(modal).toHaveCount(0);

  const me = await apiAs(request, token).get('/auth/me');
  expect((me.ui_prefs ?? me.uiPrefs).menu_bg).toBe('#0F1E36');
  await page.reload();
  await expect.poll(bg).toBe('rgb(15, 30, 54)');

  modal = await openModal();
  await modal.getByRole('button', { name: 'Đưa màu menu về mặc định' }).click();
  await modal.getByRole('button', { name: 'Lưu' }).click();
  await expect(modal).toHaveCount(0);
  await expect.poll(bg).toBe('rgb(255, 255, 255)');
});
