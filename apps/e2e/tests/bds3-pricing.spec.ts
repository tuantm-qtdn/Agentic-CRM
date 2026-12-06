import { expect, loginPage, test, tokenFor, uniq } from './fixtures';

/** BĐS 3: chính sách bán hàng của dự án, phiếu tính giá từ bảng hàng, chiết khấu thêm chờ duyệt, duyệt rồi in PDF và gửi khách. */
test('sàn BĐS: chính sách thanh toán, phiếu tính giá có chiết khấu chờ chủ duyệt, PDF và gửi khách', async ({ page, request, consoleErrors: _ }) => {
  test.setTimeout(180_000);
  const token = await tokenFor(request);
  const tag = uniq();
  await loginPage(page, token);
  await page.goto('/new-store');
  await page.locator('.industry-card-real_estate').click();
  await page.getByLabel('Tên cửa hàng').fill(`Sàn BĐS3 ${tag}`);
  await page.getByRole('button', { name: 'Tạo cửa hàng' }).click();
  await expect(page.locator('.sample-banner')).toBeVisible();

  // Chính sách mẫu của dự án: 3 phương án, 5 chiết khấu
  await page.goto('/projects');
  await page.locator('.projects-table').getByRole('link', { name: 'Sky Garden' }).click();
  await page.getByRole('tab', { name: 'Chính sách bán hàng' }).click();
  await expect(page.locator('.plans-table .ant-table-row')).toHaveCount(3);
  await expect(page.locator('.discounts-table')).toContainText('Thanh toán nhanh');
  // Thêm phương án: tổng % phải 100
  await page.locator('.add-plan').click();
  const pm = page.locator('.plan-modal');
  await pm.getByLabel('Tên phương án').fill('Thử 50-50');
  await expect(pm.locator('.plan-total')).toContainText('100%');
  await pm.getByRole('button', { name: 'Lưu' }).click();
  await expect(pm).toHaveCount(0);
  await expect(page.locator('.plans-table .ant-table-row')).toHaveCount(4);

  // Bảng hàng → căn còn → Tính giá
  await page.getByRole('tab', { name: 'Bảng hàng' }).click();
  await page.locator('.project-board .board-cell-available').first().click();
  await page.locator('.unit-quick-view .unit-calc').click();
  const sm = page.locator('.price-sheet-modal');
  await expect(sm.locator('.calc-schedule')).toContainText('Đặt cọc');
  await expect(sm.locator('.calc-schedule')).toContainText('Kinh phí bảo trì');
  // Chiết khấu thanh toán nhanh chưa áp được với phương án chuẩn
  await expect(sm.locator('[data-discount="Thanh toán nhanh"]')).toBeDisabled();
  await sm.locator('[data-discount="Mở bán đợt 1"]').check();
  await expect(sm.locator('.calc-view')).toContainText('Chiết khấu: Mở bán đợt 1 (2%)');
  await sm.locator('.sheet-extra input').fill('150000000');
  await sm.locator('.sheet-extra-reason').fill('Khách chốt trong tuần');
  await expect(sm.locator('.sheet-needs-approval')).toContainText('Cần chủ duyệt');
  await sm.locator('.sheet-save').click();
  await expect(sm.locator('.sheet-saved')).toContainText('đang chờ chủ duyệt');
  await sm.locator('.ant-modal-footer').getByRole('button', { name: 'Đóng' }).click();

  // Hàng chờ duyệt: chủ duyệt, rồi in PDF và gửi khách
  await page.goto('/projects/price-sheets?status=pending');
  const row = page.locator('.price-sheets-table .ant-table-row').filter({ hasText: 'Chờ duyệt' }).first();
  await row.click();
  const dr = page.locator('.sheet-drawer');
  await expect(dr).toContainText('Khách chốt trong tuần');
  await dr.locator('.sheet-approve').click();
  await expect(dr).toContainText('Đã duyệt bởi');
  const pdf = page.waitForResponse((r) => r.url().includes('/pdf') && r.status() === 200);
  await dr.getByRole('button', { name: 'PDF' }).click();
  expect((await pdf).headers()['content-type']).toContain('application/pdf');
  await dr.locator('.sheet-send').click();
  await page.locator('.ant-modal', { hasText: 'Gửi phiếu cho khách' }).getByRole('button', { name: 'Soạn tin và chép' }).click();
  await expect(dr.locator('.sheet-text')).toContainText('PHIẾU TÍNH GIÁ');
  await expect(dr.locator('.sheet-text')).toContainText('Giá sau chiết khấu');
});
