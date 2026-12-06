import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import ExcelJS from 'exceljs';
import { createDb, migrate, withSystem, withTenant, type Db } from '@crm/db';
import type { Actor } from '@crm/contracts';
import { permissionDeniedText } from '@crm/auth';
import {
  adjustPrices, clearSampleData, createProject, customFieldMeta, getPriceVersion, holdUnit, importBoard, industryPack, listCustomFields, listPriceVersions, listProjects,
  listUnitStatuses, loadSampleData, previewClearSample, projectBoard, releaseHold, saveBlock, saveUnitStatuses, setUnitStatus, shareUnit, signupTenant, unitStack, unitStates,
  DEFAULT_UNIT_STATUSES,
} from '../src';

const url = process.env.TEST_DATABASE_URL;

async function xlsx(rows: unknown[][]) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Bảng hàng');
  for (const r of rows) ws.addRow(r);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

describe('BĐS 2: trục căn và gói ngành (không cần DB)', () => {
  it('tách trục căn từ mã căn theo tầng', () => {
    expect(unitStack('SG-A-1203', '12')).toBe('03');
    expect(unitStack('A-12.05', '12')).toBe('05');
    expect(unitStack('RP-R1-0303', '3')).toBe('03');
    expect(unitStack('SG-C-0101', '1')).toBe('01');
    expect(unitStack('T1-1212', '12')).toBe('12');
    expect(unitStack('RP-R1-0904', '9')).toBe('04');
    expect(unitStack('LK-15', null)).toBe('15');
  });
  it('gói BĐS v3: bộ trường căn chuẩn, kế toán xem giao dịch, thuộc tính căn từ dự án và trường', () => {
    const p = industryPack('real_estate');
    expect(p.version).toBeGreaterThanOrEqual(3);
    const keys = p.customFields.filter((f) => f.entity === 'product').map((f) => f.key);
    for (const k of ['loai_can', 'so_phong_ngu', 'so_wc', 'dt_tim_tuong', 'dt_thong_thuy', 'huong_cua', 'huong_ban_cong', 'view', 'gia_truoc_vat', 'tien_vat', 'phi_bao_tri', 'don_gia_m2', 'dt_dat', 'mat_tien', 'lo_gioi']) {
      expect(keys).toContain(k);
    }
    expect(p.extraPermissions?.accountant).toContain('deal:read');
    expect(p.productView?.attributes.map((a) => a.from)).toEqual(expect.arrayContaining(['project', 'block', 'floor', 'custom']));
  });
  it('K2: lỗi thiếu quyền bằng tiếng Việt', () => {
    expect(permissionDeniedText('accountant', 'deal:write')).toBe('Kế toán không có quyền thêm, sửa giao dịch, cơ hội');
    expect(permissionDeniedText('ctv', 'order:read')).toBe('Vai trò "ctv" không có quyền xem đơn hàng');
  });
});

