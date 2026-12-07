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

test('menu và bảng Lead giữ bố cục khi đổi kích thước cửa sổ', async ({ page, request, consoleErrors: _ }) => {
  await loginPage(page, await tokenFor(request));
  await page.goto('/sales/leads');
  const sidebar = page.locator('.sidebar');
  const main = page.locator('main');
  const sales = sidebar.getByText('Bán hàng', { exact: true });
  const panel = page.getByRole('complementary', { name: 'Bán hàng', exact: true });
  const title = main.getByRole('heading', { name: 'Lead', exact: true });

  await expect(title).toBeVisible();
  await sales.click();
  await expect(panel).toBeVisible();
  await expect.poll(async () => {
    const menuBox = await panel.boundingBox();
    const contentBox = await main.boundingBox();
    return !!menuBox && !!contentBox && menuBox.x + menuBox.width <= contentBox.x;
  }).toBe(true);

  await page.setViewportSize({ width: 768, height: 1024 });
  await expect(sidebar).toBeHidden();
  await expect(title).toBeInViewport();
  await page.getByRole('button', { name: 'Mở menu' }).click();
  await expect(sidebar.locator('.sb-foot')).toBeVisible();

  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(sales).toBeVisible();
  await expect(panel).toBeHidden();
  await expect(main.getByRole('columnheader', { name: 'Khách hàng' })).toHaveCSS('white-space', 'nowrap');
  await expect(main.getByRole('columnheader', { name: 'Nhu cầu' })).toHaveCSS('white-space', 'nowrap');

  await page.setViewportSize({ width: 375, height: 812 });
  await expect(sidebar).toBeHidden();
  await expect(page.locator('.profile .av')).toBeInViewport({ ratio: 1 });
  const table = main.locator('.list-table-scroll .ant-table-content');
  await expect.poll(() => table.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
});

test('Email giữ bộ lọc và thao tác cùng hàng, Hộp thư hiện đủ nội dung giả lập', async ({ page, request, consoleErrors: _ }) => {
  await loginPage(page, await tokenFor(request));
  await page.goto('/email');
  const search = page.getByPlaceholder('Tìm theo email, tên khách, tiêu đề');
  const settings = page.getByRole('button', { name: /Nối dịch vụ email/ });
  await page.locator('.sidebar').getByRole('menuitem', { name: /Hộp thư/ }).click();
  await expect(page.getByRole('complementary', { name: 'Hộp thư' })).toBeVisible();
  await expect(search).toBeVisible();
  await expect(settings).toBeVisible();
  await expect.poll(async () => {
    const searchBox = await search.boundingBox();
    const settingsBox = await settings.boundingBox();
    if (!searchBox || !settingsBox) return 0;
    return Math.min(searchBox.y + searchBox.height, settingsBox.y + settingsBox.height) - Math.max(searchBox.y, settingsBox.y);
  }).toBeGreaterThan(0);

  await page.goto('/inbox');
  const example = page.getByRole('textbox', { name: 'Tin giả lập' });
  await expect(example).toHaveValue('Shop ơi kem chống nắng giá bao nhiêu?');
  await expect.poll(() => example.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
});

test('route workflow cũ mở danh sách, bảng cuộn ngang khi có panel menu', async ({ page, request, consoleErrors: _ }) => {
  await loginPage(page, await tokenFor(request));
  await page.goto('/automation/workflows?test=legacy#workflows');
  await expect(page).toHaveURL(/\/automation\?test=legacy#workflows$/);
  await expect(page.getByRole('heading', { name: 'Workflow tự động' })).toBeVisible();
  await page.locator('.sidebar').getByText('AI & Tự động hóa', { exact: true }).click();
  await expect(page.getByRole('complementary', { name: 'AI & Tự động hóa' })).toBeVisible();

  const table = page.locator('main .list-table-scroll .ant-table-content');
  await expect.poll(() => table.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeGreaterThan(0);
  await expect(table.getByRole('columnheader', { name: 'Tên', exact: true })).toHaveCSS('white-space', 'nowrap');
});
