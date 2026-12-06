import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, migrate, withSystem, withTenant, type Db } from '@crm/db';
import type { Actor } from '@crm/contracts';
import {
  applyIndustryPack, createContact, getContact, getIndustryInfo, industryCatalog, INDUSTRY_PACKS, IndustryPack, hiddenCustomKeys, listAuditLogs, listContacts, ListQuery, redactAuditValue,
  searchContacts, signupTenant, toIndustryKey, updateContact, updateTenantSettings, upgradeIndustryPack, WORKFLOW_TEMPLATES,
} from '../src';

describe('Gói ngành: tệp khai báo', () => {
  it('đủ 5 ngành, mỗi gói hợp lệ, trỏ đúng mẫu workflow, đúng một bước thắng và một bước thua', () => {
    expect(industryCatalog().map((c) => c.key)).toEqual(['spa', 'real_estate', 'retail', 'furniture', 'clinic']);
    const tpl = new Set(WORKFLOW_TEMPLATES.map((t) => t.key));
    for (const p of Object.values(INDUSTRY_PACKS)) {
      expect(() => IndustryPack.parse(p)).not.toThrow();
      expect(p.workflowTemplates.every((k) => tpl.has(k))).toBe(true);
      expect(new Set(p.customFields.map((f) => `${f.entity}:${f.key}`)).size).toBe(p.customFields.length);
      expect(new Set(p.cannedResponses.map((c) => c.shortcut)).size).toBe(p.cannedResponses.length);
    }
    // Trường sức khỏe đánh dấu nhạy cảm (Q4); không có trường chẩn đoán, bệnh án
    expect(INDUSTRY_PACKS.clinic.customFields.find((f) => f.key === 'luu_y_y_te')?.sensitive).toBe(true);
    expect(INDUSTRY_PACKS.spa.customFields.find((f) => f.key === 'di_ung')?.sensitive).toBe(true);
    expect(Object.values(INDUSTRY_PACKS).flatMap((p) => p.customFields).some((f) => /chan_doan|benh_an|don_thuoc/.test(f.key))).toBe(false);
  });

  it('mã ngành lạ hoặc chữ tự do của hệ thống cũ về bán lẻ', () => {
    expect(toIndustryKey('spa')).toBe('spa');
    expect(toIndustryKey('Thời trang')).toBe('retail');
    expect(toIndustryKey(null)).toBe('retail');
  });
});

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)('Gói ngành: áp khi tạo cửa hàng (cần TEST_DATABASE_URL)', () => {
  let db: Db;
  const suffix = Date.now().toString(36);
  const sys: Actor = { type: 'system', id: 'test' };
  const signup = (industry: string, tag: string) => withSystem(db, (tx) => signupTenant(tx, { name: `Shop ${tag} ${suffix}`, ownerEmail: `${tag}.${suffix}@pack.vn`, ownerName: 'Chủ', industry }));

  beforeAll(async () => {
    db = createDb({ connectionString: url, max: 3 });
    await migrate(db);
  });
  afterAll(async () => { await db?.destroy(); });

  it('spa: pipeline, lý do, danh mục, trường (có trường nhạy cảm), nhãn, mẫu trả lời, kiến thức mẫu, workflow nháp', async () => {
    const r = await signup('spa', 'spa');
    const t = r.tenant.id;
    const run = <T>(fn: Parameters<typeof withTenant<T>>[2]) => withTenant(db, t, fn);
    const p = INDUSTRY_PACKS.spa;
    const pipes = await run((tx) => tx.selectFrom('pipelines').select(['id', 'name']).execute());
    expect(pipes.map((x) => x.name)).toEqual([p.pipeline.name]);
    const stages = await run((tx) => tx.selectFrom('pipeline_stages').select(['name', 'is_won', 'is_lost', 'rot_days']).orderBy('position').execute());
    expect(stages.map((s) => s.name)).toEqual(p.pipeline.stages.map((s) => s.name));
    expect(stages.filter((s) => s.is_won).map((s) => s.name)).toEqual(['Mua gói']);
    const lost = await run((tx) => tx.selectFrom('sales_reasons').select(['label', 'needs_note']).where('kind', '=', 'deal_lost').orderBy('position').execute());
    expect(lost.map((x) => x.label)).toEqual(p.salesReasons.deal_lost);
    expect(lost.find((x) => x.label === 'Khác')?.needs_note).toBe(true);
    const fields = await run((tx) => tx.selectFrom('custom_field_defs').select(['key', 'sensitive']).execute());
    expect(fields).toHaveLength(p.customFields.length);
    expect(fields.find((f) => f.key === 'di_ung')?.sensitive).toBe(true);
    expect((await run((tx) => tx.selectFrom('product_categories').select('name').execute())).length).toBe(p.productCategories.length);
    expect((await run((tx) => tx.selectFrom('inbox_labels').select('name').execute())).length).toBe(p.conversationLabels.length);
    expect((await run((tx) => tx.selectFrom('canned_responses').select('shortcut').where('scope', '=', 'shared').execute())).length).toBe(p.cannedResponses.length);
    const docs = await run((tx) => tx.selectFrom('knowledge_docs').select(['title', 'is_template']).execute());
    expect(docs.length).toBe(p.knowledgeDocs.length);
    expect(docs.every((d) => d.is_template)).toBe(true);
    const wfs = await run((tx) => tx.selectFrom('workflows').select(['template_key', 'status', 'active_version']).execute());
    expect(wfs.map((w) => w.template_key).sort()).toEqual([...p.workflowTemplates].sort());
    expect(wfs.every((w) => w.active_version === null)).toBe(true);
    const info = await run((tx) => getIndustryInfo(tx, t));
    expect(info).toMatchObject({ industry: 'spa', appliedVersion: p.version, updateAvailable: false, labels: p.labels, ui: { home: 'calendar' } });
    expect((await run((tx) => tx.selectFrom('outbox').select('topic').where('topic', '=', 'iam.tenant.industry_pack_applied.v1').execute())).length).toBe(1);

    // Áp lại không sinh trùng; đang bản mới nhất thì không cho áp bổ sung
    const again = await run((tx) => applyIndustryPack(tx, t, sys));
    expect(Object.values(again.added).every((n) => n === 0)).toBe(true);
    expect((await run((tx) => tx.selectFrom('custom_field_defs').select('key').execute())).length).toBe(p.customFields.length);
    await expect(run((tx) => upgradeIndustryPack(tx, t, sys))).rejects.toThrow(/mới nhất/);

    // Áp bổ sung giữ cấu hình đã sửa: đổi tên một bước, xóa một bước rồi áp lại thì chỉ thêm bước bị thiếu
    await run((tx) => tx.updateTable('pipeline_stages').set({ name: 'Khách hỏi giá' }).where('name', '=', 'Hỏi giá').execute());
    await run((tx) => tx.deleteFrom('pipeline_stages').where('name', '=', 'Đã tư vấn').execute());
    const fill = await run((tx) => applyIndustryPack(tx, t, sys));
    expect(fill.added.stages).toBe(2);
    const after = await run((tx) => tx.selectFrom('pipeline_stages').select(['name', 'is_won', 'is_lost']).orderBy('position').execute());
    expect(after.map((s) => s.name)).toContain('Khách hỏi giá');
    expect(after.slice(-2).map((s) => s.is_won || s.is_lost)).toEqual([true, true]);
  });

  it('không đổi được ngành sau khi đăng ký (Q3); chữ tự do khi đăng ký về bán lẻ', async () => {
    const r = await signup('Thời trang', 'tt');
    const t = r.tenant.id;
    await withTenant(db, t, (tx) => updateTenantSettings(tx, t, { name: 'Đổi tên', industry: 'spa' } as never, { type: 'user', id: r.owner!.id }));
    const row = await withTenant(db, t, (tx) => tx.selectFrom('tenants').select(['industry', 'name']).executeTakeFirstOrThrow());
    expect(row).toEqual({ industry: 'retail', name: 'Đổi tên' });
    // Bán lẻ là gói gốc: giống cấu hình mặc định trước đây
    expect((await withTenant(db, t, (tx) => tx.selectFrom('pipeline_stages').select('id').execute())).length).toBe(6);
  });

  it('phòng khám: quy tắc AI không chẩn đoán vào lời dặn của agent bán hàng', async () => {
    const r = await signup('clinic', 'pk');
    const a = await withTenant(db, r.tenant.id, (tx) => tx.selectFrom('agent_configs').select('persona').where('agent_key', '=', 'sales_chat').executeTakeFirstOrThrow());
    expect(a.persona).toBe(INDUSTRY_PACKS.clinic.privacy!.aiRule);
  });

  it('trường nhạy cảm: ẩn khi không có quyền và với agent, có quyền thì thấy; không có quyền thì không ghi đè được', async () => {
    const r = await signup('spa', 'nc');
    const t = r.tenant.id;
    const run = <T>(fn: Parameters<typeof withTenant<T>>[2]) => withTenant(db, t, fn);
    const owner: Actor = { type: 'user', id: r.owner!.id };
    const c = await run((tx) => createContact(tx, t, { fullName: 'Chị Hoa', phone: '0100000123', custom: { di_ung: 'Dị ứng retinol', loai_da: 'Da dầu' } }, owner));
    const staff = { scope: 'all' as const, userId: r.owner!.id };
    const boss = { ...staff, sensitive: true };

    const hidden = await run((tx) => getContact(tx, c.id, staff)) as { custom: Record<string, unknown>; sensitive_shown: string[] };
    expect(hidden.custom).toEqual({ loai_da: 'Da dầu' });
    expect(hidden.sensitive_shown).toEqual([]);
    const shown = await run((tx) => getContact(tx, c.id, boss)) as { custom: Record<string, unknown>; sensitive_shown: string[] };
    expect(shown.custom).toMatchObject({ di_ung: 'Dị ứng retinol' });
    expect(shown.sensitive_shown).toEqual(['di_ung']);

    // Agent, workflow (không truyền quyền): danh sách và tìm nhanh đều ẩn
    const found = await run((tx) => searchContacts(tx, { query: 'Hoa' }));
    expect((found[0]!.custom as Record<string, unknown>).di_ung).toBeUndefined();
    const page = await run((tx) => listContacts(tx, ListQuery.parse({}), {}, staff));
    expect((page.items[0]!.custom as Record<string, unknown>).di_ung).toBeUndefined();

    // Nhân viên không có quyền gửi giá trị mới: bị bỏ qua, giá trị cũ giữ nguyên
    const updated = await run((tx) => updateContact(tx, t, c.id, { custom: { di_ung: '', loai_da: 'Da khô' } }, owner, staff));
    const raw = await run((tx) => tx.selectFrom('contacts').select('custom').where('id', '=', c.id).executeTakeFirstOrThrow());
    expect(raw.custom).toEqual({ di_ung: 'Dị ứng retinol', loai_da: 'Da khô' });
    // Phản hồi khi sửa cũng không kèm giá trị nhạy cảm cho người không có quyền
    expect(updated.custom).toEqual({ loai_da: 'Da khô' });
    expect((await run((tx) => updateContact(tx, t, c.id, { tags: ['vip'] }, owner, boss))).custom).toMatchObject({ di_ung: 'Dị ứng retinol' });

    // Lịch sử thay đổi (nhật ký thao tác): che giá trị nhạy cảm trừ khi người xem có quyền
    const hiddenLogs = await run((tx) => listAuditLogs(tx, ListQuery.parse({}), { entityId: c.id }));
    expect(JSON.stringify(hiddenLogs.items)).not.toContain('retinol');
    expect(JSON.stringify(hiddenLogs.items)).toContain('Da khô');
    const shownLogs = await run((tx) => listAuditLogs(tx, ListQuery.parse({}), { entityId: c.id }, { hideKeys: [] }));
    const staffKeys = await run((tx) => hiddenCustomKeys(tx, { sensitive: false, role: 'support' }));
    expect(staffKeys).toContain('di_ung');
    expect(JSON.stringify((await run((tx) => listAuditLogs(tx, ListQuery.parse({}), { entityId: c.id }, { hideKeys: staffKeys }))).items)).not.toContain('retinol');
    expect(await run((tx) => hiddenCustomKeys(tx, boss))).not.toContain('di_ung');
    expect(JSON.stringify(shownLogs.items)).toContain('retinol');
  });
});

describe('Che trường nhạy cảm trong nhật ký', () => {
  it('xóa khóa nhạy cảm trong mọi đối tượng custom, kể cả lồng nhau khi gộp khách', () => {
    const v = { kept: { full_name: 'A', custom: { di_ung: 'x', size: 'M' } }, merged: [{ custom: { di_ung: 'y' } }], custom: 'chuỗi giữ nguyên' };
    expect(redactAuditValue(v, ['di_ung'])).toEqual({ kept: { full_name: 'A', custom: { size: 'M' } }, merged: [{ custom: {} }], custom: 'chuỗi giữ nguyên' });
    expect(redactAuditValue(null, ['di_ung'])).toBeNull();
    expect(redactAuditValue(v, [])).toBe(v);
  });
});
