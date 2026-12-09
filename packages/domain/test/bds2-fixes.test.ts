import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import ExcelJS from 'exceljs';
import { createDb, migrate, withSystem, withTenant, type Db } from '@crm/db';
import type { Actor } from '@crm/contracts';
import { can, permissionDeniedText } from '@crm/auth';
import {
  assignUnitsToProject, createOrder, createProduct, createProject, floorFromSku, holdUnit, importBoard, listUnassignedUnits, projectBoard, saveBlock, setUnitStatus, shareUnit,
  signupTenant, updateOrder,
} from '../src';

const url = process.env.TEST_DATABASE_URL;

async function xlsx(rows: unknown[][]) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Bảng hàng');
  for (const r of rows) ws.addRow(r);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

describe('Sửa sau thử BĐS 2 (không cần DB)', () => {
  it('L7: quyền giữ chỗ riêng; tầng đoán từ mã căn', () => {
    expect(can('sales', 'unit:hold')).toBe(true);
    expect(can('accountant', 'unit:hold')).toBe(false);
    expect(permissionDeniedText('ctv', 'unit:hold')).toBe('Vai trò "ctv" không có quyền giữ chỗ căn, lập phiếu tính giá và giao dịch căn');
    expect(floorFromSku('A-1203')).toBe('12');
    expect(floorFromSku('SG-C-0101')).toBe('1');
    expect(floorFromSku('RP-905')).toBe('9');
    expect(floorFromSku('LK-15')).toBeNull();
  });
});

