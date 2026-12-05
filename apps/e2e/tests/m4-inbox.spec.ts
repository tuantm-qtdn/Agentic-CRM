import { apiAs, expect, loginPage, test, tokenFor, uniq } from './fixtures';

test('hộp thư làm việc nhóm: nhận, tiếp quản, ghi chú @, trả lời mẫu, nhãn, trả lại AI, đóng và mở lại', async ({ page, request, consoleErrors: _ }) => {
  const token = await tokenFor(request);
  const api = apiAs(request, token);
  const tag = uniq();

  // Chuẩn bị nhãn, trả lời mẫu và một khách nhắn đến
  const label = await api.post('/inbox/labels', { name: `VIP ${tag}`, color: 'gold' });
  await api.post('/inbox/canned', { title: `Chào ${tag}`, shortcut: `chao${tag}`, body: 'Chào {ten_khach}, em là {ten_nhan_vien} ạ' });
  const sim = await api.post('/dev/simulate-inbound', { externalUserId: `khach-${tag}`, displayName: `Anh Minh ${tag}`, text: `Cho hỏi giá ${tag}` });

  await loginPage(page, token);
  await page.goto(`/inbox?c=${sim.conversationId}`);
  await expect(page.locator('.inbox-chat').getByText(`Cho hỏi giá ${tag}`)).toBeVisible();

  // Nhận hội thoại rồi tiếp quản: AI tạm dừng
  await page.getByRole('button', { name: 'Nhận' }).click();
  await expect(page.getByRole('button', { name: 'Nhận' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Tiếp quản' }).click();
  await expect(page.locator('.conv-mode')).toHaveText('Nhân viên xử lý');

  // Ghi chú nội bộ có nhắc đồng nghiệp: khách không thấy
  await page.getByText('Ghi chú nội bộ').click();
  const noteBox = page.locator('.note-input textarea');
  await noteBox.fill(`Khách quen ${tag} `);
  await noteBox.pressSequentially('@');
  await page.locator('.ant-mentions-dropdown-menu-item').first().click();
  await page.locator('.note-send').click();
  await expect(page.locator('.msg-note', { hasText: `Khách quen ${tag}` })).toBeVisible();

  // Trả lời mẫu qua "/": biến được thay bằng tên khách
  await page.getByText('Trả lời khách').click();
  await page.locator('.reply-input').fill(`/chao${tag}`);
  await page.locator('.canned-picker [role=option]').first().click();
  await expect(page.locator('.reply-input')).toHaveValue(new RegExp(`Chào Anh Minh ${tag}, em là `));
  await page.locator('.reply-send').click();
  await expect(page.locator('.inbox-chat').getByText(new RegExp(`Chào Anh Minh ${tag}, em là`))).toBeVisible();

  // Gắn nhãn
  // Gõ để lọc: danh sách nhãn dài thì chỉ vẽ phần đang thấy
  await page.locator('.label-select').click();
  await page.locator('.label-select input').fill(`VIP ${tag}`);
  await page.locator('.ant-select-item-option', { hasText: `VIP ${tag}` }).click();
  await page.keyboard.press('Escape');
  await expect.poll(async () => (await api.get(`/conversations/${sim.conversationId}`)).labels.map((l: { id: string }) => l.id)).toContain(label.id);

  // Trả lại AI
  await page.getByRole('button', { name: 'Trả lại AI' }).click();
  await expect(page.locator('.conv-mode')).toHaveText('AI xử lý');

  // Đóng rồi mở lại: đóng thì hội thoại trở về AI
  await page.getByRole('button', { name: 'Đóng', exact: true }).click();
  await page.locator('.ant-popconfirm').getByRole('button', { name: 'Đóng' }).click();
  await expect(page.getByRole('button', { name: 'Mở lại' })).toBeVisible();
  await page.getByRole('button', { name: 'Mở lại' }).click();
  await expect(page.getByRole('button', { name: 'Tiếp quản' })).toBeVisible();

  // Dữ liệu phía máy chủ khớp: ghi chú là tin nội bộ, có người được nhắc
  const conv = await api.get(`/conversations/${sim.conversationId}`);
  expect(conv.assignee_id).toBeTruthy();
  const msgs = await api.get(`/conversations/${sim.conversationId}/messages`);
  const note = msgs.find((m: { kind: string }) => m.kind === 'note');
  expect(note.status).toBe('internal');
  expect(note.mentions?.length ?? 0).toBeGreaterThan(0);
});

test('cài đặt hộp thư: mở được các thẻ trả lời mẫu, nhãn, giao và hạn phản hồi', async ({ page, request, consoleErrors: _ }) => {
  const token = await tokenFor(request);
  await loginPage(page, token);
  await page.goto('/inbox/settings');
  await expect(page.getByRole('tab', { name: /Trả lời mẫu/ })).toBeVisible();
  await page.getByRole('tab', { name: /Nhãn/ }).click();
  await expect(page.getByRole('tab', { name: /Nhãn/ })).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('tab', { name: /Giao, hạn phản hồi/ }).click();
  await expect(page.getByText('Không tự giao, nhân viên tự nhận').first()).toBeVisible();
});

test('AI trong hộp thư: tóm tắt khi tiếp quản, sửa tóm tắt, gợi ý trả lời; báo cáo hộp thư; cài tin ngoài giờ', async ({ page, request, consoleErrors: _ }) => {
  const token = await tokenFor(request);
  const api = apiAs(request, token);
  const tag = uniq();
  await api.patch('/agents/copilot', { autonomy: 'draft' });
  try {
    const sim = await api.post('/dev/simulate-inbound', { externalUserId: `khach-ai-${tag}`, displayName: `Chị Lan ${tag}`, text: `Em muốn đổi size áo ${tag}` });
    await loginPage(page, token);
    await page.goto(`/inbox?c=${sim.conversationId}`);
    await expect(page.locator('.inbox-chat').getByText(`Em muốn đổi size áo ${tag}`)).toBeVisible();

    // Tiếp quản: hiện ô tóm tắt, bấm AI tóm tắt thì có nội dung
    await page.getByRole('button', { name: 'Tiếp quản' }).click();
    await expect(page.locator('.conv-summary')).toBeVisible();
    await page.locator('.ai-summary-btn').click();
    await expect(page.locator('.conv-summary-text')).not.toBeEmpty();

    // Sửa tóm tắt bằng tay
    await page.getByRole('button', { name: 'Sửa tóm tắt' }).click();
    await page.getByRole('textbox', { name: 'Tóm tắt' }).fill(`Khách cần đổi size ${tag}`);
    await page.locator('.conv-summary').getByRole('button', { name: 'Lưu' }).click();
    await expect(page.locator('.conv-summary-text')).toContainText(`Khách cần đổi size ${tag}`);
    expect((await api.get(`/conversations/${sim.conversationId}`)).summary).toBe(`Khách cần đổi size ${tag}`);

    // Gợi ý trả lời: chỉ điền vào ô soạn, chưa gửi
    const before = (await api.get(`/conversations/${sim.conversationId}/messages`)).length;
    await page.locator('.ai-suggest-btn').click();
    await expect(page.locator('.reply-input')).not.toHaveValue('');
    expect((await api.get(`/conversations/${sim.conversationId}/messages`)).length).toBe(before);

    // Báo cáo hộp thư
    await page.getByRole('link', { name: /Báo cáo/ }).click();
    await expect(page).toHaveURL(/\/inbox\/report/);
    await expect(page.getByText('AI tự xử lý').first()).toBeVisible();
    await expect(page.locator('.rpt-channel')).toBeVisible();

    // Cài tin nhắn ngoài giờ
    await page.goto('/inbox/settings');
    await page.getByRole('tab', { name: /Giao, hạn phản hồi/ }).click();
    await expect(page.getByRole('heading', { name: 'Tin nhắn ngoài giờ' })).toBeVisible();
  } finally {
    await api.patch('/agents/copilot', { autonomy: 'off' });
  }
});
