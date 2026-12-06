import { apiAs, expect, loginPage, test, tokenFor, uniq } from './fixtures';

test('tạo cửa hàng mới chọn ngành Spa: có sẵn pipeline, tên gọi, trường nhạy cảm của ngành; ngành không đổi được', async ({ page, request, consoleErrors: _ }) => {
  const token = await tokenFor(request);
  const tag = uniq();
  await loginPage(page, token);
  await page.goto('/new-store');
  await expect(page.locator('.industry-cards [role=radio]')).toHaveCount(6);
  await page.locator('.industry-card-spa').click();
  await expect(page.locator('.industry-card-spa')).toHaveAttribute('aria-checked', 'true');
  await page.getByLabel('Tên cửa hàng').fill(`Spa Hoa ${tag}`);
  await page.getByRole('button', { name: 'Tạo cửa hàng' }).click();

  // Vào cửa hàng mới: tên gọi theo ngành trên menu
  await expect(page.locator('.brand-text')).toContainText(`Spa Hoa ${tag}`);
  await page.goto('/sales/pipeline');
  await expect(page.getByText('Đặt lịch trải nghiệm').first()).toBeVisible();

  // Cài đặt cửa hàng: ngành cố định, đang ở phiên bản mới nhất
  await page.goto('/admin/store');
  await expect(page.locator('.industry-name')).toHaveText('Spa và làm đẹp');
  await expect(page.getByRole('button', { name: /Áp bổ sung/ })).toHaveCount(0);

  // Trường nhạy cảm của gói
  await page.goto('/admin/custom-fields');
  await expect(page.locator('.cf-row', { hasText: 'Dị ứng, lưu ý sức khỏe' })).toContainText('Nhạy cảm');

  // Cửa hàng cũ vẫn nguyên ngành bán lẻ
  const api = apiAs(request, token);
  expect((await api.get('/settings/industry')).industry).toBe('retail');
});

test('dữ liệu mẫu: tạo cửa hàng nội thất kèm mẫu, thấy nhãn Mẫu và dải báo, xóa sạch thì cấu hình còn nguyên', async ({ page, request, consoleErrors: _ }) => {
  const token = await tokenFor(request);
  const tag = uniq();
  await loginPage(page, token);
  await page.goto('/new-store');
  await page.locator('.industry-card-furniture').click();
  await page.getByLabel('Tên cửa hàng').fill(`Nội thất ${tag}`);
  await expect(page.getByLabel('Dùng thử với dữ liệu mẫu')).toBeChecked();
  await page.getByRole('button', { name: 'Tạo cửa hàng' }).click();
  await expect(page.locator('.brand-text')).toContainText(`Nội thất ${tag}`);
  await expect(page.locator('.sample-banner')).toBeVisible();

  // Gói nội thất bật số lượng lẻ cho md, m² (2 chữ số)
  await page.goto('/admin/sales');
  await page.getByRole('tab', { name: 'Sản phẩm & kho' }).click();
  await expect(page.locator('.unit-decimals input[placeholder="Đơn vị (md)"]').first()).toHaveValue('md');
  await expect(page.locator('.unit-decimals')).toContainText('2 chữ số lẻ');

  await page.goto('/contacts');
  await expect(page.locator('.sample-tag').first()).toBeVisible();

  // Xóa và bắt đầu dùng thật: hộp xác nhận đếm rõ từng loại
  await page.locator('.sample-banner').getByRole('button', { name: 'Xóa và bắt đầu dùng thật' }).click();
  await expect(page.locator('.clear-preview')).toContainText('Khách hàng');
  await page.locator('.ant-modal').getByRole('button', { name: /^Xóa \d+ bản ghi$/ }).click();
  await expect(page.locator('.sample-banner')).toHaveCount(0);
  await page.goto('/contacts');
  await expect(page.locator('.sample-tag')).toHaveCount(0);
  await expect(page.locator('.ant-table-row')).toHaveCount(0);
  // Pipeline của ngành vẫn còn (S05)
  await page.goto('/sales/pipeline');
  await expect(page.getByText('Thiết kế, báo giá').first()).toBeVisible();
  // Nạp lại được từ Cài đặt khi không còn bộ mẫu
  await page.goto('/admin/store');
  await expect(page.locator('.sample-card .load-sample')).toBeVisible();
});

test('bất động sản: giỏ hàng có trạng thái căn, giữ chỗ căn còn trống cho khách rồi trả căn', async ({ page, request, consoleErrors: _ }) => {
  const token = await tokenFor(request);
  const tag = uniq();
  await loginPage(page, token);
  await page.goto('/new-store');
  await page.locator('.industry-card-real_estate').click();
  await page.getByLabel('Tên cửa hàng').fill(`Sàn BĐS ${tag}`);
  await page.getByRole('button', { name: 'Tạo cửa hàng' }).click();
  await expect(page.locator('.sample-banner')).toBeVisible();

  await page.goto('/products');
  await expect(page.locator('.unit-state').first()).toBeVisible();
  // K1: trang căn theo ngôn ngữ BĐS: không có cột kho, VAT; có Dự án, Block, Tầng, diện tích, hướng (BĐS 2: lấy từ trường căn) và thẻ trạng thái căn
  await expect(page.getByRole('heading', { name: 'Giỏ hàng căn' })).toBeVisible();
  const head = page.locator('.ant-table-thead');
  for (const col of ['Dự án', 'Block', 'Tầng', 'Loại căn', 'DT thông thủy', 'Hướng', 'Trạng thái']) await expect(head).toContainText(col);
  for (const col of ['VAT', 'Tồn thực', 'Có thể bán']) await expect(head).not.toContainText(col);
  const counts = page.locator('.product-counts');
  await expect(counts).toContainText('Còn trống');
  await expect(counts).not.toContainText('Sắp hết');
  await counts.getByRole('button', { name: /Đang giữ/ }).click();
  await expect(page.locator('.ant-table-row').first().locator('.unit-state-held')).toBeVisible();
  await counts.getByRole('button', { name: /Tất cả/ }).click();
  // Danh sách căn đang giữ chỗ có giao dịch mẫu của anh Sơn
  await page.locator('.open-holds').click();
  await expect(page.locator('.holds-drawer')).toContainText('SG-B-1202');
  await page.locator('.holds-drawer .ant-drawer-close').click();

  // Giữ chỗ một căn còn trống cho khách, rồi trả căn
  await page.locator('.ant-table-row', { has: page.locator('.unit-state-available') }).first().click();
  await page.locator('.unit-hold-panel .hold-unit').click();
  const modal = page.locator('.ant-modal', { hasText: 'Giữ chỗ căn cho khách' });
  await modal.locator('.ant-select').click();
  await page.locator('.ant-select-dropdown .ant-select-item-option').first().click();
  await modal.getByRole('button', { name: 'Giữ chỗ' }).click();
  await expect(page.locator('.unit-hold-panel .unit-state-held')).toBeVisible();
  await page.locator('.unit-hold-panel .release-hold').click();
  await page.locator('.ant-popconfirm').getByRole('button', { name: 'Trả căn' }).click();
  await expect(page.locator('.unit-hold-panel .unit-state-available')).toBeVisible();
});
