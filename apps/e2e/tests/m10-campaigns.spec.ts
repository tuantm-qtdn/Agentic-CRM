import { apiAs, expect, loginPage, test, tokenFor, uniq } from './fixtures';

test('chiến dịch SMS: chọn phân khúc, thấy số người nhận, chia A/B, gửi ngay rồi xem số liệu', async ({ page, request, consoleErrors: _ }) => {
  const token = await tokenFor(request);
  const api = apiAs(request, token);
  const tag = uniq().toLowerCase().replace(/[^a-z0-9]/g, '');
  for (let i = 0; i < 3; i++) {
    const c = await api.post('/contacts', { fullName: `Khách CD ${tag} ${i}`, phone: `09${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`, tags: [tag] });
    if (i < 2) await api.post(`/contacts/${c.id}/consents`, { channel: 'sms', purpose: 'marketing', granted: true, source: 'staff', evidenceNote: 'Đồng ý tại quầy' });
  }
  await api.post('/segments', { name: `Phân khúc ${tag}`, filter: { tags: [tag] }, shared: true });
  await api.post('/sms/templates', { code: `a_${tag}`, name: `Mẫu A ${tag}`, body: '{shop}: {name} oi, giam {pct}', purpose: 'marketing' });
  await api.post('/sms/templates', { code: `b_${tag}`, name: `Mẫu B ${tag}`, body: '{shop} tang ma {pct}', purpose: 'marketing' });

  await loginPage(page, token);
  await page.goto('/campaigns');
  await page.getByRole('button', { name: 'Tạo chiến dịch' }).click();
  const dr = page.locator('.ant-drawer', { hasText: 'Tạo chiến dịch' });
  await dr.getByLabel('Tên chiến dịch').fill(`CD ${tag}`);
  await dr.getByLabel('Phân khúc').fill(`Phân khúc ${tag}`);
  await page.locator('.ant-select-item-option', { hasText: `Phân khúc ${tag}` }).click();
  await dr.getByLabel('Mẫu A').fill(`Mẫu A ${tag}`);
  await page.locator('.ant-select-item-option', { hasText: `Mẫu A ${tag}` }).click();
  await expect(dr.locator('.campaign-audience')).toContainText('2 khách sẽ nhận tin');
  await expect(dr.locator('.campaign-audience')).toContainText('Phân khúc có 3 khách');
  await dr.getByLabel('Mẫu B').fill(`Mẫu B ${tag}`);
  await page.locator('.ant-select-item-option', { hasText: `Mẫu B ${tag}` }).click();
  await dr.getByLabel('pct').fill('15%');
  await dr.getByRole('button', { name: 'Gửi…' }).click();
  const dlg = page.getByRole('dialog', { name: 'Gửi chiến dịch' });
  await dlg.getByRole('button', { name: 'Gửi cho 2 khách' }).click();
  await expect(page.locator('.ant-message')).toContainText('Đã bắt đầu gửi');

  const row = page.locator('.ant-table-row', { hasText: `CD ${tag}` });
  await expect(row).toContainText('A/B');
  await row.click();
  const det = page.locator('.ant-drawer', { hasText: 'Mẫu A' }).last();
  await expect(det.locator('.campaign-stats')).toContainText('Người nhận');
  await expect(det).toContainText('So sánh A/B');
  await expect(det).toContainText('1 chưa đồng ý');
});
