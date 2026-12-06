import ExcelJS from 'exceljs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, migrate, seedDemo, withTenant, DEMO_TENANT_ID, type Db } from '@crm/db';
import type { Actor } from '@crm/contracts';
import {
  addAttachment, coerceCustomValue, contactImportTemplate, createContact, dbFileStore, deleteAttachment, deleteCustomField, exportContacts,
  importContacts, listAttachments, listAuditLogs, ListQuery, readAttachment, saveCustomField, updateContact, type CustomFieldDef,
} from '../src';

const url = process.env.TEST_DATABASE_URL;

describe('chuẩn hóa giá trị trường tùy biến', () => {
  const def = (type: CustomFieldDef['type'], options: string[] = []): CustomFieldDef => ({ id: 'x', entity: 'contact', key: 'k', label: 'Trường', type, options, required: false, position: 0, sensitive: false,
    group: null, help: null, defaultValue: null, min: null, max: null, maxLength: null, requiredAt: [], viewRoles: [], editRoles: [], hidden: false, refEntity: null, formula: null, source: 'tenant' });
  it('nhận ngày dd/mm/yyyy, số kiểu Việt, Có/Không, nhiều lựa chọn', () => {
    expect(coerceCustomValue(def('date'), '05/09/1990')).toBe('1990-09-05');
    expect(coerceCustomValue(def('number'), '1 500,5')).toBe(1500.5);
    expect(coerceCustomValue(def('boolean'), 'Có')).toBe(true);
    expect(coerceCustomValue(def('multiselect', ['S', 'M', 'L']), 'S, L')).toEqual(['S', 'L']);
    expect(coerceCustomValue(def('text'), '')).toBeUndefined();
    expect(() => coerceCustomValue(def('select', ['A']), 'B')).toThrow('chỉ nhận một trong');
    expect(() => coerceCustomValue(def('number'), 'abc')).toThrow('phải là số');
  });
});

