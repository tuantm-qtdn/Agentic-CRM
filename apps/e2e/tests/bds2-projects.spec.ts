import ExcelJS from 'exceljs';
import { expect, loginPage, test, tokenFor, uniq } from './fixtures';

async function xlsx(rows: unknown[][]) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Bảng hàng');
  for (const r of rows) ws.addRow(r);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

/** BĐS 2: dự án, bảng hàng dạng lưới theo tầng, xem nhanh căn (tính giá, gửi khách, giữ chỗ), trạng thái căn, nhập bảng hàng Excel, phiên bản giá. */
test('sàn BĐS: bảng hàng lưới, xem nhanh căn, nhập bảng hàng từ Excel chủ đầu tư, phiên bản giá', async ({ page, request, consoleErrors: _ }) => {
  test.setTimeout(180_000);
  const token = await tokenFor(request);
  const tag = uniq();
  await loginPage(page, token);
  await page.goto('/new-store');
  await page.locator('.industry-card-real_estate').click();
  await page.getByLabel('Tên cửa hàng').fill(`Sàn BĐS2 ${tag}`);
  await page.getByRole('button', { name: 'Tạo cửa hàng' }).click();
  await expect(page.locator('.sample-banner')).toBeVisible();

  // Danh sách dự án mẫu
  await page.goto('/projects');
  const table = page.locator('.projects-table');
  await expect(table).toContainText('Sky Garden');
  await expect(table).toContainText('Riverside Park');
  await table.getByRole('link', { name: 'Sky Garden' }).click();

  // Bảng hàng lưới: block A, B; tầng cao nhất ở trên; ô tô màu theo trạng thái
  const board = page.locator('.project-board');
  await expect(board.locator('.board-block')).toHaveCount(2);
  await expect(board.locator('.board-block').first()).toContainText('Block A');
  await expect(board.locator('.board-grid tbody tr').first().locator('th')).toHaveText('21');
  await expect(board.locator('.board-cell-not_open').first()).toBeVisible();
  await expect(board.locator('.board-cell-locked')).toHaveCount(1);
  // Lọc loại căn 3PN: căn khác mờ đi
  await board.locator('.filter-type').click();
  await page.locator('.ant-select-dropdown:visible').getByTitle('3PN').click();
  await page.keyboard.press('Escape');
  await expect(board.getByRole('button', { name: /Bỏ lọc \(\d+ căn khớp\)/ })).toBeVisible();
  await expect(board.locator('.board-cell[data-sku="SG-A-1202"]')).toHaveClass(/board-cell-dim/);
  await expect(board.locator('.board-cell[data-sku="SG-A-1204"]')).not.toHaveClass(/board-cell-dim/);
  await board.getByRole('button', { name: /Bỏ lọc/ }).click();

  // Xem nhanh một căn còn: tính giá, gửi khách, giữ chỗ
  await board.locator('.board-cell-available').first().click();
  const qv = page.locator('.unit-quick-view');
  await expect(qv).toContainText('Thông tin căn');
  await expect(qv).toContainText('Diện tích thông thủy');
  await qv.locator('.unit-calc').click();
  const pm = page.locator('.price-sheet-modal');
  await expect(pm.locator('.calc-view')).toContainText('Kinh phí bảo trì');
  await expect(pm.locator('.calc-view')).toContainText('Giá sau chiết khấu');
  await pm.locator('.ant-modal-footer').getByRole('button', { name: 'Đóng' }).click();
  await qv.locator('.unit-share').click();
  const sm = page.locator('.unit-share-modal');
  await sm.getByRole('button', { name: 'Soạn tin và chép' }).click();
  await expect(sm.locator('.unit-share-text')).toContainText('Tổng giá:');
  await expect(sm.locator('.unit-share-text')).toContainText('tỷ');
  await sm.locator('.ant-modal-footer').getByRole('button', { name: 'Đóng' }).click();
  await qv.locator('.hold-unit').click();
  const hm = page.locator('.ant-modal', { hasText: 'Giữ chỗ căn cho khách' });
  await hm.locator('.ant-select').click();
  await page.locator('.ant-select-dropdown:visible .ant-select-item-option').first().click();
  await hm.getByRole('button', { name: 'Giữ chỗ' }).click();
  await expect(qv.locator('.unit-hold-panel .unit-state-held')).toBeVisible();
  // Chủ đổi trạng thái căn đang giữ sang Booking
  await qv.locator('.unit-status-select').click();
  await page.locator('.ant-select-dropdown:visible').getByTitle('Booking').click();
  await expect(qv.locator('.unit-status-booking').first()).toBeVisible();
  await qv.locator('.ant-drawer-close').click();
  await expect(board.locator('.board-cell-booking')).toHaveCount(1);

  // Căn chưa mở bán: không có nút giữ chỗ, báo rõ
  await board.locator('.board-cell-not_open').first().click();
  await expect(qv).toContainText('chưa giữ chỗ, chưa cọc được');
  await expect(qv.locator('.hold-unit')).toHaveCount(0);
  await qv.locator('.ant-drawer-close').click();

  // Cấu hình trạng thái: đổi tên "Chủ đầu tư khoá"
  await page.goto('/projects');
  await page.locator('.open-unit-statuses').click();
  const stm = page.locator('.unit-statuses-modal');
  await stm.locator('input[value="Chủ đầu tư khoá"]').fill('CĐT giữ lại');
  await stm.getByRole('button', { name: 'Lưu' }).click();
  await expect(stm).toHaveCount(0);

  // Dự án mới + nhập bảng hàng Excel của chủ đầu tư
  await page.getByRole('button', { name: 'Thêm dự án' }).click();
  const fd = page.locator('.ant-drawer', { hasText: 'Thêm dự án' });
  await fd.getByLabel('Mã dự án').fill('MN');
  await fd.getByLabel('Tên dự án').fill(`Minh Nhập ${tag}`);
  await fd.getByLabel('Chủ đầu tư').fill('CĐT Minh');
  await fd.getByRole('button', { name: 'Lưu' }).click();
  await expect(page.getByRole('heading', { name: new RegExp(`Minh Nhập ${tag}`) })).toBeVisible();
  await page.locator('.open-board-import').click();
  const im = page.locator('.board-import');
  const file1 = await xlsx([
    ['BẢNG HÀNG ĐỢT 1'], [],
    ['Căn hộ số', 'Toà', 'Tầng', 'Loại căn', 'Diện tích thông thủy (m²)', 'Hướng ban công', 'Tổng giá', 'Trạng thái'],
    ['MN-A-0201', 'A', 2, '2PN', 68, 'Đông Nam', 3_200_000_000, 'Còn'],
    ['MN-A-0202', 'A', 2, '1PN', 50, 'Tây', 2_300_000_000, 'Chưa mở bán'],
    ['MN-B-0201', 'B', 2, '3PN', 95, 'Nam', 4_900_000_000, ''],
    ['MN-B-0202', 'B', 2, 'Lâu đài', 90, 'Nam', 4_000_000_000, ''],
  ]);
  await im.locator('input[type=file]').setInputFiles({ name: 'bang-hang.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: file1 });
  await im.getByRole('button', { name: 'Kiểm tra' }).click();
  // "Căn hộ số" chưa tự khớp: chọn là Mã căn ở bảng khớp cột
  await expect(im.locator('.board-import-rows')).toContainText('Chưa có cột Mã căn');
  await im.locator('.board-import-mapping .ant-table-row', { hasText: 'Căn hộ số' }).locator('.ant-select').click();
  await page.locator('.ant-select-dropdown:visible').getByTitle('Mã căn', { exact: true }).click();
  await expect(im.locator('.board-import-rows')).toContainText('MN-B-0201');
  await expect(im).toContainText('Sẽ tạo block mới: A, B');
  await expect(im.locator('.board-import-rows .ant-table-row', { hasText: 'MN-B-0202' })).toContainText('Loại căn');
  await im.locator('.board-import-commit').click();
  await expect(im).toContainText('Đã tạo block mới: A, B');
  await im.locator('.ant-modal-footer').getByRole('button', { name: 'Đóng' }).click();
  await expect(board.locator('.board-block')).toHaveCount(2);
  await expect(board.locator('.board-cell[data-sku="MN-A-0202"]')).toHaveClass(/board-cell-not_open/);

  // Đợt 2: giá mới tạo phiên bản giá
  await page.locator('.open-board-import').click();
  const file2 = await xlsx([['Mã căn', 'Block', 'Tầng', 'Tổng giá'], ['MN-A-0201', 'A', 2, 3_300_000_000], ['MN-B-0201', 'B', 3, 4_900_000_000]]);
  await im.locator('input[type=file]').setInputFiles({ name: 'dot-2.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: file2 });
  await im.getByPlaceholder(/Tên đợt giá/).fill('Mở bán đợt 2');
  await im.getByRole('button', { name: 'Kiểm tra' }).click();
  await expect(im.locator('.board-import-rows')).toContainText('3.200.000.000 ₫ → 3.300.000.000 ₫');
  // Đổi tầng của căn đã có hiện ở xem trước
  await expect(im.locator('.board-import-rows .ant-table-row', { hasText: 'MN-B-0201' }).locator('.import-change')).toHaveText('Tầng 2 → 3');
  await im.locator('.board-import-commit').click();
  await expect(im).toContainText('Đã tạo phiên bản giá "Mở bán đợt 2"');
  await im.locator('.ant-modal-footer').getByRole('button', { name: 'Đóng' }).click();
  await page.getByRole('tab', { name: 'Phiên bản giá' }).click();
  await expect(page.locator('.price-versions')).toContainText('Mở bán đợt 2');

  // Gắn căn có sẵn: mở được từ tab block, danh sách căn chưa thuộc dự án
  await page.getByRole('tab', { name: /Block/ }).click();
  await page.locator('.assign-units').click();
  await expect(page.locator('.ant-modal', { hasText: 'Gắn căn có sẵn' })).toContainText('Lấy tầng từ mã căn');
  await page.locator('.ant-modal', { hasText: 'Gắn căn có sẵn' }).getByRole('button', { name: 'Hủy' }).click();
});
