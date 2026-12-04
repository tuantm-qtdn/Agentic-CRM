import { apiAs, expect, loginPage, test, tokenFor, uniq } from './fixtures';

test('vai trò chỉ xem khách mình phụ trách: không thấy khách người khác, không có menu quản trị', async ({ page, request }) => {
  const owner = apiAs(request, await tokenFor(request));
  const u = uniq();
  await owner.put(`/admin/roles/xem_rieng_${u}`, { name: `Xem riêng ${u}`, permissions: ['contact:read', 'contact:write'], dataScope: 'own' });
  const email = `nv.${u}@shop-demo.vn`;
  await owner.post('/admin/users', { email, fullName: `Nhân viên ${u}`, role: `xem_rieng_${u}` });
  const ownerContact = await owner.post('/contacts', { fullName: `Khách của chủ ${u}` });

  const staffToken = await tokenFor(request, email);
  const staff = apiAs(request, staffToken);
  await staff.post('/contacts', { fullName: `Khách của nhân viên ${u}` });

  await loginPage(page, staffToken);
  await page.goto(`/contacts?q=${u}`);
  await expect(page.locator('.ant-table-row')).toHaveCount(1);
  await expect(page.locator('.ant-table-row')).toContainText(`Khách của nhân viên ${u}`);
  await expect(page.getByRole('menuitem', { name: /Quản trị/ })).toHaveCount(0);
  await expect(page.getByRole('menuitem', { name: /Đơn hàng/ })).toHaveCount(0);

  // Mở thẳng hồ sơ khách của người khác: không tìm thấy
  await page.goto(`/contacts/${ownerContact.id}`);
  await expect(page.getByText('Không tìm thấy khách hàng')).toBeVisible();
});
