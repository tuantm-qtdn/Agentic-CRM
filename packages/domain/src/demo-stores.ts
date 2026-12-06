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
      if (await tx.selectFrom('tenants').select('id').where('slug', '=', s.slug).executeTakeFirst()) return null;
      return signupTenant(tx, { name: s.name, ownerEmail, ownerName: 'Chủ shop', industry: s.industry }, { type: 'system', id: 'seed-demo' }, { slug: s.slug });
    });
    if (!r?.created || !r.owner) continue;
    const actor = { type: 'user' as const, id: r.owner.id };
    await withTenant(db, r.tenant.id, async (tx) => { await loadSampleData(tx, r.tenant.id, actor); await enableTrialAgents(tx, r.tenant.id, actor); });
    created.push(s.slug);
  }
  return created;
}
