import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, migrate, newId, withSystem, withTenant, type Db } from '@crm/db';
import type { Actor } from '@crm/contracts';
import {
  canEditField, canViewField, coerceCustomValue, convertLeadToDeal, createContact, createDeal, createLead, createProduct, CustomFilter,
  customFieldMeta, deleteCustomField, evalFormula, getDeal, getLead, LeadFilter, listCustomFields, listLeads, listProducts, ListQuery,
  breakdownFields, loadFacts, loadSampleData, runQueryPlan, moveDealStage, parseFormula, ProductFilter, render, reorderCustomFields, saveCustomField, setCustomFieldHidden,
  signupTenant, updateCustomValues, updateDeal, updateLead, workflowCatalog, type CustomFieldDef, type DataAccess,
} from '../src';

const base: CustomFieldDef = {
  id: 'x', entity: 'deal', key: 'k', label: 'Trường', type: 'text', options: [], required: false, position: 0, sensitive: false,
  group: null, help: null, defaultValue: null, min: null, max: null, maxLength: null, requiredAt: [], viewRoles: [], editRoles: [],
  hidden: false, refEntity: null, formula: null, source: 'tenant',
};
const def = (p: Partial<CustomFieldDef>): CustomFieldDef => ({ ...base, ...p });

describe('BĐS 1: kiểu trường mới, công thức, quyền theo vai trò', () => {
  it('chuẩn hóa tiền, phần trăm, điện thoại, email, url, giới hạn', () => {
    expect(coerceCustomValue(def({ type: 'money' }), '3.500.000.000')).toBe(3_500_000_000);
    expect(coerceCustomValue(def({ type: 'percent' }), '70,5')).toBe(70.5);
    expect(() => coerceCustomValue(def({ type: 'percent', max: 100 }), 150)).toThrow();
    expect(coerceCustomValue(def({ type: 'phone' }), '0901 234 567')).toMatch(/0901\s?234\s?567|0901234567/);
    expect(() => coerceCustomValue(def({ type: 'email' }), 'khong-phai-email')).toThrow();
    expect(() => coerceCustomValue(def({ type: 'url' }), 'abc')).toThrow();
    expect(() => coerceCustomValue(def({ type: 'number', min: 1, max: 5 }), 7)).toThrow();
    expect(() => coerceCustomValue(def({ type: 'text', maxLength: 12 }), '0123456789012')).toThrow();
  });

  it('công thức: + − × ÷, ngoặc; thiếu giá trị hoặc chia 0 thì để trống', () => {
    const f = parseFormula('so_tien_vay / (so_tien_vay + von) * 100');
    expect(evalFormula(f, { so_tien_vay: 1_400_000_000, von: 600_000_000 })).toBe(70);
    expect(evalFormula(f, { so_tien_vay: 1 })).toBeUndefined();
    expect(evalFormula(parseFormula('a / b'), { a: 1, b: 0 })).toBeUndefined();
    expect(() => parseFormula('a + * b')).toThrow(/Công thức/);
  });

  it('chủ luôn xem/sửa; vai trò ngoài danh sách bị ẩn; nhạy cảm cần quyền; agent không thấy trường giới hạn', () => {
    const f = def({ viewRoles: ['accountant'], editRoles: ['accountant'] });
    expect(canViewField(f, { role: 'owner' })).toBe(true);
    expect(canViewField(f, { role: 'sales' })).toBe(false);
    expect(canEditField(f, { role: 'accountant' })).toBe(true);
    expect(canViewField(f, undefined)).toBe(false);
    expect(canViewField(def({ sensitive: true }), { role: 'sales' })).toBe(false);
    expect(canViewField(def({ sensitive: true }), { role: 'sales', sensitive: true })).toBe(true);
    expect(canEditField(def({ type: 'formula', formula: 'a' }), { role: 'owner' })).toBe(false);
  });
});

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)('BĐS 1: trường tùy chỉnh mọi đối tượng, gói bất động sản (cần TEST_DATABASE_URL)', () => {
  let db: Db;
  let t: string;
  let owner: Actor;
  let boss: DataAccess;
  let sale: DataAccess;
  let saleActor: Actor;
  const sfx = Date.now().toString(36);
  const run = <T>(fn: Parameters<typeof withTenant<T>>[2]) => withTenant(db, t, fn);
  const stageId = (name: string) => run(async (tx) => (await tx.selectFrom('pipeline_stages').select('id').where('name', '=', name).executeTakeFirstOrThrow()).id);

  beforeAll(async () => {
    db = createDb({ connectionString: url, max: 3 });
    await migrate(db);
    const r = await withSystem(db, (tx) => signupTenant(tx, { name: `BĐS ${sfx}`, ownerEmail: `chu.${sfx}@bds1.vn`, ownerName: 'Chủ', industry: 'real_estate' }));
    t = r.tenant.id;
    owner = { type: 'user', id: r.owner!.id };
    boss = { scope: 'all', userId: r.owner!.id, sensitive: true, role: 'owner' };
    await run((tx) => loadSampleData(tx, t, owner));
    const s = await run((tx) => tx.selectFrom('users').select('id').where('role', '=', 'sales').where('active', '=', true).executeTakeFirstOrThrow());
    sale = { scope: 'all', userId: s.id, role: 'sales' };
    saleActor = { type: 'user', id: s.id };
  });
  afterAll(async () => { await db?.destroy(); });

  it('gói BĐS tạo trường theo nhóm cho lead, giao dịch, lịch hẹn; bắt buộc từ "Đặt cọc" trỏ đúng giai đoạn', async () => {
    const lead = await run((tx) => listCustomFields(tx, 'lead'));
    expect(lead.map((f) => f.key)).toEqual(expect.arrayContaining(['ngan_sach', 'khu_vuc', 'loai_hinh', 'so_phong_ngu', 'can_quan_tam', 'thu_nhap_thang']));
    expect(lead.every((f) => f.source === 'pack')).toBe(true);
    expect(lead.find((f) => f.key === 'ngan_sach')?.group).toBe('Nhu cầu');
    expect(lead.find((f) => f.key === 'can_quan_tam')).toMatchObject({ type: 'ref', refEntity: 'product' });
    const deal = await run((tx) => listCustomFields(tx, 'deal'));
    const coc = await stageId('Đặt cọc');
    expect(deal.find((f) => f.key === 'cccd_nguoi_mua')).toMatchObject({ sensitive: true, maxLength: 12, requiredAt: [coc] });
    expect(deal.find((f) => f.key === 'ty_le_vay')?.type).toBe('formula');
    expect((await run((tx) => listCustomFields(tx, 'appointment'))).some((f) => f.key === 'khach_danh_gia')).toBe(true);
    const meta = await run((tx) => customFieldMeta(tx));
    expect(meta.entities.map((e: { key: string }) => e.key)).toEqual(expect.arrayContaining(['contact', 'company', 'lead', 'deal', 'order', 'product', 'ticket', 'appointment', 'task']));
  });

  it('lead mẫu có nhu cầu dạng trường (ngân sách, khu vực...), không còn nhồi trong ô ghi chú', async () => {
    const rows = await run((tx) => tx.selectFrom('leads').select(['custom', 'need']).execute());
    const withBudget = rows.filter((r) => typeof (r.custom as Record<string, unknown>).ngan_sach === 'number');
    expect(withBudget.length).toBe(3);
    const l3 = rows.find((r) => (r.custom as Record<string, unknown>).thu_nhap_thang);
    expect(typeof (l3!.custom as Record<string, unknown>).can_quan_tam).toBe('string');
    expect(rows.some((r) => /Ngân sách:/.test(r.need ?? ''))).toBe(false);
  });

  it('lọc danh sách lead theo trường chọn và khoảng số', async () => {
    const all = await run((tx) => listLeads(tx, ListQuery.parse({ pageSize: '100' }), LeadFilter.parse({}), boss));
    const sample = all.items.find((l) => (l.custom as Record<string, unknown>)?.khu_vuc);
    expect(sample).toBeTruthy();
    const area = ((sample!.custom as Record<string, unknown>).khu_vuc as string[])[0]!;
    const byArea = await run((tx) => listLeads(tx, ListQuery.parse({ pageSize: '100' }), LeadFilter.parse({ cf: JSON.stringify({ khu_vuc: [area] }) }), boss));
    expect(byArea.total).toBeGreaterThan(0);
    expect(byArea.items.every((l) => ((l.custom as Record<string, unknown>).khu_vuc as string[]).includes(area))).toBe(true);
    const cheap = await run((tx) => listLeads(tx, ListQuery.parse({ pageSize: '100' }), LeadFilter.parse({ cf: { ngan_sach: { max: 4 } } }), boss));
    expect(cheap.items.every((l) => Number((l.custom as Record<string, unknown>).ngan_sach) <= 4)).toBe(true);
    // Sale không được lọc theo trường nhạy cảm (dò thu nhập qua bộ lọc)
    await expect(run((tx) => listLeads(tx, ListQuery.parse({}), LeadFilter.parse({ cf: { thu_nhap_thang: { min: 1 } } }), sale))).rejects.toThrow();
    expect(() => CustomFilter.parse(JSON.stringify(Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`k${i}`, 'x']))))).toThrow();
  });

  it('trường nhạy cảm (thu nhập) ẩn với sale không có quyền nhạy cảm, chủ thấy; sale gửi giá trị thì bị báo lỗi, ô trống thì bỏ qua', async () => {
    const c = await run((tx) => createContact(tx, t, { fullName: `Anh Minh ${sfx}`, phone: '0912000111' }, owner, { access: boss }));
    const l = await run((tx) => createLead(tx, t, { contactId: c.id, source: 'manual', custom: { ngan_sach: 4, thu_nhap_thang: 80_000_000 } }, owner, boss));
    const seenBySale = await run((tx) => getLead(tx, l.id, sale)) as { custom: Record<string, unknown> };
    expect(seenBySale.custom.ngan_sach).toBe(4);
    expect(seenBySale.custom.thu_nhap_thang).toBeUndefined();
    expect(((await run((tx) => getLead(tx, l.id, boss))) as { custom: Record<string, unknown> }).custom.thu_nhap_thang).toBe(80_000_000);
    await expect(run((tx) => updateLead(tx, t, l.id, { custom: { thu_nhap_thang: 1, ngan_sach: 5.5 } }, saleActor, sale))).rejects.toThrow(/không được xem/);
    await run((tx) => updateLead(tx, t, l.id, { custom: { thu_nhap_thang: null, ngan_sach: 5.5 } }, saleActor, sale));
    const raw = await run((tx) => tx.selectFrom('leads').select('custom').where('id', '=', l.id).executeTakeFirstOrThrow());
    expect(raw.custom).toMatchObject({ thu_nhap_thang: 80_000_000, ngan_sach: 5.5 });
    // Workflow chèn được trường thường, trường nhạy cảm để trống
    const facts = await run((tx) => loadFacts(tx, { id: newId(), workflow_id: newId(), contact_id: c.id, subject_type: 'lead', subject_id: l.id, context: {} }));
    expect(render('Ngân sách {{lead.ngan_sach}}, thu nhập [{{lead.thu_nhap_thang}}]', facts)).toBe('Ngân sách 5,5, thu nhập []');
    const cat = await run((tx) => workflowCatalog(tx));
    expect(cat.variables.some((v: { key: string }) => v.key === 'lead.ngan_sach')).toBe(true);
    expect(cat.variables.some((v: { key: string }) => v.key === 'lead.thu_nhap_thang')).toBe(false);
  });

  it('chuyển lead thành giao dịch chép trường cùng mã (căn quan tâm); sang "Đặt cọc" phải có CCCD và tiền cọc; tỷ lệ vay tự tính', async () => {
    const unit = await run((tx) => tx.selectFrom('products').select('id').where('active', '=', true).executeTakeFirstOrThrow());
    const c = await run((tx) => createContact(tx, t, { fullName: `Chị Lan ${sfx}`, phone: '0912000222' }, owner, { access: boss }));
    const l = await run((tx) => createLead(tx, t, { contactId: c.id, source: 'manual', custom: { can_quan_tam: unit.id, ngan_sach: 3 } }, owner, boss));
    const { deal } = await run((tx) => convertLeadToDeal(tx, t, l.id, { title: `Giao dịch ${sfx}` }, owner, boss));
    const d = await run((tx) => getDeal(tx, deal.id, boss)) as { custom: Record<string, unknown> };
    expect(d.custom.can_quan_tam).toBe(unit.id);

    const coc = await stageId('Đặt cọc');
    await expect(run((tx) => moveDealStage(tx, t, deal.id, { stageId: coc }, owner, { access: boss }))).rejects.toThrow(/CCCD|cọc/i);
    await expect(run((tx) => updateDeal(tx, t, deal.id, { custom: { cccd_nguoi_mua: '0791234567890' } }, owner, boss))).rejects.toThrow();
    await run((tx) => updateDeal(tx, t, deal.id, { custom: { cccd_nguoi_mua: '079123456789', tien_coc: 200_000_000, so_tien_vay: 1_400_000_000, tien_coc_va_von_tu_co: 600_000_000 } }, owner, boss));
    await run((tx) => moveDealStage(tx, t, deal.id, { stageId: coc }, owner, { access: boss }));
    const after = await run((tx) => getDeal(tx, deal.id, boss)) as { custom: Record<string, unknown> };
    expect(after.custom.ty_le_vay).toBe(70);
    // Sale không thấy CCCD; bộ dữ liệu cho AI cũng không có
    expect(((await run((tx) => getDeal(tx, deal.id, sale))) as { custom: Record<string, unknown> }).custom.cccd_nguoi_mua).toBeUndefined();
  });

  it('quản trị trường: chặn đổi kiểu, giới hạn sửa theo vai trò, xóa trường có dữ liệu thì ẩn, không ẩn trường đang dùng trong công thức', async () => {
    const f = await run((tx) => saveCustomField(tx, t, { entity: 'lead', key: `duyet_${sfx}`, label: 'Quản lý duyệt', type: 'boolean', editRoles: ['manager'] }, owner));
    await expect(run((tx) => saveCustomField(tx, t, { entity: 'lead', key: `duyet_${sfx}`, label: 'Quản lý duyệt', type: 'text' }, owner))).rejects.toThrow(/tạo trường mới/);
    const lead = await run((tx) => tx.selectFrom('leads').select('id').executeTakeFirstOrThrow());
    await expect(run((tx) => updateLead(tx, t, lead.id, { custom: { [`duyet_${sfx}`]: true } }, saleActor, sale))).rejects.toThrow();
    await run((tx) => updateLead(tx, t, lead.id, { custom: { [`duyet_${sfx}`]: true } }, owner, boss));
    expect(await run((tx) => deleteCustomField(tx, t, f.id, owner))).toEqual({ mode: 'hidden' });
    expect((await run((tx) => listCustomFields(tx, 'lead'))).some((x) => x.id === f.id)).toBe(false);
    expect((await run((tx) => listCustomFields(tx, 'lead', { includeHidden: true }))).find((x) => x.id === f.id)?.hidden).toBe(true);

    const vay = (await run((tx) => listCustomFields(tx, 'deal'))).find((x) => x.key === 'so_tien_vay')!;
    await expect(run((tx) => setCustomFieldHidden(tx, t, vay.id, true, owner))).rejects.toThrow(/công thức/);

    // Kéo thả: đổi thứ tự và nhóm
    const defs = await run((tx) => listCustomFields(tx, 'appointment'));
    const reversed = [...defs].reverse().map((x, i) => ({ id: x.id, group: i === 0 ? 'Đầu tiên' : x.group }));
    await run((tx) => reorderCustomFields(tx, t, { entity: 'appointment', items: reversed }, owner));
    const after = await run((tx) => listCustomFields(tx, 'appointment'));
    expect(after.map((x) => x.id)).toEqual(reversed.map((x) => x.id));
    expect(after[0]!.group).toBe('Đầu tiên');
  });

  it('sản phẩm (căn) có trường tùy chỉnh, lọc được theo trường', async () => {
    await run((tx) => saveCustomField(tx, t, { entity: 'product', key: 'tang', label: 'Tầng', type: 'number', min: 0, max: 100 }, owner));
    const p = await run((tx) => createProduct(tx, t, { sku: `CAN-${sfx}`, name: `Căn thử ${sfx}`, priceVnd: 3_000_000_000, trackStock: false, custom: { tang: 18 } }, owner, { access: boss }));
    const found = await run((tx) => listProducts(tx, ListQuery.parse({}), ProductFilter.parse({ cf: { tang: { min: 15, max: 20 } } }), { access: boss }));
    expect(found.items.map((x) => x.id)).toContain(p.id);
    await expect(run((tx) => createProduct(tx, t, { sku: `CAN2-${sfx}`, name: 'Căn sai', priceVnd: 1, trackStock: false, custom: { tang: 300 } }, owner, { access: boss }))).rejects.toThrow();
  });

  it('giới hạn mỗi đối tượng ~100 trường', async () => {
    const n = (await run((tx) => listCustomFields(tx, 'task', { includeHidden: true }))).length;
    await run(async (tx) => {
      for (let i = n; i < 100; i++) await saveCustomField(tx, t, { entity: 'task', key: `f${i}`, label: `Trường ${i}`, type: 'text' }, owner);
    });
    await expect(run((tx) => saveCustomField(tx, t, { entity: 'task', key: 'f_qua', label: 'Quá', type: 'text' }, owner))).rejects.toThrow(/100/);
  });

  it('deal tạo bởi sale qua API vẫn chịu bắt buộc; bản ghi tự động (hệ thống) không bị chặn', async () => {
    const c = await run((tx) => tx.selectFrom('contacts').select('id').executeTakeFirstOrThrow());
    const pipelineId = (await run((tx) => tx.selectFrom('pipelines').select('id').executeTakeFirstOrThrow())).id;
    await run((tx) => saveCustomField(tx, t, { entity: 'deal', key: `bat_buoc_${sfx}`, label: 'Bắt buộc thử', type: 'text', required: true }, owner));
    await expect(run((tx) => createDeal(tx, t, { title: 'Thiếu', contactId: c.id, pipelineId }, saleActor, { access: sale }))).rejects.toThrow(/Bắt buộc thử/);
    const ok = await run((tx) => createDeal(tx, t, { title: 'Hệ thống', contactId: c.id, pipelineId }, { type: 'system', id: 'test' }));
    expect(ok.id).toBeTruthy();
    await run((tx) => tx.updateTable('custom_field_defs').set({ required: false }).where('key', '=', `bat_buoc_${sfx}`).execute());
  });

  it('báo cáo: chia lead mới theo trường lựa chọn (loại hình, khu vực nhiều lựa chọn); trường không được xem thì không chia', async () => {
    const fields = await run((tx) => breakdownFields(tx, 'new_leads', sale));
    expect(fields.map((f) => f.key)).toEqual(expect.arrayContaining(['loai_hinh', 'khu_vuc', 'can_vay']));
    const byType = await run((tx) => runQueryPlan(tx, { metric: 'new_leads', period: 'last_90_days', groupBy: 'custom', field: 'loai_hinh' }, boss));
    expect(byType.rows.find((r) => r.label === 'Căn hộ')?.value).toBeGreaterThanOrEqual(3);
    expect(byType.rows.reduce((a, r) => a + r.value, 0)).toBe(byType.total);
    const byArea = await run((tx) => runQueryPlan(tx, { metric: 'new_leads', period: 'last_90_days', groupBy: 'custom', field: 'khu_vuc' }, boss));
    expect(byArea.rows.some((r) => r.label === 'Thủ Đức')).toBe(true);
    expect(byArea.answer).toMatch(/từng nhóm/);
    const loan = await run((tx) => runQueryPlan(tx, { metric: 'new_leads', period: 'last_90_days', groupBy: 'custom', field: 'can_vay' }, boss));
    expect(loan.rows.map((r) => r.label)).toEqual(expect.arrayContaining(['Có']));
    await expect(run((tx) => runQueryPlan(tx, { metric: 'new_leads', period: 'last_90_days', groupBy: 'custom', field: 'ngan_sach' }, boss))).rejects.toThrow(/lựa chọn/);
    await expect(run((tx) => runQueryPlan(tx, { metric: 'new_leads', groupBy: 'custom' }, boss))).rejects.toThrow();
  });

  it('trường giao đích danh cho kế toán: sale sửa bị báo lỗi rõ; kế toán không có quyền sửa giao dịch vẫn sửa được trường đó', async () => {
    const deal = await run((tx) => tx.selectFrom('deals').select(['id']).where('status', '=', 'open').executeTakeFirstOrThrow());
    await run((tx) => saveCustomField(tx, t, { entity: 'deal', key: `phi_${sfx}`, label: 'Phí môi giới', type: 'money', editRoles: ['accountant'] }, owner));
    await run((tx) => saveCustomField(tx, t, { entity: 'deal', key: `kin_${sfx}`, label: 'Ghi chú kín', type: 'text', viewRoles: ['accountant'] }, owner));
    // Sale gửi giá trị vào trường chỉ được xem: báo lỗi, không im lặng bỏ
    await expect(run((tx) => updateDeal(tx, t, deal.id, { custom: { [`phi_${sfx}`]: 1_000_000 } }, saleActor, sale))).rejects.toThrow(/không được sửa/);
    // Sale gửi giá trị vào trường không được xem: cũng báo lỗi; gửi ô trống thì bỏ qua
    await expect(run((tx) => updateDeal(tx, t, deal.id, { custom: { [`kin_${sfx}`]: 'x' } }, saleActor, sale))).rejects.toThrow(/không được xem/);
    await run((tx) => updateDeal(tx, t, deal.id, { custom: { [`kin_${sfx}`]: '' } }, saleActor, sale));

    const acc = await run((tx) => tx.selectFrom('users').select('id').where('role', '=', 'accountant').executeTakeFirst());
    const accountant: DataAccess = { scope: 'all', userId: acc?.id ?? owner.id, role: 'accountant' };
    const accActor: Actor = { type: 'user', id: accountant.userId };
    const r = await run((tx) => updateCustomValues(tx, t, 'deal', deal.id, { custom: { [`phi_${sfx}`]: 1_500_000 } }, accActor, accountant, { entityWrite: false })) as { custom: Record<string, unknown> };
    expect(r.custom[`phi_${sfx}`]).toBe(1_500_000);
    // Không có quyền sửa giao dịch thì không sửa được trường không giao đích danh
    await expect(run((tx) => updateCustomValues(tx, t, 'deal', deal.id, { custom: { ma_can: 'X-01' } }, accActor, accountant, { entityWrite: false }))).rejects.toThrow(/đích danh/);
    const audit = await run((tx) => tx.selectFrom('audit_logs').select('action').where('entity_id', '=', deal.id).where('action', '=', 'deal.custom_update').execute());
    expect(audit.length).toBe(1);
  });
});
