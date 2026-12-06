import { apiAs, expect, loginPage, test, tokenFor, uniq } from './fixtures';

/** BĐS 1: trường tùy chỉnh cho mọi đối tượng: quản trị theo tab, kéo thả, xem trước; nhập ở chi tiết lead; lọc danh sách. */
test('trường tùy chỉnh lead: tạo theo nhóm, sửa ở "Thông tin thêm", lọc danh sách, chia báo cáo', async ({ page, request, consoleErrors: _ }) => {
  const token = await tokenFor(request);
  const api = apiAs(request, token);
  const u = uniq();
  const area = `Khu ${u}`;
  const f1 = await api.put('/admin/custom-fields', { entity: 'lead', key: `khu_${u}`, label: `Khu vực ${u}`, type: 'select', options: [area, 'Nơi khác'], group: `Nhu cầu ${u}` });
  const f2 = await api.put('/admin/custom-fields', { entity: 'lead', key: `ns_${u}`, label: `Ngân sách ${u}`, type: 'money', group: `Nhu cầu ${u}`, min: 0 });
  const f3 = await api.put('/admin/custom-fields', { entity: 'lead', key: `tl_${u}`, label: `Gấp đôi ${u}`, type: 'formula', formula: `ns_${u} * 2`, group: `Nhu cầu ${u}` });
  const c = await api.post('/contacts', { fullName: `Khách BĐS ${u}`, phone: `09${String(Date.now()).slice(-8)}` });
  const { lead } = await api.post('/leads', { contactId: c.id, source: 'referral' });

  try {
    await loginPage(page, token);
    // Quản trị: tab Lead có nhóm và các trường; xem trước form
    await page.goto('/admin/custom-fields');
    await page.getByRole('tab', { name: 'Lead' }).click();
    await expect(page.locator('.cf-row', { hasText: `Khu vực ${u}` })).toBeVisible();
    await expect(page.getByText(`Nhu cầu ${u}`).first()).toBeVisible();
    await expect(page.locator('.cf-row', { hasText: `Gấp đôi ${u}` })).toContainText(`= ns_${u} * 2`);
    await page.getByRole('button', { name: 'Xem trước form' }).click();
    await expect(page.locator('.ant-modal')).toContainText(`Ngân sách ${u}`);
    await page.locator('.ant-modal-close').click();

    // Kéo trường ngân sách lên trước khu vực rồi lưu thứ tự
    await page.locator('.cf-row', { hasText: `Ngân sách ${u}` }).dragTo(page.locator('.cf-row', { hasText: `Khu vực ${u}` }));
    await page.getByRole('button', { name: 'Lưu thứ tự' }).click();
    await expect(page.getByRole('button', { name: 'Lưu thứ tự' })).toHaveCount(0);
    const order = (await api.get('/admin/custom-fields', { entity: 'lead' })).map((x: any) => x.key);
    expect(order.indexOf(`ns_${u}`)).toBeLessThan(order.indexOf(`khu_${u}`));

    // Chi tiết lead: sửa ở "Thông tin thêm", công thức tự tính
    await page.goto(`/sales/leads?open=${lead.id}`);
    const drawer = page.locator('.ant-drawer', { hasText: `Khách BĐS ${u}` });
    await expect(drawer).toContainText('Thông tin thêm');
    await drawer.getByRole('button', { name: 'Sửa' }).last().click();
    const modal = page.locator('.ant-modal', { hasText: 'Sửa thông tin thêm' });
    await modal.getByLabel(`Khu vực ${u}`).click();
    await page.locator('.ant-select-dropdown:visible').getByTitle(area).click();
    await modal.getByLabel(`Ngân sách ${u}`).fill('3500000000');
    await modal.getByRole('button', { name: 'Lưu' }).click();
    await expect(modal).toHaveCount(0);
    await expect(drawer).toContainText(area);
    await expect(drawer).toContainText('7.000.000.000');

    // Danh sách lọc theo trường: ra đúng lead
    await page.goto(`/sales/leads?cf=${encodeURIComponent(JSON.stringify({ [`khu_${u}`]: [area] }))}`);
    await expect(page.getByRole('link', { name: `Khách BĐS ${u}` })).toBeVisible();
    await expect(page.locator('.ant-table-row')).toHaveCount(1);

    // Báo cáo: chia lead mới theo trường lựa chọn
    const r = await api.post('/analytics/query', { metric: 'new_leads', period: 'today', groupBy: 'custom', field: `khu_${u}` });
    expect(r.rows.find((x: any) => x.label === area)?.value).toBe(1);
  } finally {
    for (const f of [f3, f2, f1]) await api.del(`/admin/custom-fields/${f.id}`);
  }
});
