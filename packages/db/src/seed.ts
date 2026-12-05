import type { Db } from './client';
import { sql } from 'kysely';
import { newId, withSystem, withTenant } from './client';

export const DEMO_TENANT_ID = '0193a0b2-7c1e-7000-8000-000000000001';

/** Dữ liệu mẫu cho dev/demo: 1 shop bán lẻ, 1 pipeline, vài sản phẩm và khách. */
export async function seedDemo(db: Db): Promise<string> {
  await withSystem(db, async (tx) => {
    await tx.insertInto('tenants').values({ id: DEMO_TENANT_ID, slug: 'shop-demo', name: 'Shop Demo' })
      .onConflict((oc) => oc.column('id').doNothing()).execute();
  });
  // Lý do mặc định (M3), giống seedSalesReasons của @crm/domain; chỉ thêm khi cửa hàng chưa có lý do nào
  await withTenant(db, DEMO_TENANT_ID, async (tx) => {
    if (await tx.selectFrom('sales_reasons').select('id').executeTakeFirst()) return;
    const rows: [string, string, boolean][] = [
      ['deal_lost', 'Giá cao', false], ['deal_lost', 'Hết hàng hoặc không có mẫu', false], ['deal_lost', 'Chọn đối thủ', false],
      ['deal_lost', 'Không liên lạc được', false], ['deal_lost', 'Chưa có nhu cầu', false], ['deal_lost', 'Khác', true],
      ['lead_disqualified', 'Không liên lạc được', false], ['lead_disqualified', 'Chưa có nhu cầu', false], ['lead_disqualified', 'Sai thông tin hoặc spam', false],
      ['lead_disqualified', 'Ngoài khu vực phục vụ', false], ['lead_disqualified', 'Khác', true],
      ['order_cancelled', 'Khách đổi ý', false], ['order_cancelled', 'Hết hàng', false], ['order_cancelled', 'Không liên lạc được', false],
      ['order_cancelled', 'Sai đơn', false], ['order_cancelled', 'Khách không nhận hàng', false], ['order_cancelled', 'Khác', true],
    ];
    const pos: Record<string, number> = {};
    await tx.insertInto('sales_reasons').values(rows.map(([kind, label, needs_note]) => ({
      tenant_id: DEMO_TENANT_ID, id: newId(), kind: kind as 'deal_lost', label, needs_note, position: (pos[kind] = (pos[kind] ?? -1) + 1),
    }))).execute();
  });
  await withTenant(db, DEMO_TENANT_ID, async (tx) => {
    const existing = await tx.selectFrom('pipelines').select('id').executeTakeFirst();
    if (existing) return;
    const t = DEMO_TENANT_ID;
    const ownerId = newId();
    await tx.insertInto('users').values({ tenant_id: t, id: ownerId, email: 'chu@shop-demo.vn', full_name: 'Chủ shop', role: 'owner', branch_id: null, external_id: null }).execute();
    // Tài khoản toàn cục (migration 007) để chủ shop dùng được nhiều cửa hàng.
    await sql`update users set account_id = crm_ensure_account(email, full_name) where account_id is null and role <> 'agent'`.execute(tx);
    const pipelineId = newId();
    await tx.insertInto('pipelines').values({ tenant_id: t, id: pipelineId, name: 'Bán hàng' }).execute();
    // Giống pipeline mặc định của @crm/domain (Q5)
    const stages: [string, number, number | null][] = [['Mới', 10, 7], ['Đã tư vấn', 30, 7], ['Đã báo giá', 50, 10], ['Đàm phán', 70, 14], ['Thắng', 100, null], ['Thua', 0, null]];
    await tx.insertInto('pipeline_stages').values(stages.map(([name, probability, rot], i) => ({
      tenant_id: t, id: newId(), pipeline_id: pipelineId, name, position: i, probability, rot_days: rot, is_won: name === 'Thắng', is_lost: name === 'Thua',
    }))).execute();
    // Kho = chi nhánh (M5): tồn đầu nằm ở chi nhánh đầu tiên, có dòng lịch sử "Số dư đầu kỳ"
    let branchId = (await tx.selectFrom('branches').select('id').orderBy('created_at').executeTakeFirst())?.id;
    if (!branchId) { branchId = newId(); await tx.insertInto('branches').values({ tenant_id: t, id: branchId, name: 'Cửa hàng chính' }).execute(); }
    const catId = newId();
    await tx.insertInto('product_categories').values({ tenant_id: t, id: catId, name: 'Chăm sóc da', position: 0 }).execute();
    const products: [string, string, number, number, number][] = [
      ['SRM-01', 'Sữa rửa mặt dịu nhẹ 150ml', 189000, 120, 95000], ['KCN-02', 'Kem chống nắng SPF50 50ml', 265000, 80, 140000], ['TONER-03', 'Nước hoa hồng 200ml', 159000, 0, 70000],
    ];
    for (const [sku, name, price, stock, cost] of products) {
      const id = newId();
      await tx.insertInto('products').values({ tenant_id: t, id, sku, name, price_vnd: price, stock, cost_vnd: cost, unit: 'chai', vat_rate: 8, category_id: catId }).execute();
      if (!stock) continue;
      await tx.insertInto('stock_levels').values({ tenant_id: t, product_id: id, branch_id: branchId, on_hand: stock }).execute();
      await tx.insertInto('stock_movements').values({ tenant_id: t, id: newId(), product_id: id, branch_id: branchId, kind: 'opening', on_hand_delta: stock, on_hand_after: stock, reason: 'Số dư đầu kỳ', actor_type: 'system' }).execute();
    }
    await tx.insertInto('contacts').values([
      { tenant_id: t, id: newId(), full_name: 'Nguyễn Thị Lan', phone: '0901234567', email: null, company_id: null, owner_id: ownerId, branch_id: null, summary: null },
      { tenant_id: t, id: newId(), full_name: 'Trần Văn Minh', phone: '0912345678', email: 'minh@example.vn', company_id: null, owner_id: ownerId, branch_id: null, summary: null },
    ]).execute();
    await tx.insertInto('knowledge_docs').values({
      tenant_id: t, id: newId(), title: 'Chính sách đổi trả',
      content: 'Đổi trả trong 7 ngày nếu sản phẩm còn nguyên tem. Miễn phí giao hàng cho đơn từ 500.000đ.',
    }).execute();
    await tx.insertInto('agent_configs').values(
      ['sales_chat', 'lead_nurture', 'collections', 'copilot', 'support', 'analytics'].map((agent_key) => ({ tenant_id: t, id: newId(), agent_key })),
    ).execute();
  });
  return DEMO_TENANT_ID;
}
