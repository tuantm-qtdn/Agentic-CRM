import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import ExcelJS from 'exceljs';
import { createDb, migrate, newId, seedDemo, withSystem, withTenant, type Db } from '@crm/db';
import type { Actor } from '@crm/contracts';
import {
  adjustStock, createContact, CreateContactInput, createOrder, CreateProductInput, createProduct, deleteCategory, getProduct, importProducts, listCategories,
  ListQuery, listProducts, listStockMovements, pickProducts, productCounts, receiveStock, saveCategory, searchProducts, signupTenant, updateCommerceSettings, updateProduct,
} from '../src';

const url = process.env.TEST_DATABASE_URL;

describe('M5: sản phẩm (không cần DB)', () => {
  it('SKU không có dấu cách, VAT chỉ 0/5/8/10, giá là số nguyên đồng', () => {
    const ok = { sku: 'KCN-02', name: 'Kem', priceVnd: 265_000 };
    expect(CreateProductInput.safeParse(ok).success).toBe(true);
    expect(CreateProductInput.safeParse({ ...ok, sku: 'KCN 02' }).success).toBe(false);
    expect(CreateProductInput.safeParse({ ...ok, vatRate: 7 }).success).toBe(false);
    expect(CreateProductInput.safeParse({ ...ok, priceVnd: 1.5 }).success).toBe(false);
  });
});

