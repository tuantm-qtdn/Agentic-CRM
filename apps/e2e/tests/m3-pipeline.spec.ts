import { apiAs, expect, loginPage, test, tokenFor, uniq } from './fixtures';
import { API_URL } from '../playwright.config';

async function setup(request: Parameters<typeof tokenFor>[0]) {
  const token = await tokenFor(request);
  const api = apiAs(request, token);
  const u = uniq();
  const c = await api.post('/contacts', { fullName: `Khách CH ${u}` });
  const [pipeline] = await api.get('/pipelines');
  return { token, api, u, c, pipeline };
}

test('kéo thả cơ hội sang giai đoạn sau, thêm sản phẩm giá từ danh mục, thắng rồi tạo đơn', async ({ page, request, consoleErrors: _ }) => {
  const { token, api, u, c, pipeline } = await setup(request);
  const deal = await api.post('/deals', { title: `Cơ hội ${u}`, contactId: c.id, pipelineId: pipeline.id, amountVnd: 1_000_000 });
  const open = pipeline.stages.filter((s: any) => s.kind === 'open');

  await loginPage(page, token);
  await page.goto(`/sales/pipeline?q=${u}`);
  const card = page.locator(`.deal-card[data-deal-id="${deal.id}"]`);
  await expect(page.locator(`.deal-col[data-stage-id="${open[0].id}"]`).locator(card)).toBeVisible();
  await expect(page.locator(`.deal-col[data-stage-id="${open[0].id}"] .deal-col-sum`)).toContainText('1.000.000');

  // Kéo sang giai đoạn kế tiếp
  await card.dragTo(page.locator(`.deal-col[data-stage-id="${open[1].id}"]`));
  await expect(page.locator(`.deal-col[data-stage-id="${open[1].id}"]`).locator(card)).toBeVisible();
  expect((await api.get(`/deals/${deal.id}`)).history.map((h: any) => h.to_name)).toEqual([open[1].name, open[0].name]);

  // Chi tiết: thêm sản phẩm, giá trị tính theo danh mục
  await card.click();
  const drawer = page.locator('.ant-drawer', { hasText: `Cơ hội ${u}` });
  await drawer.getByRole('button', { name: 'Sản phẩm' }).click();
  const modal = page.locator('.ant-modal', { hasText: 'Sản phẩm trong cơ hội' });
  const row = modal.locator('.ant-table-row', { hasText: 'Kem chống nắng' });
  await row.locator('input').first().fill('2');
  await modal.getByRole('button', { name: 'Lưu' }).click();
  await expect(drawer.locator('.deal-items')).toContainText('Kem chống nắng');
  await expect(drawer).toContainText('530.000');

  await drawer.getByRole('button', { name: 'Thắng' }).click();
  await expect(drawer.locator('.ant-drawer-title')).toContainText('Thắng');
  await drawer.getByRole('button', { name: 'Tạo đơn' }).click();
  await expect(drawer).toContainText('Đã tạo đơn');
  await expect(drawer.getByRole('button', { name: 'Mở lại' })).toHaveCount(0);
});

test('kéo vào cột Thua bắt chọn lý do, rồi mở lại về giai đoạn cũ', async ({ page, request, consoleErrors: _ }) => {
  const { token, api, u, c, pipeline } = await setup(request);
  const deal = await api.post('/deals', { title: `Thua ${u}`, contactId: c.id, pipelineId: pipeline.id, amountVnd: 300_000 });
  const lost = pipeline.stages.find((s: any) => s.kind === 'lost');
  const first = pipeline.stages[0];

  await loginPage(page, token);
  await page.goto(`/sales/pipeline?q=${u}`);
  const card = page.locator(`.deal-card[data-deal-id="${deal.id}"]`);
  await card.dragTo(page.locator(`.deal-col[data-stage-id="${lost.id}"]`));
  const modal = page.locator('.ant-modal', { hasText: 'Cơ hội thua' });
  await modal.getByRole('button', { name: 'Đánh dấu thua' }).click();
  await expect(modal).toContainText('Chọn lý do thua');
  await modal.locator('.ant-select').first().click();
  await page.locator('.ant-select-item-option', { hasText: 'Giá cao' }).click();
  await modal.getByRole('button', { name: 'Đánh dấu thua' }).click();
  await expect(page.locator(`.deal-col[data-stage-id="${lost.id}"]`).locator(card)).toBeVisible();

  await card.click();
  const drawer = page.locator('.ant-drawer', { hasText: `Thua ${u}` });
  await expect(drawer).toContainText('Thua: Giá cao');
  await drawer.getByRole('button', { name: 'Mở lại' }).click();
  await expect(drawer.locator('.ant-drawer-title')).toContainText(first.name);
  await page.locator('.ant-drawer-close').click();
  await expect(page.locator(`.deal-col[data-stage-id="${first.id}"]`).locator(card)).toBeVisible();
});

