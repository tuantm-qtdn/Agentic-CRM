import { apiAs, expect, loginPage, test, tokenFor } from './fixtures';

test('hỏi đáp số liệu: hỏi bằng tiếng Việt, đổi cách chia nhóm, câu ngoài danh mục thì gợi ý', async ({ page, request, consoleErrors: _ }) => {
  const token = await tokenFor(request);
  const api = apiAs(request, token);
  // Số liệu trả về phải khớp truy vấn trực tiếp
  const direct = await api.post('/analytics/query', { metric: 'orders', period: 'this_year' });

  await loginPage(page, token);
  await page.goto('/ask');
  await page.getByLabel('Câu hỏi').fill('Bao nhiêu đơn hàng năm nay?');
  await page.getByRole('button', { name: 'Hỏi' }).click();
  await expect(page.locator('.ask-answer')).toHaveText(direct.answer);
  // Agent A7 có thể đang bật (test khác bật agent): đọc bằng AI giả lập hoặc từ khóa đều cho cùng kế hoạch
  await expect(page.locator('.ask-result')).toContainText(/AI đọc câu hỏi|Đọc theo từ khóa/);

  await page.getByLabel('Chia theo').click();
  await page.locator('.ant-select-item-option', { hasText: 'Theo tháng' }).click();
  await expect(page.locator('.ask-result .ant-table')).toBeVisible();

  await page.locator('.ask-sample', { hasText: 'Doanh thu tháng này so với tháng trước?' }).click();
  await expect(page.locator('.ask-answer')).toContainText('Doanh thu tháng này');

  await page.getByLabel('Câu hỏi').fill('Thời tiết hôm nay thế nào');
  await page.getByRole('button', { name: 'Hỏi' }).click();
  await expect(page.getByText('Em chưa hiểu câu hỏi')).toBeVisible();
});