describe.skipIf(!url)('M5: sản phẩm và tồn kho theo chi nhánh (cần TEST_DATABASE_URL)', () => {
  let db: Db;
  let tenantId: string;
  let owner: Actor;
  let mainBranch: string;
  let otherBranch: string;
  const suffix = Date.now().toString(36);
  const run = <T>(fn: Parameters<typeof withTenant<T>>[2]) => withTenant(db, tenantId, fn);
  const q = (o: Record<string, unknown> = {}) => ListQuery.parse(o);

  beforeAll(async () => {
    db = createDb({ connectionString: url, max: 4 });
    await migrate(db);
    await seedDemo(db);
    const r = await withSystem(db, (tx) => signupTenant(tx, { name: `Shop Kho ${suffix}`, ownerEmail: `chu.${suffix}@kho.vn`, ownerName: 'Chủ Kho' }));
    tenantId = r.tenant.id;
    owner = { type: 'user', id: r.owner!.id };
    mainBranch = (await run((tx) => tx.selectFrom('branches').select('id').executeTakeFirstOrThrow())).id;
    otherBranch = newId();
    await run((tx) => tx.insertInto('branches').values({ tenant_id: tenantId, id: otherBranch, name: 'Chi nhánh 2' }).execute());
  });
  afterAll(async () => { await db?.destroy(); });

  it('tạo sản phẩm có tồn đầu vào kho chi nhánh người tạo; SKU trùng (không phân biệt hoa thường) bị chặn', async () => {
    const p = await run((tx) => createProduct(tx, tenantId, { sku: `AO-${suffix}`, name: 'Áo thun cổ tròn', priceVnd: 150_000, costVnd: 80_000, unit: 'cái', vatRate: 8, openingStock: 20 }, owner, { branchId: otherBranch }));
    expect(p).toMatchObject({ on_hand: 20, reserved: 0, available: 20, cost_vnd: '80000', vat_rate: 8, stock_state: 'in' });
    expect(p.levels.find((l) => l.branch_id === otherBranch)?.on_hand).toBe(20);
    expect(p.levels.find((l) => l.branch_id === mainBranch)?.on_hand).toBe(0);
    await expect(run((tx) => createProduct(tx, tenantId, { sku: `ao-${suffix}`, name: 'Khác', priceVnd: 1 }, owner))).rejects.toThrow(/đã dùng/);
    // Giá vốn chỉ trả khi được phép xem
    const hidden = await run((tx) => getProduct(tx, p.id));
    expect('cost_vnd' in hidden).toBe(false);
  });

  it('nhập kho cộng tồn, điều chỉnh về số đếm có lý do; mọi thay đổi ghi lịch sử và cập nhật tổng tồn', async () => {
    const p = await run((tx) => createProduct(tx, tenantId, { sku: `QUAN-${suffix}`, name: 'Quần jean', priceVnd: 400_000 }, owner));
    await run((tx) => receiveStock(tx, tenantId, { productId: p.id, branchId: mainBranch, quantity: 15, unitCostVnd: 200_000, reason: 'Nhập lô tháng 12' }, owner));
    await run((tx) => receiveStock(tx, tenantId, { productId: p.id, branchId: otherBranch, quantity: 5 }, owner));
    await expect(run((tx) => adjustStock(tx, tenantId, { productId: p.id, branchId: mainBranch, countedQuantity: 12, reason: '' }, owner))).rejects.toThrow();
    const r = await run((tx) => adjustStock(tx, tenantId, { productId: p.id, branchId: mainBranch, countedQuantity: 12, reason: 'Kiểm kho, hỏng 3' }, owner));
    expect(r).toMatchObject({ onHand: 12, unchanged: false });
    const same = await run((tx) => adjustStock(tx, tenantId, { productId: p.id, branchId: mainBranch, countedQuantity: 12, reason: 'Kiểm lại' }, owner));
    expect(same.unchanged).toBe(true);

    const d = await run((tx) => getProduct(tx, p.id, { showCost: true }));
    expect(d.on_hand).toBe(17);
    const total = await run((tx) => tx.selectFrom('products').select('stock').where('id', '=', p.id).executeTakeFirstOrThrow());
    expect(total.stock).toBe(17);
    const m = await run((tx) => listStockMovements(tx, p.id, q()));
    expect(m.items.map((x: any) => [x.kind, x.on_hand_delta, x.on_hand_after])).toEqual([['adjust', -3, 12], ['receive', 5, 5], ['receive', 15, 15]]);
    expect((m.items[0] as any).actor_name).toBe('Chủ Kho');
    const only = await run((tx) => listStockMovements(tx, p.id, q(), { branchId: otherBranch }));
    expect(only.total).toBe(1);
  });

  it('sản phẩm dịch vụ không quản tồn: không nhập kho được, luôn bán được', async () => {
    const s = await run((tx) => createProduct(tx, tenantId, { sku: `LAP-${suffix}`, name: 'Công lắp đặt', priceVnd: 300_000, trackStock: false }, owner));
    await expect(run((tx) => receiveStock(tx, tenantId, { productId: s.id, quantity: 1 }, owner))).rejects.toThrow(/không quản tồn/);
    const picked = await run((tx) => pickProducts(tx, { query: 'cong lap dat' }));
    expect(picked).toEqual([expect.objectContaining({ id: s.id, stock: null, canSell: true })]);
    const contact = await run((tx) => createContact(tx, tenantId, CreateContactInput.parse({ fullName: `Khách ${suffix}` }), owner));
    const o = await run((tx) => createOrder(tx, tenantId, { contactId: contact.id, items: [{ productId: s.id, quantity: 2 }] }, owner));
    expect(o.totalVnd).toBe(600_000);
  });

  it('lọc hết hàng, sắp hết theo ngưỡng cửa hàng; tìm không dấu theo tên hoặc SKU; ngừng bán ẩn khỏi ô chọn', async () => {
    await run((tx) => updateCommerceSettings(tx, tenantId, { lowStockThreshold: 5 }, owner));
    const low = await run((tx) => createProduct(tx, tenantId, { sku: `NON-${suffix}`, name: 'Nón lá Huế', priceVnd: 90_000, openingStock: 3 }, owner));
    const out = await run((tx) => createProduct(tx, tenantId, { sku: `GIAY-${suffix}`, name: 'Giày lười', priceVnd: 700_000 }, owner));
    const lows = await run((tx) => listProducts(tx, q(), { stock: 'low' }));
    expect(lows.items.map((r: any) => r.id)).toContain(low.id);
    expect(lows.items.map((r: any) => r.id)).not.toContain(out.id);
    const outs = await run((tx) => listProducts(tx, q(), { stock: 'out' }));
    expect(outs.items.map((r: any) => r.id)).toContain(out.id);
    expect((await run((tx) => listProducts(tx, q({ q: 'non la hue' }), {}))).items.map((r: any) => r.id)).toEqual([low.id]);
    expect((await run((tx) => listProducts(tx, q({ q: `giay-${suffix}` }), {}))).items.map((r: any) => r.id)).toEqual([out.id]);

    await run((tx) => updateProduct(tx, tenantId, out.id, { active: false }, owner));
    expect((await run((tx) => pickProducts(tx, { query: 'giay luoi' }))).length).toBe(0);
    expect((await run((tx) => searchProducts(tx, 'non la'))).map((r) => r.stock)).toEqual([3]);
    const c = await run((tx) => productCounts(tx));
    expect(c).toMatchObject({ inactive: 1, lowStockThreshold: 5 });
    expect(c.low).toBeGreaterThanOrEqual(1);
  });

  it('danh mục: không trùng tên; còn sản phẩm thì không xóa được', async () => {
    const cat = await run((tx) => saveCategory(tx, tenantId, null, { name: 'Thời trang' }, owner));
    await expect(run((tx) => saveCategory(tx, tenantId, null, { name: 'thời trang' }, owner))).rejects.toThrow(/Đã có/);
    const p = await run((tx) => createProduct(tx, tenantId, { sku: `VAY-${suffix}`, name: 'Váy', priceVnd: 1, categoryId: cat.id }, owner));
    await expect(run((tx) => deleteCategory(tx, tenantId, cat.id, owner))).rejects.toThrow(/còn sản phẩm/);
    expect((await run((tx) => listCategories(tx))).find((c) => c.id === cat.id)?.product_count).toBe(1);
    await run((tx) => updateProduct(tx, tenantId, p.id, { categoryId: null }, owner));
    await run((tx) => deleteCategory(tx, tenantId, cat.id, owner));
  });

  it('nhập Excel: kiểm tra trước không ghi; tạo theo SKU mới, cập nhật SKU có sẵn, dòng lỗi bỏ qua, danh mục mới được tạo', async () => {
    await run((tx) => createProduct(tx, tenantId, { sku: `XL-OLD-${suffix}`, name: 'Cũ', priceVnd: 10_000 }, owner));
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Sản phẩm');
    ws.addRow(['Mã SKU', 'Tên sản phẩm', 'Danh mục', 'Đơn vị', 'Giá bán', 'Giá vốn', 'Thuế VAT (%)', 'Quản tồn', 'Tồn đầu']);
    ws.addRow([`XL-NEW-${suffix}`, 'Mới nhập', 'Phụ kiện', 'hộp', 55_000, 30_000, 10, 'Có', 7]);
    ws.addRow([`XL-OLD-${suffix}`, 'Cũ đổi tên', '', '', 12_000, '', '', '', '']);
    ws.addRow([`XL-BAD-${suffix}`, 'Lỗi VAT', '', '', 1000, '', 7, '', '']);
    ws.addRow(['', 'Thiếu SKU', '', '', 1000]);
    const file = Buffer.from(await wb.xlsx.writeBuffer());
    const dry = await run((tx) => importProducts(tx, tenantId, file, owner, { dryRun: true }));
    expect(dry).toMatchObject({ total: 4, created: 1, updated: 1, errors: 2 });
    expect((await run((tx) => pickProducts(tx, { query: `XL-NEW-${suffix}` }))).length).toBe(0);
    const done = await run((tx) => importProducts(tx, tenantId, file, owner, { dryRun: false, branchId: mainBranch }));
    expect(done).toMatchObject({ created: 1, updated: 1, errors: 2 });
    const [created] = await run((tx) => pickProducts(tx, { query: `XL-NEW-${suffix}` }));
    expect(created).toMatchObject({ name: 'Mới nhập', unit: 'hộp', priceVnd: 55_000, vatRate: 10, stock: 7 });
    const [old] = await run((tx) => pickProducts(tx, { query: `XL-OLD-${suffix}` }));
    expect(old).toMatchObject({ name: 'Cũ đổi tên', priceVnd: 12_000 });
    expect((await run((tx) => listCategories(tx))).map((c) => c.name)).toContain('Phụ kiện');
  });
});
