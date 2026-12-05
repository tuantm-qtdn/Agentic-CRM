import { apiAs, expect, loginPage, test, tokenFor, uniq } from './fixtures';

test('Agent Studio: kho kiến thức, quy tắc công cụ, chạy thử, nhật ký và chi phí', async ({ page, request, consoleErrors: _ }) => {
  const token = await tokenFor(request);
  const api = apiAs(request, token);
  const tag = uniq()

  await loginPage(page, token);

  // Kho kiến thức: thêm mục rồi thử tìm như agent
  await page.goto('/ai/knowledge');
  await page.getByRole('button', { name: 'Thêm mục' }).click();
  const dr = page.locator('.ant-drawer', { hasText: 'Thêm mục kiến thức' });
  await dr.getByLabel('Tiêu đề').fill(`Bảo hành ${tag}`);
  await dr.getByLabel('Nội dung').fill(`Máy mã ${tag} được bảo hành 18 tháng tại cửa hàng.`);
  await dr.getByRole('button', { name: 'Lưu' }).click();
  await expect(page.locator('.ant-table-row', { hasText: `Bảo hành ${tag}` })).toBeVisible();
  await page.getByRole('button', { name: 'Thử tìm như agent' }).click();
  const dlg = page.getByRole('dialog', { name: 'Thử tìm như agent' });
  await dlg.getByLabel('Câu hỏi thử tìm').fill(`bao hanh may ${tag}`);
  await dlg.getByRole('button', { name: 'Tìm' }).click();
  await expect(dlg.locator('.knowledge-hit').first()).toContainText('18 tháng');
  await page.keyboard.press('Escape');

  // Quy tắc công cụ: gửi link thanh toán luôn chờ duyệt
  await page.goto('/ai/agents');
  const card = page.locator('.agent-card[data-agent="sales_chat"]');
  await card.getByLabel('Quy tắc Gửi link thanh toán').click();
  await page.locator('.ant-select-item-option', { hasText: 'Luôn chờ duyệt' }).click();
  await expect(page.locator('.ant-message')).toContainText('Đã lưu');
  const cfg = (await api.get('/agents')).find((a: { agent_key: string }) => a.agent_key === 'sales_chat');
  expect(cfg.tool_rules).toMatchObject({ create_payment_link: 'approve' });
  await api.patch('/agents/sales_chat', { toolRules: {} });

  // Chạy thử: không gửi khách, thấy câu trả lời và đoạn kiến thức đã đọc
  await card.getByRole('button', { name: 'Chạy thử' }).click();
  const test = page.locator('.ant-drawer', { hasText: 'Chạy thử' });
  await test.getByLabel('Câu hỏi thử').fill(`máy ${tag} bảo hành bao lâu`);
  await test.getByRole('button', { name: 'Gửi' }).click();
  await expect(test.locator('.agent-test-msg.assistant')).toBeVisible();
  await expect(test).toContainText('Kiến thức agent đã đọc');
  await expect(test).toContainText(`Bảo hành ${tag}`);

  // Nhật ký: lượt chạy thử có token và chi phí
  await page.goto('/ai/runs');
  await expect(page.locator('.ai-stats')).toContainText('Chi phí ước tính');
  await expect(page.locator('.ant-table-row', { hasText: 'Chạy thử' }).first()).toBeVisible();

  // Hàng chờ duyệt: xem lịch sử đã quyết
  await page.goto('/ai/approvals');
  await page.getByText('Đã quyết').click();
  await expect(page.getByRole('columnheader', { name: 'Người quyết' })).toBeVisible();
});
