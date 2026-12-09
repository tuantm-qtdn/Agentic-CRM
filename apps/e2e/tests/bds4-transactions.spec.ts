import { expect, loginPage, test, tokenFor, uniq } from './fixtures';

/** BĐS 4: giao dịch căn từ bảng hàng: giấy tờ theo mốc, thu booking, chuyển mốc, hợp đồng mẫu Word, huỷ hoàn booking, cấu hình mốc theo dự án. */
test('sàn BĐS: tạo giao dịch căn, thu booking, nộp giấy tờ, chuyển mốc, xuất hợp đồng, huỷ hoàn booking', async ({ page, request, consoleErrors: _ }) => {
  test.setTimeout(240_000);
  const token = await tokenFor(request);
  const tag = uniq();
  await loginPage(page, token);
  await page.goto('/new-store');
  await page.locator('.industry-card-real_estate').click();
  await page.getByLabel('Tên cửa hàng').fill(`Sàn BĐS4 ${tag}`);
  await page.getByRole('button', { name: 'Tạo cửa hàng' }).click();
  await expect(page.locator('.sample-banner')).toBeVisible();

  // Menu BĐS: có giao dịch căn, không có báo giá và sàn TMĐT
  await page.goto('/projects/transactions');
  await expect(page.getByRole('heading', { name: 'Giao dịch căn' })).toBeVisible();

  // Cấu hình của dự án: 7 mốc mặc định, mẫu hợp đồng tải lên từ tệp ví dụ
  await page.goto('/projects');
  await page.locator('.projects-table').getByRole('link', { name: 'Sky Garden' }).click();
  await page.getByRole('tab', { name: 'Giao dịch & hợp đồng' }).click();
  await expect(page.locator('.txn-config-milestones .ant-collapse-item')).toHaveCount(7);
  const tplResp = page.waitForResponse((r) => r.url().includes('/contract-templates/sample') && r.status() === 200);
  await page.locator('.contract-templates').getByRole('button', { name: 'Tệp ví dụ' }).click();
  const tplBody = await (await tplResp).body();
  await page.locator('.open-template-upload').click();
  const um = page.locator('.template-upload-modal');
  await um.locator('input[type=file]').setInputFiles({ name: 'hd-dat-coc.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', buffer: tplBody });
  await um.locator('.template-name').fill('HĐ đặt cọc thử');
  await um.getByRole('button', { name: 'Lưu mẫu' }).click();
  await expect(page.locator('.contract-template-table')).toContainText('HĐ đặt cọc thử');

  // Bảng hàng → căn còn → Tạo giao dịch
  await page.getByRole('tab', { name: 'Bảng hàng' }).click();
  await page.locator('.project-board .board-cell-available').first().click();
  await page.locator('.unit-quick-view .unit-create-txn').click();
  const cm = page.locator('.txn-create-modal');
  await cm.locator('.ant-select').first().click();
  await page.locator('.ant-select-dropdown:visible .ant-select-item-option').first().click();
  await cm.getByRole('button', { name: 'Tạo giao dịch' }).click();
  const dr = page.locator('.txn-drawer');
  await expect(dr).toContainText('Giữ chỗ');

  // Chưa thu booking, chưa có phiếu thu: không sang Booking được
  await expect(dr.locator('.txn-advance-problems')).toBeVisible();
  // Thu booking
  await dr.getByRole('tab', { name: /^Tiền/ }).click();
  await dr.locator('.txn-pay').click();
  const pm = page.locator('.txn-pay-modal');
  await pm.locator('.txn-pay-amount input').fill('50000000');
  await pm.getByRole('button', { name: 'Lưu' }).click();
  await expect(dr.locator('.txn-paid')).toContainText('50.000.000');
  // Nộp phiếu thu booking rồi chuyển mốc
  await dr.getByRole('tab', { name: 'Chuyển mốc' }).click();
  await dr.locator('.txn-advance input[type=file]').first().setInputFiles({ name: 'phieu-thu.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n%%EOF') });
  await expect(dr.locator('.txn-advance .txn-doc-file')).toContainText('phieu-thu.pdf');
  await expect(dr.locator('.txn-advance-problems')).toHaveCount(0);
  await dr.locator('.txn-advance-go').click();
  await expect(dr.locator('.ant-drawer-title')).toContainText('Booking');

  // Hợp đồng mẫu: xuất Word từ dữ liệu giao dịch
  await dr.getByRole('tab', { name: 'Hợp đồng' }).click();
  const docx = page.waitForResponse((r) => r.url().includes('/contract') && r.request().method() === 'POST');
  await dr.locator('.txn-contract-docx').click();
  expect((await docx).status()).toBe(200);

  // Huỷ trong hạn hoàn booking: hoàn 100%, căn về giỏ hàng
  await dr.locator('.txn-actions').click();
  await page.getByRole('menuitem', { name: 'Huỷ giao dịch' }).click();
  const xm = page.locator('.txn-cancel-modal');
  await expect(xm).toContainText('Hoàn tiền');
  await xm.locator('.txn-cancel-reason').fill('Khách đổi ý trong hạn');
  await xm.getByRole('button', { name: 'Huỷ giao dịch' }).click();
  await expect(dr.locator('.ant-drawer-title')).toContainText('Đã huỷ');

  // Danh sách giao dịch: lọc đã huỷ
  await page.goto('/projects/transactions?status=cancelled');
  await expect(page.locator('.txn-table .ant-table-row')).toHaveCount(1);
});
