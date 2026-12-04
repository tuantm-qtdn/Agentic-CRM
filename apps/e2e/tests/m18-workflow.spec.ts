import { apiAs, expect, loginPage, test, tokenFor, uniq } from './fixtures';

/** Lưu trữ workflow sau test để không kích hoạt trên dữ liệu của test khác. */
async function archive(api: ReturnType<typeof apiAs>, id?: string) {
  if (id) await api.post(`/workflows/${id}/status`, { status: 'archived' }).catch(() => {});
}

test('tạo từ mẫu, thêm bước trên sơ đồ, sửa lỗi cấu hình, bật rồi xem lần chạy khi có khách mới', async ({ page, request, consoleErrors: _ }) => {
  const token = await tokenFor(request);
  const api = apiAs(request, token);
  const u = uniq();
  let wfId: string | undefined;
  try {
    await loginPage(page, token);
    await page.goto('/automation');
    await page.getByRole('button', { name: 'Tạo workflow' }).click();
    await page.getByTestId('tpl-welcome_new_contact').click();
    const modal = page.locator('.ant-modal', { hasText: 'Tạo workflow' });
    await modal.getByPlaceholder('Ví dụ: Chào khách mới').fill(`Chào khách ${u}`);
    await modal.getByRole('button', { name: 'Tạo và mở trình dựng' }).click();
    await expect(page).toHaveURL(/\/automation\/[0-9a-f-]{36}$/);
    wfId = page.url().split('/').pop();

    // Sơ đồ có 3 bước của mẫu
    await expect(page.locator('.wf-node')).toHaveCount(3);
    await page.locator('.wf-node[data-node-id="task"]').click();
    await expect(page.getByTestId('node-config')).toContainText('Tạo công việc');

    // Thêm bước thông báo dưới bước đang chọn: tiêu đề trống thì báo lỗi ngay tại bước
    await page.getByTestId('add-notify').click();
    await expect(page.locator('.wf-node')).toHaveCount(4);
    await page.getByTestId('wf-save').click();
    await expect(page.getByText(/Đã lưu nháp, còn 1 lỗi/)).toBeVisible();
    await expect(page.locator('.wf-node-issue')).toHaveCount(1);
    await page.getByTestId('node-config').getByRole('textbox').nth(1).fill('Có khách mới {{contact.full_name}}');
    await page.getByTestId('wf-save').click();
    await expect(page.getByText('Đã lưu nháp', { exact: true })).toBeVisible();
    await expect(page.locator('.wf-node-issue')).toHaveCount(0);

    // Thử (chạy khô) không ghi gì
    await page.getByTestId('wf-test').click();
    await page.getByTestId('run-test').click();
    await expect(page.getByTestId('test-steps')).toContainText('Gắn nhãn Khách mới');
    await page.locator('.ant-modal-close').click();

    await page.getByTestId('wf-publish').click();
    await expect(page.getByText(/Đã bật phiên bản 1/)).toBeVisible();
    await expect(page.getByText('Đang chạy v1')).toBeVisible();

    // Khách mới vào: workflow tự chạy, gắn nhãn và tạo việc
    const c = await api.post('/contacts', { fullName: `Khách WF ${u}` });
    await expect.poll(async () => (await api.get(`/workflow-runs?workflowId=${wfId}`)).items[0]?.status, { timeout: 20_000 }).toBe('completed');
    const after = await api.get(`/contacts/${c.id}`);
    expect(after.tags).toContain('Khách mới');

    await page.getByRole('button', { name: 'Lần chạy' }).click();
    const row = page.locator('.ant-table-row', { hasText: `Khách WF ${u}` });
    await expect(row).toContainText('Hoàn tất');
    await row.click();
    await expect(page.locator('.wf-node[data-step="completed"]')).toHaveCount(4);
    await expect(page.getByTestId('run-steps')).toContainText('Tạo công việc');
  } finally {
    await archive(api, wfId);
  }
});

test('workflow chạy tay: bấm trên hồ sơ khách, người phụ trách nhận thông báo ở chuông', async ({ page, request, consoleErrors: _ }) => {
  const token = await tokenFor(request);
  const api = apiAs(request, token);
  const u = uniq();
  const wf = await api.post('/workflows', { name: `Báo sếp ${u}`, triggerKind: 'manual' });
  try {
    const def = (await api.get(`/workflows/${wf.id}`)).draft;
    def.nodes.push({ id: 'n1', type: 'notify', position: { x: 0, y: 140 }, config: { to: { kind: 'role', role: 'owner' }, title: `Khách cần chú ý ${u}` } });
    def.edges.push({ id: 'e1', source: def.nodes[0].id, target: 'n1', output: 'next' });
    await api.patch(`/workflows/${wf.id}`, { definition: def });
    await api.post(`/workflows/${wf.id}/publish`, {});
    const c = await api.post('/contacts', { fullName: `Chạy Tay ${u}` });

    await loginPage(page, token);
    await page.goto(`/contacts/${c.id}`);
    await page.getByTestId('run-workflow').click();
    await page.locator('.ant-dropdown-menu-item', { hasText: `Báo sếp ${u}` }).click();
    await expect(page.getByText('Đã chạy workflow')).toBeVisible();

    await expect.poll(async () => (await api.get('/notifications')).items.some((n: any) => n.title === `Khách cần chú ý ${u}`), { timeout: 20_000 }).toBe(true);
    await page.reload();
    await page.getByRole('button', { name: 'Thông báo' }).click();
    await expect(page.getByTestId('my-notifications')).toContainText(`Khách cần chú ý ${u}`);
  } finally {
    await archive(api, wf.id);
  }
});

test('trên điện thoại: xem các bước theo hàng dọc, tạm dừng và bật lại', async ({ page, request, consoleErrors: _ }) => {
  const token = await tokenFor(request);
  const api = apiAs(request, token);
  const u = uniq();
  const wf = await api.post('/workflows', { name: `Sinh nhật ${u}`, templateKey: 'birthday_greeting' });
  try {
    await api.post(`/workflows/${wf.id}/publish`, {});
    await page.setViewportSize({ width: 390, height: 844 });
    await loginPage(page, token);
    await page.goto(`/automation/${wf.id}`);
    await expect(page.getByTestId('wf-mobile')).toBeVisible();
    await expect(page.locator('.wf-canvas')).toHaveCount(0);
    await expect(page.getByTestId('wf-mobile')).toContainText('Ngày sinh nhật khách');
    await page.getByTestId('wf-toggle').click();
    await expect(page.getByText(/Đã tạm dừng/)).toBeVisible();
    expect((await api.get(`/workflows/${wf.id}`)).status).toBe('paused');
    await page.getByTestId('wf-toggle').click();
    await expect(page.getByText('Đã bật lại')).toBeVisible();
  } finally {
    await archive(api, wf.id);
  }
});
