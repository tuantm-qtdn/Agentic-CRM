import { apiAs, expect, loginPage, test, tokenFor, uniq } from './fixtures';

test('báo cáo bán hàng: lead tạo đơn ngay được tính là thắng theo nguồn; cơ hội thua hiện ở lý do thua', async ({ page, request, consoleErrors: _ }) => {
  const token = await tokenFor(request);
  const api = apiAs(request, token);
  const u = uniq();
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' });
  const before = await api.get('/sales/report', { from: today, to: today });
  const c = await api.post('/contacts', { fullName: `Khách BC ${u}` });
  const { lead } = await api.post('/leads', { contactId: c.id, source: 'referral' });
  const products = await api.get('/products/picker');
  await api.post(`/leads/${lead.id}/order`, { items: [{ productId: products.find((p: any) => p.stock > 0).id, quantity: 1 }] });
  const [pipeline] = await api.get('/pipelines');
  const deal = await api.post('/deals', { title: `Thua BC ${u}`, contactId: c.id, pipelineId: pipeline.id, amountVnd: 700_000 });
  const reasons = await api.get('/sales/reasons', { kind: 'deal_lost' });
  await api.post(`/deals/${deal.id}/lost`, { reasonId: reasons.find((r: any) => r.label === 'Chọn đối thủ').id });

  const after = await api.get('/sales/report', { from: today, to: today });
  expect(after.funnel.leads).toBe(before.funnel.leads + 1);
  expect(after.funnel.won).toBe(before.funnel.won + 1);
  expect(after.deals.lost).toBe(before.deals.lost + 1);

  // Trang mặc định "Tháng này" theo giờ trình duyệt (Asia/Ho_Chi_Minh, playwright.config); so với API cùng khoảng ngày
  const shown = await api.get('/sales/report', { from: `${today.slice(0, 8)}01`, to: today });
  await loginPage(page, token);
  await page.goto('/sales/reports');
  await expect(page.locator('.rpt-funnel')).toContainText(`${shown.funnel.leads}`);
  await expect(page.locator('.rpt-source .ant-table-row', { hasText: 'Giới thiệu' })).toBeVisible();
  await expect(page.locator('.rpt-row', { hasText: 'Chọn đối thủ' })).toBeVisible();
});