describe.skipIf(!url)('BĐS 2: dự án, bảng hàng, trạng thái căn, phiên bản giá, nhập Excel (cần TEST_DATABASE_URL)', () => {
  let db: Db;
  const suffix = Date.now().toString(36);
  beforeAll(async () => { db = createDb({ connectionString: url, max: 3 }); await migrate(db); });
  afterAll(async () => { await db?.destroy(); });

  const setup = async (tag: string) => {
    const r = await withSystem(db, (tx) => signupTenant(tx, { name: `${tag} ${suffix}`, ownerEmail: `${tag}.${suffix}@bds2.vn`, ownerName: 'Chủ sàn', industry: 'real_estate' }));
    const t = r.tenant.id;
    const owner: Actor = { type: 'user', id: r.owner!.id };
    const run = <T>(fn: Parameters<typeof withTenant<T>>[2]) => withTenant(db, t, fn);
    return { t, owner, run };
  };

  it('dữ liệu mẫu: 2 dự án, mỗi dự án 2 block; bảng hàng theo tầng; trạng thái đặt tay chặn giữ chỗ; K1 kế toán xem được giao dịch', async () => {
    const { t, owner, run } = await setup('bds2-mau');
    // K1: vai trò kế toán của sàn BĐS có deal:read; màn quản trị trường biết vai trò xem được đối tượng nào
    const acc = await run((tx) => tx.selectFrom('roles').select('permissions').where('key', '=', 'accountant').executeTakeFirstOrThrow());
    expect(acc.permissions).toContain('deal:read');
    const meta = await run((tx) => customFieldMeta(tx));
    expect(meta.roles.find((r) => r.key === 'accountant')!.canRead).toContain('deal');
    expect(meta.roles.find((r) => r.key === 'support')!.canRead).not.toContain('deal');
    expect((await run((tx) => listUnitStatuses(tx))).map((s) => s.key)).toEqual(DEFAULT_UNIT_STATUSES.map((s) => s.key));

    await run((tx) => loadSampleData(tx, t, owner));
    const projects = await run((tx) => listProjects(tx, { status: 'all' }));
    expect(projects.map((p) => p.code).sort()).toEqual(['RP', 'SG']);
    const sg = projects.find((p) => p.code === 'SG')!;
    expect(sg.units).toBe(48);
    expect(sg.blocks).toBe(2);
    expect(sg.byPhase.open + sg.byPhase.held + sg.byPhase.deposited + sg.byPhase.sold).toBe(48);
    expect(sg.availableValueVnd).toBeGreaterThan(0);

    const board = await run((tx) => projectBoard(tx, sg.id, undefined, { seeAll: true }));
    expect(board.blocks.map((b) => b.name)).toEqual(['A', 'B']);
    const a = board.blocks[0]!;
    expect(a.stacks).toEqual(['01', '02', '03', '04']);
    // Block khai báo 21 tầng: hiện đủ 21 hàng (kể cả tầng chưa có căn), tầng cao ở trên
    expect(a.rows[0]!.floor).toBe('21');
    expect(a.rows).toHaveLength(21);
    const f12 = a.rows.find((r) => r.floor === '12')!;
    expect(f12.cells.every((c) => c.length === 1)).toBe(true);
    const u = board.units[f12.cells[1]![0]!]!;
    expect(u.sku).toBe('SG-A-1202');
    expect(u.custom).toMatchObject({ loai_can: '2PN', dt_thong_thuy: 68 });
    expect(u.price_vnd).toBe((u.custom as any).gia_truoc_vat + (u.custom as any).tien_vat + (u.custom as any).phi_bao_tri);
    // Tầng cao nhất block B: chưa mở bán và một căn CĐT khoá
    const notOpen = Object.values(board.units).filter((x) => x.status.key === 'not_open');
    const locked = Object.values(board.units).filter((x) => x.status.key === 'locked');
    expect(notOpen.length).toBeGreaterThan(0);
    expect(locked).toHaveLength(1);
    expect(notOpen[0]!.status.sellable).toBe(false);
    expect(board.summary.availableCount).toBe(Object.values(board.units).filter((x) => x.phase === 'open' && x.status.sellable).length);

    const contact = (await run((tx) => tx.selectFrom('contacts').select('id').limit(1).executeTakeFirstOrThrow())).id;
    await expect(run((tx) => holdUnit(tx, t, { productId: notOpen[0]!.id, contactId: contact }, owner, { unlimited: true }))).rejects.toThrow(/Chưa mở bán/);
    await expect(run((tx) => shareUnit(tx, t, locked[0]!.id, {}, owner))).rejects.toThrow(/Chủ đầu tư khoá/);

    // Xoá mẫu: dự án, block mẫu đi theo
    const preview = await run((tx) => previewClearSample(tx, t));
    await run((tx) => clearSampleData(tx, t, preview.total, owner));
    expect(await run((tx) => listProjects(tx, { status: 'all' }))).toHaveLength(0);
    expect(await run((tx) => tx.selectFrom('re_blocks').select('id').execute())).toHaveLength(0);
  }, 30_000);

  it('trạng thái căn: đặt tay theo pha, Booking của người giữ chỗ tự bỏ khi trả căn, không bỏ được trạng thái đang dùng', async () => {
    const { t, owner, run } = await setup('bds2-tt');
    const pj = await run((tx) => createProject(tx, t, { code: 'tt', name: 'Dự án trạng thái', propertyType: 'apartment' }, owner));
    expect(pj.code).toBe('TT');
    const bl = await run((tx) => saveBlock(tx, t, pj.id, null, { name: 'A', floors: 3 }, owner));
    const file = await xlsx([['Mã căn', 'Block', 'Tầng', 'Tổng giá'], ['TT-A-0101', 'A', 1, 2_000_000_000], ['TT-A-0102', 'A', 1, 2_100_000_000]]);
    const imp = await run((tx) => importBoard(tx, t, pj.id, file, owner, { dryRun: false }));
    expect(imp).toMatchObject({ created: 2, errors: 0 });
    const [u1, u2] = (await run((tx) => tx.selectFrom('products').select(['id', 'sku', 'block_id', 'floor']).where('project_id', '=', pj.id).orderBy('sku').execute()));
    expect(u1!.block_id).toBe(bl.id);
    expect(u1!.floor).toBe('1');

    await expect(run((tx) => setUnitStatus(tx, t, u1!.id, { status: 'contract' }, owner, { manage: true }))).rejects.toThrow(/chỉ chuyển được sang/);
    const st = await run((tx) => setUnitStatus(tx, t, u1!.id, { status: 'locked' }, owner, { manage: true }));
    expect(st.status).toMatchObject({ key: 'locked', sellable: false, manual: true });
    await expect(run((tx) => saveUnitStatuses(tx, t, DEFAULT_UNIT_STATUSES.filter((s) => s.key !== 'locked'), owner))).rejects.toThrow(/đang dùng cho 1 căn/);
    // Đổi tên, màu được; trạng thái mặc định của pha không mất dù gửi thiếu
    const saved = await run((tx) => saveUnitStatuses(tx, t, [...DEFAULT_UNIT_STATUSES.filter((s) => s.key !== 'contract').map((s) => (s.key === 'locked' ? { ...s, label: 'CĐT khoá căn', color: '#000000' } : s))], owner));
    expect(saved.find((s) => s.key === 'locked')!.label).toBe('CĐT khoá căn');
    expect(saved.find((s) => s.key === 'contract')!.phases).toContain('sold');
    await run((tx) => setUnitStatus(tx, t, u1!.id, { status: null }, owner, { manage: true }));

    // Sale giữ chỗ rồi đánh dấu Booking; sale không quản lý sản phẩm không đặt được trạng thái khác
    const sale = (await run((tx) => tx.insertInto('users').values({ tenant_id: t, id: crypto.randomUUID(), email: `sale.${suffix}@bds2.vn`, full_name: 'Sale Bình', role: 'sales', status: 'active' }).returning('id').executeTakeFirstOrThrow())).id;
    const saleActor: Actor = { type: 'user', id: sale };
    const c = (await run((tx) => tx.insertInto('contacts').values({ tenant_id: t, id: crypto.randomUUID(), full_name: 'Khách Booking', owner_id: sale }).returning('id').executeTakeFirstOrThrow())).id;
    const hold = await run((tx) => holdUnit(tx, t, { productId: u2!.id, contactId: c }, saleActor));
    await expect(run((tx) => setUnitStatus(tx, t, u1!.id, { status: 'not_open' }, saleActor, { manage: false }))).rejects.toThrow(/Chỉ người quản lý/);
    const b = await run((tx) => setUnitStatus(tx, t, u2!.id, { status: 'booking' }, saleActor, { manage: false }));
    expect(b.status.key).toBe('booking');
    await run((tx) => releaseHold(tx, t, hold.id, {}, saleActor));
    const after = (await run((tx) => unitStates(tx, [u2!.id]))).get(u2!.id)!;
    expect(after.status.key).toBe('available');
    expect((await run((tx) => tx.selectFrom('products').select('unit_status').where('id', '=', u2!.id).executeTakeFirstOrThrow())).unit_status).toBeNull();
  }, 30_000);

  it('nhập bảng hàng: tìm dòng tiêu đề, khớp cột, xem trước không ghi, lỗi từng dòng, tạo block; đổi giá thành phiên bản, căn đã cọc giữ giá', async () => {
    const { t, owner, run } = await setup('bds2-nhap');
    const pj = await run((tx) => createProject(tx, t, { code: 'SK', name: 'Sky Nhập', propertyType: 'apartment' }, owner));
    await run((tx) => saveBlock(tx, t, pj.id, null, { name: 'A' }, owner));
    const defs = await run((tx) => listCustomFields(tx, 'product'));
    expect(defs.map((d) => d.key)).toContain('dt_thong_thuy');
    // File chủ đầu tư: 2 dòng tiêu đề lớn, cột "Căn hộ số" không tự khớp, cột "Toà" khớp block
    const head = ['STT', 'Căn hộ số', 'Toà', 'Tầng', 'Loại căn', 'Diện tích thông thủy (m²)', 'Hướng ban công', 'Giá trước VAT (₫)', 'Tổng giá', 'Trạng thái'];
    const rows = [
      ['BẢNG HÀNG DỰ ÁN SKY NHẬP - ĐỢT 1'], [],
      head,
      [1, 'SK-A-0501', 'A', 'Tầng 5', '2PN', 68, 'Đông Nam', 3_000_000_000, 3_360_000_000, 'Còn'],
      [2, 'SK-A-0502', 'A', 5, '1PN', 50, 'Tây Bắc', null, 2_400_000_000, 'Chưa mở bán'],
      [3, 'SK-C-0101', 'C', 1, '3PN', 95, 'Nam', 4_500_000_000, null, ''],
      [4, 'SK-A-0503', 'A', 5, 'Biệt phủ', 70, 'Đông', null, 3_000_000_000, ''],
      [5, 'SK-A-0504', 'A', 5, '2PN', 70, 'Đông', null, 3_100_000_000, 'Đã cọc'],
      [6, 'SK-A-0501', 'A', 5, '2PN', 68, 'Đông Nam', null, 3_360_000_000, ''],
    ];
    const file = await xlsx(rows);
    const auto = await run((tx) => importBoard(tx, t, pj.id, file, owner, { dryRun: true }));
    expect(auto.headerRow).toBe(3);
    expect(auto.columns.find((c) => c.header === 'Căn hộ số')!.target).toBeNull();
    expect(auto.rows[0]!.message).toMatch(/Chưa có cột Mã căn/);
    const col = (h: string) => String(auto.columns.find((c) => c.header === h)!.index);
    const mapping = Object.fromEntries(auto.columns.map((c) => [String(c.index), c.target ?? '']));
    mapping[col('Căn hộ số')] = 'sku';
    const dry = await run((tx) => importBoard(tx, t, pj.id, file, owner, { dryRun: true, mapping }));
    expect(dry.columns.find((c) => c.header === 'Toà')!.target).toBe('block');
    expect(dry.columns.find((c) => c.header === 'Diện tích thông thủy (m²)')!.target).toBe('custom.dt_thong_thuy');
    expect(dry).toMatchObject({ total: 6, created: 3, updated: 0, errors: 3, newBlocks: ['C'] });
    const msg = (sku: string) => dry.rows.filter((r) => r.sku === sku).map((r) => r.message ?? '').join(' | ');
    expect(msg('SK-A-0503')).toMatch(/Loại căn/);
    expect(msg('SK-A-0504')).toMatch(/tự cập nhật theo giữ chỗ/);
    expect(msg('SK-A-0501')).toMatch(/lặp lại trong tệp/);
    // Không có tổng giá: tính từ giá trước VAT + 10% VAT + 2% bảo trì
    expect(dry.rows.find((r) => r.sku === 'SK-C-0101')!.price!.to).toBe(5_040_000_000);
    expect(await run((tx) => tx.selectFrom('products').select('id').where('project_id', '=', pj.id).execute())).toHaveLength(0);

    const done = await run((tx) => importBoard(tx, t, pj.id, file, owner, { dryRun: false, mapping }));
    expect(done).toMatchObject({ created: 3, errors: 3, version: null });
    const board = await run((tx) => projectBoard(tx, pj.id));
    expect(board.blocks.map((b) => b.name)).toEqual(['A', 'C']);
    const bySku = Object.fromEntries(Object.values(board.units).map((x) => [x.sku, x]));
    expect(bySku['SK-A-0501']).toMatchObject({ floor: '5', stack: '01', custom: { loai_can: '2PN', dt_thong_thuy: 68, huong_ban_cong: 'Đông Nam', gia_truoc_vat: 3_000_000_000 } });
    expect(bySku['SK-A-0502']!.status.key).toBe('not_open');

    // Đợt 2: căn 0501 đã cọc (đơn xác nhận giữ tồn) giữ giá; căn 0502 đổi giá
    const c = (await run((tx) => tx.insertInto('contacts').values({ tenant_id: t, id: crypto.randomUUID(), full_name: 'Khách cọc' }).returning('id').executeTakeFirstOrThrow())).id;
    const { createOrder, confirmOrder } = await import('../src');
    const o = await run((tx) => createOrder(tx, t, { contactId: c, items: [{ productId: bySku['SK-A-0501']!.id, quantity: 1 }] } as never, owner));
    await run((tx) => confirmOrder(tx, t, o.id, owner));
    const file2 = await xlsx([['Mã căn', 'Block', 'Tầng', 'Tổng giá'], ['SK-A-0501', 'A', 5, 3_500_000_000], ['SK-A-0502', 'A', 5, 2_500_000_000], ['SK-C-0101', 'C', 1, 5_040_000_000]]);
    const d2 = await run((tx) => importBoard(tx, t, pj.id, file2, owner, { dryRun: true }));
    expect(d2).toMatchObject({ updated: 3, priceChanges: 1, priceKept: 1 });
    const r2 = await run((tx) => importBoard(tx, t, pj.id, file2, owner, { dryRun: false, priceVersionName: 'Mở bán đợt 2' }));
    expect(r2.version).toMatchObject({ name: 'Mở bán đợt 2', changed: 1, skipped: 1 });
    const v = await run((tx) => getPriceVersion(tx, pj.id, r2.version!.id));
    expect(v.items.find((i) => i.sku === 'SK-A-0501')).toMatchObject({ applied: false, skip_reason: 'Đã cọc, giữ giá lúc cọc', old_price_vnd: 3_360_000_000 });
    const prices = Object.fromEntries((await run((tx) => tx.selectFrom('products').select(['sku', 'price_vnd']).where('project_id', '=', pj.id).execute())).map((p) => [p.sku, Number(p.price_vnd)]));
    expect(prices).toMatchObject({ 'SK-A-0501': 3_360_000_000, 'SK-A-0502': 2_500_000_000, 'SK-C-0101': 5_040_000_000 });

    // Đổi giá theo % cho block A: căn đã cọc giữ giá; khoản cấu thành đổi cùng tỉ lệ
    await run((tx) => tx.updateTable('products').set({ unit_status: null }).where('sku', '=', 'SK-A-0502').execute());
    const adj = await run((tx) => adjustPrices(tx, t, pj.id, { name: 'Tăng 2% block A', percent: 2, blockId: board.blocks[0]!.id }, owner));
    expect(adj).toMatchObject({ changed: 1, skipped: 1 });
    expect(Number((await run((tx) => tx.selectFrom('products').select('price_vnd').where('sku', '=', 'SK-A-0502').executeTakeFirstOrThrow())).price_vnd)).toBe(2_550_000_000);
    expect((await run((tx) => listPriceVersions(tx, pj.id))).map((x) => x.name)).toEqual(['Tăng 2% block A', 'Mở bán đợt 2']);
    // Mã căn của dự án khác thì báo lỗi, không cướp căn
    const other = await run((tx) => createProject(tx, t, { code: 'OT', name: 'Dự án khác' }, owner));
    const f3 = await xlsx([['Mã căn', 'Tổng giá'], ['SK-A-0502', 1_000_000_000]]);
    const r3 = await run((tx) => importBoard(tx, t, other.id, f3, owner, { dryRun: true }));
    expect(r3.rows[0]!.message).toMatch(/đã thuộc dự án khác/);
    // Gửi khách: tin soạn từ giá trong DB
    const share = await run((tx) => shareUnit(tx, t, bySku['SK-C-0101']!.id, { contactId: c }, owner));
    expect(share.text).toContain('5,04 tỷ');
    expect(share.text).toContain('Dự án Sky Nhập');
  }, 30_000);
});