describe.skipIf(!url)('công cụ dữ liệu K3 (cần TEST_DATABASE_URL)', () => {
  let db: Db;
  let owner: Actor;
  const t = DEMO_TENANT_ID;
  const run = <T>(fn: Parameters<typeof withTenant<T>>[2]) => withTenant(db, t, fn);
  const sfx = Date.now().toString(36);
  const fieldIds: string[] = [];

  beforeAll(async () => {
    db = createDb({ connectionString: url, max: 3 });
    await migrate(db);
    await seedDemo(db);
    const u = await run((tx) => tx.selectFrom('users').select('id').where('email', '=', 'chu@shop-demo.vn').executeTakeFirstOrThrow());
    owner = { type: 'user', id: u.id };
    fieldIds.push((await run((tx) => saveCustomField(tx, t, { entity: 'contact', key: `size_${sfx}`, label: `Size ${sfx}`, type: 'select', options: ['S', 'M', 'L'] }, owner))).id);
  });
  afterAll(async () => {
    for (const id of fieldIds) await run((tx) => deleteCustomField(tx, t, id, owner));
    await db?.destroy();
  });

  it('trường tùy biến: kiểm giá trị, từ chối khóa lạ, sửa thì ghi nhật ký trước/sau', async () => {
    const c = await run((tx) => createContact(tx, t, { fullName: `Khách K3 ${sfx}`, custom: { [`size_${sfx}`]: 'M' } }, owner));
    expect(c.custom).toEqual({ [`size_${sfx}`]: 'M' });
    await expect(run((tx) => createContact(tx, t, { fullName: 'X', custom: { khong_co: 1 } }, owner))).rejects.toThrow('chưa được khai báo');
    await expect(run((tx) => createContact(tx, t, { fullName: 'X', custom: { [`size_${sfx}`]: 'XXL' } }, owner))).rejects.toThrow('chỉ nhận một trong');
    await run((tx) => updateContact(tx, t, c.id, { custom: { [`size_${sfx}`]: 'L' } }, owner));
    const logs = await run((tx) => listAuditLogs(tx, ListQuery.parse({}), { entityId: c.id }));
    expect(logs.items.map((l) => l.action)).toEqual(['contact.update', 'contact.create']);
    expect(logs.items[0]).toMatchObject({ actor_name: 'Chủ shop', before: { custom: { [`size_${sfx}`]: 'M' } }, after: { custom: { [`size_${sfx}`]: 'L' } } });
  });

  it('trường bắt buộc chặn nhân viên tạo thiếu, không chặn khách tự nhắn tới', async () => {
    fieldIds.push((await run((tx) => saveCustomField(tx, t, { entity: 'contact', key: `bat_buoc_${sfx}`, label: 'Bắt buộc', type: 'text', required: true }, owner))).id);
    await expect(run((tx) => createContact(tx, t, { fullName: 'Thiếu' }, owner))).rejects.toThrow('Thiếu trường bắt buộc');
    await expect(run((tx) => createContact(tx, t, { fullName: 'Khách Zalo' }, { type: 'system', id: 'zalo' }))).resolves.toBeTruthy();
    await run((tx) => deleteCustomField(tx, t, fieldIds.pop()!, owner));
  });

  it('nhập Excel: kiểm tra trước không ghi, nhận ra khách trùng SĐT, dòng lỗi bị bỏ qua', async () => {
    const tpl = new ExcelJS.Workbook();
    await tpl.xlsx.load((await run((tx) => contactImportTemplate(tx))) as any);
    const ws = tpl.worksheets[0]!;
    const headers = (ws.getRow(1).values as unknown[]).slice(1);
    expect(headers).toContain(`Size ${sfx}`);
    const phone = `09${String(Date.now()).slice(-8)}`;
    const row = (v: Record<string, unknown>) => headers.map((h) => v[h as string] ?? null);
    ws.addRow(row({ 'Họ tên': 'Nhập Một', 'Số điện thoại': phone, [`Size ${sfx}`]: 'S' }));
    ws.addRow(row({ 'Họ tên': 'Nhập Một sửa tên', 'Số điện thoại': phone }));
    ws.addRow(row({ 'Họ tên': '', 'Số điện thoại': '0900000000' }));
    ws.addRow(row({ 'Họ tên': 'Sai size', [`Size ${sfx}`]: 'XXL' }));
    const file = Buffer.from(await tpl.xlsx.writeBuffer());

    const dry = await run((tx) => importContacts(tx, t, file, owner, { dryRun: true }));
    expect(dry).toMatchObject({ total: 4, created: 1, updated: 1, errors: 2, dryRun: true });
    expect(await run((tx) => tx.selectFrom('contacts').select('id').where('phone', '=', phone).execute())).toHaveLength(0);

    const done = await run((tx) => importContacts(tx, t, file, owner, { dryRun: false }));
    expect(done).toMatchObject({ created: 1, updated: 1, errors: 2 });
    const saved = await run((tx) => tx.selectFrom('contacts').selectAll().where('phone', '=', phone).execute());
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ full_name: 'Nhập Một sửa tên', custom: { [`size_${sfx}`]: 'S' } });
    await expect(run((tx) => importContacts(tx, t, Buffer.from('khong phai excel'), owner, { dryRun: true }))).rejects.toThrow('Không đọc được tệp');
  });

  it('xuất Excel đúng bộ lọc, có cột trường tùy biến', async () => {
    const r = await run((tx) => exportContacts(tx, ListQuery.parse({ q: `Khách K3 ${sfx}` }), {}));
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(r.buffer as any);
    const ws = wb.worksheets[0]!;
    expect(r.rows).toBe(1);
    const headers = (ws.getRow(1).values as unknown[]).slice(1);
    expect(ws.getRow(2).getCell(headers.indexOf(`Size ${sfx}`) + 1).value).toBe('L');
  });

  it('đính kèm: chặn loại tệp nguy hiểm, lưu/đọc/xóa mềm', async () => {
    const c = await run((tx) => createContact(tx, t, { fullName: `Khách tệp ${sfx}` }, owner));
    const opts = { store: dbFileStore, maxBytes: 1024 };
    await expect(run((tx) => addAttachment(tx, t, { entity: 'contact', entityId: c.id, fileName: 'a.exe', data: Buffer.from('MZ') }, owner, opts))).rejects.toThrow('Không nhận tệp .exe');
    await expect(run((tx) => addAttachment(tx, t, { entity: 'contact', entityId: c.id, fileName: 'a.pdf', data: Buffer.alloc(2048) }, owner, opts))).rejects.toThrow('quá lớn');
    const a = await run((tx) => addAttachment(tx, t, { entity: 'contact', entityId: c.id, fileName: 'Báo giá.pdf', data: Buffer.from('%PDF-1.4') }, owner, opts));
    expect(a).toMatchObject({ file_name: 'Báo giá.pdf', content_type: 'application/pdf', size_bytes: 8 });
    expect((await run((tx) => readAttachment(tx, a.id, dbFileStore))).data.toString()).toBe('%PDF-1.4');
    await run((tx) => deleteAttachment(tx, t, a.id, owner));
    expect(await run((tx) => listAttachments(tx, 'contact', c.id))).toHaveLength(0);
  });
});