test('trên điện thoại: cơ hội xếp theo giai đoạn, đổi giai đoạn bằng menu', async ({ page, request, consoleErrors: _ }) => {
  const { token, api, u, c, pipeline } = await setup(request);
  const deal = await api.post('/deals', { title: `Mobile ${u}`, contactId: c.id, pipelineId: pipeline.id });
  const second = pipeline.stages.filter((s: any) => s.kind === 'open')[1];
  await page.setViewportSize({ width: 390, height: 844 });
  await loginPage(page, token);
  await page.goto(`/sales/pipeline?q=${u}`);
  const card = page.locator(`.deal-card[data-deal-id="${deal.id}"]`);
  await expect(page.locator('.deal-mobile')).toBeVisible();
  await card.locator('.ant-select').click();
  await page.locator('.ant-select-item-option', { hasText: second.name }).click();
  await expect.poll(async () => (await api.get(`/deals/${deal.id}`)).stage.name).toBe(second.name);
});

test('cài đặt: thêm pipeline có giai đoạn và xác suất, rồi xóa', async ({ page, request, consoleErrors: _ }) => {
  const { token, api, u } = await setup(request);
  await loginPage(page, token);
  await page.goto('/admin/sales');
  await page.getByRole('tab', { name: 'Pipeline' }).click();
  await page.getByRole('button', { name: 'Thêm pipeline' }).click();
  const d = page.locator('.ant-drawer', { hasText: 'Thêm pipeline' });
  await d.getByLabel('Tên pipeline').fill(`B2B ${u}`);
  await d.getByRole('button', { name: 'Thêm giai đoạn' }).click();
  await d.locator('.pipeline-stage-row').nth(2).getByPlaceholder('Tên giai đoạn').fill('Khảo sát');
  await d.getByRole('button', { name: 'Lưu' }).click();
  const card = page.locator('.pipeline-card', { hasText: `B2B ${u}` });
  await expect(card).toContainText('Khảo sát 50%');
  const p = (await api.get('/pipelines')).find((x: any) => x.name === `B2B ${u}`);
  expect(p.stages.map((s: any) => s.name)).toEqual(['Mới', 'Đã tư vấn', 'Khảo sát', 'Thắng', 'Thua']);
  await card.getByRole('button', { name: 'Xóa' }).click();
  await page.locator('.ant-popconfirm').getByRole('button', { name: 'Xóa' }).click();
  await expect(card).toHaveCount(0);
});

test('pipeline tắt hiển thị hướng dẫn và mở được cài đặt bán hàng', async ({ page, request, consoleErrors: _ }) => {
  const token = await tokenFor(request);
  const api = apiAs(request, token);
  const settings = await api.get('/sales/settings');
  try {
    await api.patch('/sales/settings', { features: { deals: false } });
    expect(await api.get('/pipelines')).toEqual([]);
    const [pipeline] = await api.get('/pipelines', { all: 'true' });
    expect(pipeline).toBeTruthy();
    const { id: contactId } = await api.post('/contacts', { fullName: `Khách pipeline tắt ${uniq()}` });
    const headers = { Authorization: `Bearer ${token}` };
    const board = await request.get(`${API_URL}/api/v1/pipelines/${pipeline.id}/board`, { headers });
    const create = await request.post(`${API_URL}/api/v1/deals`, {
      headers, data: { title: 'Cơ hội khi pipeline tắt', contactId, pipelineId: pipeline.id },
    });
    for (const result of [board, create]) {
      expect(result.ok()).toBe(false);
      expect(await result.text()).toContain('Cửa hàng đang tắt Bước cơ hội');
    }
    await loginPage(page, token);
    await page.goto('/sales/pipeline');

    await expect(page.getByText('Cửa hàng đang tắt Bước cơ hội (pipeline).')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Thêm cơ hội' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Mở Cài đặt bán hàng' }).click();
    await expect(page).toHaveURL(/\/admin\/sales$/);
    await expect(page.getByRole('switch', { name: 'Bước cơ hội (pipeline)' })).not.toBeChecked();
  } finally {
    await api.patch('/sales/settings', { features: { deals: settings.features.deals } });
  }
});