describe.skipIf(!url)('Sửa sau thử BĐS 2 (cần TEST_DATABASE_URL)', () => {
  let db: Db;
  const suffix = Date.now().toString(36);
  beforeAll(async () => { db = createDb({ connectionString: url, max: 3 }); await migrate(db); });
  afterAll(async () => { await db?.destroy(); });

  const setup = async (tag: string) => {
    const r = await withSystem(db, (tx) => signupTenant(tx, { name: `${tag} ${suffix}`, ownerEmail: `${tag}.${suffix}@bds2fix.vn`, ownerName: 'Chủ sàn', industry: 'real_estate' }));
    const t = r.tenant.id;
    const owner: Actor = { type: 'user', id: r.owner!.id };
    const run = <T>(fn: Parameters<typeof withTenant<T>>[2]) => withTenant(db, t, fn);
    return { t, owner, run };
  };

  it('L1, L2, L3, L6: trục căn trùng số tầng, tự khớp tên cột hay gặp, bỏ qua trạng thái đã cọc của căn đã có, xem trước đổi tầng', async () => {
    const { t, owner, run } = await setup('fix-nhap');
    const pj = await run((tx) => createProject(tx, t, { code: 'RP', name: 'River Park', propertyType: 'apartment' }, owner));
    await run((tx) => saveBlock(tx, t, pj.id, null, { name: 'R1', floors: 5 }, owner));
    const head = ['STT', 'Mã sản phẩm', 'Tòa', 'Tầng', 'Loại căn', 'DT TT (m2)', 'Hướng BC', 'Giá bán (gồm VAT)', 'Trạng thái'];
    const file = await xlsx([
      ['BẢNG HÀNG RIVER PARK'], head,
      [1, 'RP-R1-0303', 'R1', 3, '2PN', 70, 'Đông Nam', 3_000_000_000, 'Còn'],
      [2, 'RP-R1-0101', 'R1', 1, '1PN', 50, 'Tây', 2_000_000_000, ''],
      [3, 'RP-R1-0102', 'R1', 1, '1PN', 50, 'Tây', 2_100_000_000, 'Đã bán'],
    ]);
    const dry = await run((tx) => importBoard(tx, t, pj.id, file, owner, { dryRun: true }));
    const target = (h: string) => dry.columns.find((c) => c.header === h)!.target;
    expect([target('Mã sản phẩm'), target('DT TT (m2)'), target('Hướng BC'), target('Giá bán (gồm VAT)')])
      .toEqual(['sku', 'custom.dt_thong_thuy', 'custom.huong_ban_cong', 'price']);
    for (const h of ['Mã căn hộ', 'Tổng giá trị']) {
      const r = await run(async (tx) => importBoard(tx, t, pj.id, await xlsx([[h, 'Tầng'], ['X-0101', 1]]), owner, { dryRun: true }));
      expect(r.columns[0]!.target).toBe(h === 'Mã căn hộ' ? 'sku' : 'price');
    }
    // Căn mới ghi "Đã bán": báo lỗi kèm gợi ý CĐT khoá
    expect(dry.rows.find((r) => r.sku === 'RP-R1-0102')!.message).toMatch(/Căn mới không nhập được trạng thái "Đã bán".*Chủ đầu tư khoá/);
    await run((tx) => importBoard(tx, t, pj.id, file, owner, { dryRun: false }));
    const board = await run((tx) => projectBoard(tx, pj.id));
    const bySku = Object.fromEntries(Object.values(board.units).map((x) => [x.sku, x]));
    expect(bySku['RP-R1-0303']).toMatchObject({ floor: '3', stack: '03' });
    expect(bySku['RP-R1-0101']).toMatchObject({ floor: '1', stack: '01' });
    expect(board.blocks[0]!.stacks).not.toContain('0303');

    // Căn đã có: cột trạng thái "Đã cọc" bị bỏ qua, cột khác vẫn cập nhật; đổi tầng hiện ở xem trước
    const file2 = await xlsx([['Mã căn', 'Tầng', 'Trạng thái', 'Tổng giá'], ['RP-R1-0101', 2, 'Đã cọc', 2_000_000_000], ['RP-R1-0303', 3, 'Còn', 3_000_000_000]]);
    const d2 = await run((tx) => importBoard(tx, t, pj.id, file2, owner, { dryRun: true }));
    expect(d2).toMatchObject({ errors: 0, updated: 2 });
    // Căn đang Còn (tự động) mà tệp ghi "Còn": không đổi gì
    expect(d2.rows[1]!.changes).toBeUndefined();
    expect(d2.rows[0]!.changes).toEqual(['Tầng 1 → 2']);
    expect(d2.rows[0]!.note).toMatch(/Bỏ qua trạng thái "Đã cọc"/);
    await run((tx) => importBoard(tx, t, pj.id, file2, owner, { dryRun: false }));
    expect((await run((tx) => tx.selectFrom('products').select(['floor', 'unit_status']).where('sku', '=', 'RP-R1-0101').executeTakeFirstOrThrow()))).toEqual({ floor: '2', unit_status: null });
  }, 30_000);

  it('L4, L5, L8: gửi căn đang giữ cho chính khách giữ; chặn tạo đơn căn CĐT khoá; gắn hàng loạt căn cũ vào dự án', async () => {
    const { t, owner, run } = await setup('fix-giu');
    const pj = await run((tx) => createProject(tx, t, { code: 'GG', name: 'Green Garden', propertyType: 'apartment' }, owner));
    const bl = await run((tx) => saveBlock(tx, t, pj.id, null, { name: 'A' }, owner));
    // Căn cũ chưa thuộc dự án (cửa hàng lên v3)
    const mk = (sku: string, price: number) => run((tx) => createProduct(tx, t, { sku, name: `Căn ${sku}`, priceVnd: price, unit: 'căn', trackStock: true, openingStock: 1 }, owner));
    const a = await mk('GG-A-1203', 3_000_000_000);
    const b = await mk('GG-A-1204', 3_100_000_000);
    const free = await run((tx) => listUnassignedUnits(tx));
    expect(free.map((x) => x.sku)).toEqual(expect.arrayContaining(['GG-A-1203', 'GG-A-1204']));
    const asg = await run((tx) => assignUnitsToProject(tx, t, pj.id, { productIds: [a.id, b.id], blockId: bl.id, floorFromSku: true }, owner));
    expect(asg).toEqual({ assigned: 2, floorsSet: 2 });
    const board = await run((tx) => projectBoard(tx, pj.id));
    expect(Object.values(board.units).map((u) => [u.sku, u.floor, u.stack]).sort()).toEqual([['GG-A-1203', '12', '03'], ['GG-A-1204', '12', '04']]);
    expect((await run((tx) => listUnassignedUnits(tx))).map((x) => x.id)).not.toContain(a.id);

    const c1 = (await run((tx) => tx.insertInto('contacts').values({ tenant_id: t, id: crypto.randomUUID(), full_name: 'Khách giữ' }).returning('id').executeTakeFirstOrThrow())).id;
    const c2 = (await run((tx) => tx.insertInto('contacts').values({ tenant_id: t, id: crypto.randomUUID(), full_name: 'Khách khác' }).returning('id').executeTakeFirstOrThrow())).id;
    await run((tx) => holdUnit(tx, t, { productId: a.id, contactId: c1 }, owner, { unlimited: true }));
    await run((tx) => setUnitStatus(tx, t, a.id, { status: 'booking' }, owner, { manage: true }));
    const s = await run((tx) => shareUnit(tx, t, a.id, { contactId: c1 }, owner));
    expect(s.text).toMatch(/GG-A-1203/);
    await expect(run((tx) => shareUnit(tx, t, a.id, { contactId: c2 }, owner))).rejects.toThrow(/chỉ gửi được cho khách đang giữ/);
    await expect(run((tx) => shareUnit(tx, t, a.id, {}, owner))).rejects.toThrow(/chỉ gửi được cho khách đang giữ/);

    await run((tx) => setUnitStatus(tx, t, b.id, { status: 'locked' }, owner, { manage: true }));
    await expect(run((tx) => createOrder(tx, t, { contactId: c2, items: [{ productId: b.id, quantity: 1 }] } as never, owner))).rejects.toThrow(/chưa giữ chỗ hay cọc được/);
    const other = await mk('GG-B-0101', 1_000_000_000);
    const ok = await run((tx) => createOrder(tx, t, { contactId: c2, items: [{ productId: other.id, quantity: 1 }] } as never, owner));
    await expect(run((tx) => updateOrder(tx, t, ok.id, { items: [{ productId: b.id, quantity: 1 }] }, owner))).rejects.toThrow(/chưa giữ chỗ hay cọc được/);
  }, 30_000);
});
