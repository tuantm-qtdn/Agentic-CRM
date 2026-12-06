import type { Db } from '@crm/db';
import { withSystem, withTenant } from '@crm/db';
import { loadSampleData } from './sample-data';
import { enableTrialAgents, signupTenant } from './tenants';

/** Cửa hàng demo theo ngành, mã (slug) cố định để đăng nhập thử. Chủ chung tài khoản với shop-demo. */
export const DEMO_STORES = [
  { slug: 'demo-ban-le', name: 'Demo Bán lẻ', industry: 'retail' },
  { slug: 'demo-spa', name: 'Demo Spa', industry: 'spa' },
  { slug: 'demo-bds', name: 'Demo Bất động sản', industry: 'real_estate' },
  { slug: 'demo-noi-that', name: 'Demo Nội thất', industry: 'furniture' },
  { slug: 'demo-phong-kham', name: 'Demo Phòng khám', industry: 'clinic' },
] as const;

export const DEMO_OWNER_EMAIL = 'chu@shop-demo.vn';

/**
 * Nạp các cửa hàng demo (chạy khi SEED_DEMO=true). Idempotent: cửa hàng đã có mã thì bỏ qua, không đụng dữ liệu cũ.
 * Mỗi cửa hàng tạo giống đăng ký kèm dữ liệu mẫu: gói ngành, nhân viên mẫu, bật Trợ lý nhân viên và Hỏi đáp số liệu ở mức nháp.
 */
export async function seedDemoStores(db: Db, ownerEmail: string = DEMO_OWNER_EMAIL): Promise<string[]> {
  const created: string[] = [];
  for (const s of DEMO_STORES) {
    const r = await withSystem(db, async (tx) => {
      const existing = await tx.selectFrom('tenants').select('id').where('slug', '=', s.slug).executeTakeFirst();
      if (existing) {
        // Đã có cửa hàng: chỉ nạp mẫu nếu lần trước chưa nạp xong (chưa có khách nào); có dữ liệu thì không đụng
        if (await tx.selectFrom('contacts').select('id').where('tenant_id', '=', existing.id).executeTakeFirst()) return null;
        const owner = await tx.selectFrom('users').select('id').where('tenant_id', '=', existing.id).where('role', '=', 'owner').orderBy('created_at').executeTakeFirst();
        return owner ? { tenantId: existing.id, ownerId: owner.id } : null;
      }
      const c = await signupTenant(tx, { name: s.name, ownerEmail, ownerName: 'Chủ shop', industry: s.industry }, { type: 'system', id: 'seed-demo' }, { slug: s.slug });
      return c.owner ? { tenantId: c.tenant.id, ownerId: c.owner.id } : null;
    });
    if (!r) continue;
    const actor = { type: 'user' as const, id: r.ownerId };
    // Nạp mẫu trong một transaction: bị ngắt giữa chừng thì rollback, lần khởi động sau nạp lại
    await withTenant(db, r.tenantId, async (tx) => { await loadSampleData(tx, r.tenantId, actor); await enableTrialAgents(tx, r.tenantId, actor); });
    created.push(s.slug);
  }
  return created;
}
