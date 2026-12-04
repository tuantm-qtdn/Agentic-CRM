import { apiAs, expect, loginPage, test, tokenFor, uniq } from './fixtures';

test('cho nhân viên nghỉ việc: xem trước số bản ghi, chọn người nhận, khách chuyển sang người nhận', async ({ page, request, consoleErrors: _ }) => {
  const ownerToken = await tokenFor(request);
  const owner = apiAs(request, ownerToken);
  const u = uniq();
  const leaving = await owner.post('/admin/users', { email: `nghi.${u}@shop-demo.vn`, fullName: `Nghỉ ${u}`, role: 'sales' });
  const receiver = await owner.post('/admin/users', { email: `nhan.${u}@shop-demo.vn`, fullName: `Nhận ${u}`, role: 'sales' });
  const staff = apiAs(request, await tokenFor(request, `nghi.${u}@shop-demo.vn`));
  await staff.post('/contacts', { fullName: `Khách bàn giao ${u}` });

  await loginPage(page, ownerToken);
  await page.goto('/admin/users');
  await page.getByPlaceholder('Tìm tên, email, số điện thoại').fill(u);
  await page.getByPlaceholder('Tìm tên, email, số điện thoại').press('Enter');
  const row = page.locator('.ant-table-row', { hasText: `Nghỉ ${u}` });
  await row.getByRole('button', { name: 'Thao tác' }).click();
  await page.getByRole('menuitem', { name: /Cho nghỉ việc/ }).click();
  const dlg = page.getByRole('dialog', { name: `Cho Nghỉ ${u} nghỉ việc` });
  await expect(dlg.locator('.ant-descriptions-row', { hasText: 'Khách hàng' })).toContainText('1');
  await dlg.getByRole('combobox').fill(`Nhận ${u}`);
  await page.locator('.ant-select-item-option', { hasText: `Nhận ${u}` }).click();
  await dlg.getByRole('button', { name: 'Bàn giao và cho nghỉ' }).click();
  await expect(dlg).toHaveCount(0);

  const contacts = await owner.get('/contacts', { q: `Khách bàn giao ${u}` });
  const items = contacts.items ?? contacts;
  expect(items[0].owner_id).toBe(receiver.id);
  const left = await owner.get('/admin/users', { status: 'left', q: u });
  expect(left.map((x: any) => x.id)).toContain(leaving.id);
});

test('sửa thông tin cửa hàng và giờ làm việc', async ({ page, request, consoleErrors: _ }) => {
  const ownerToken = await tokenFor(request);
  const owner = apiAs(request, ownerToken);
  const before = await owner.get('/settings/tenant');
  const phone = `09${Date.now().toString().slice(-8)}`;
  await loginPage(page, ownerToken);
  await page.goto('/admin/store');
  await expect(page.getByLabel('Tên cửa hàng')).toHaveValue(before.name);
  await page.getByLabel('Số điện thoại').fill(phone);
  await page.getByRole('button', { name: 'Lưu' }).click();
  await expect(page.getByText('Đã lưu thông tin cửa hàng')).toBeVisible();
  const after = await owner.get('/settings/tenant');
  expect(after.phone).toBe(phone);
  expect(after.name).toBe(before.name);
});

test('tạo nhóm trong chi nhánh, xếp nhân viên vào nhóm', async ({ page, request, consoleErrors: _ }) => {
  const ownerToken = await tokenFor(request);
  const owner = apiAs(request, ownerToken);
  const u = uniq();
  const branch = await owner.post('/admin/branches', { name: `CN ${u}` });
  await loginPage(page, ownerToken);
  await page.goto('/admin/branches');
  await page.getByRole('button', { name: 'Thêm nhóm' }).click();
  const dlg = page.getByRole('dialog', { name: 'Thêm nhóm' });
  await dlg.getByLabel('Tên nhóm').fill(`Nhóm ${u}`);
  await dlg.getByLabel('Chi nhánh').fill(`CN ${u}`);
  await page.locator('.ant-select-item-option', { hasText: `CN ${u}` }).click();
  await dlg.getByRole('button', { name: 'Lưu' }).click();
  await expect(page.locator('.ant-table-row', { hasText: `Nhóm ${u}` })).toBeVisible();

  const team = (await owner.get('/admin/teams', { branchId: branch.id }))[0];
  const user = await owner.post('/admin/users', { email: `nhom.${u}@shop-demo.vn`, fullName: `Thành viên ${u}`, role: 'sales', branchId: branch.id, teamId: team.id });
  expect(user.team_id).toBe(team.id);
});
