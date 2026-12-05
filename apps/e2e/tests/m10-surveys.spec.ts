import { apiAs, expect, loginPage, test, tokenFor, uniq } from './fixtures';

test('khảo sát NPS: mời khách qua SMS, khách mở link chấm điểm không cần đăng nhập, chủ shop thấy NPS và góp ý', async ({ page, browser, request, consoleErrors: _ }) => {
  const token = await tokenFor(request);
  const api = apiAs(request, token);
  const tag = uniq();
  const survey = await api.post('/surveys', {
    name: `NPS ${tag}`, question: 'Bạn có giới thiệu {shop} cho bạn bè không?', followUp: 'Shop cần cải thiện gì?', thankYou: 'Cảm ơn bạn đã góp ý!',
    inviteText: '{shop} moi {name} danh gia: {link}', detractorTask: true, active: true,
  });
  const c = await api.post('/contacts', { fullName: `Khách NPS ${tag}`, phone: `09${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}` });
  await api.post(`/contacts/${c.id}/consents`, { channel: 'sms', purpose: 'care', granted: true, source: 'staff', evidenceNote: 'Đồng ý tại quầy' });
  const sent = await api.post(`/surveys/${survey.id}/send`, { contactId: c.id, channel: 'sms' });
  // Tin chăm sóc chỉ gửi 8h–21h giờ Việt Nam: ngoài giờ thì không có link để thử
  test.skip(!!sent.skipped && /chỉ gửi từ/.test(sent.skipped), 'Ngoài khung giờ gửi tin chăm sóc');
  expect(sent.skipped).toBeNull();
  const query = new URL(sent.link).search;

  // Khách mở link trong trình duyệt riêng, không đăng nhập
  const guest = await browser.newPage();
  await guest.goto(`/survey${query}`);
  await expect(guest.getByRole('heading', { name: /Bạn có giới thiệu .+ cho bạn bè không\?/ })).toBeVisible();
  await guest.getByRole('radio', { name: '5 điểm' }).click();
  await guest.getByLabel('Góp ý').fill('Giao hàng hơi chậm');
  await guest.getByRole('button', { name: 'Gửi đánh giá' }).click();
  await expect(guest.getByText('Cảm ơn bạn đã góp ý!')).toBeVisible();
  await guest.close();

  await loginPage(page, token);
  await page.goto('/surveys');
  const row = page.locator('.ant-table-row', { hasText: `NPS ${tag}` });
  await expect(row).toContainText('-100');
  await row.click();
  const det = page.locator('.ant-drawer', { hasText: 'Góp ý gần đây' });
  await expect(det.locator('.nps-stats')).toContainText('Không hài lòng (0–6)');
  await expect(det).toContainText('Giao hàng hơi chậm');
  await expect(det).toContainText(`Khách NPS ${tag}`);

  // Khách chấm 5 điểm: có việc gọi lại
  const tasks = await api.get('/tasks', { status: 'all', contactId: c.id });
  const items = (tasks.items ?? tasks) as { title: string }[];
  expect(items.some((t) => t.title === `Gọi lại khách không hài lòng: Khách NPS ${tag} (5/10)`)).toBe(true);
});
