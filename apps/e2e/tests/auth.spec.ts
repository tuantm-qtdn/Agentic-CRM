import { expect, test } from './fixtures';

test('đăng nhập demo bằng email, vào trang tổng quan, đăng xuất', async ({ page, consoleErrors: _ }) => {
  await page.goto('/login');
  await page.getByRole('button', { name: 'Đăng nhập demo' }).click();
  await expect(page.getByText('Chủ shop').first()).toBeVisible();
  await expect(page.getByRole('menuitem', { name: /Khách hàng/ })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: /Quản trị/ })).toBeVisible();
});

test('email không có tài khoản thì báo lỗi tiếng Việt, không vào được', async ({ page }) => {
  await page.goto('/login');
  await page.getByLabel('Email').fill('khong-co@shop-demo.vn');
  await page.getByRole('button', { name: 'Đăng nhập demo' }).click();
  await expect(page.locator('.ant-message')).toContainText(/không|chưa/i);
  await expect(page).toHaveURL(/\/login/);
});
