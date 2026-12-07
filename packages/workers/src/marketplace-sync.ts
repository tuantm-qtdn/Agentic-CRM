import { Topics, type EventEnvelope } from '@crm/contracts';
import { withSystem, withTenant, type Db, type Tx } from '@crm/db';
import { markShopError, markShopSynced, receiveMarketplaceOrder, upsertMarketplaceItems } from '@crm/domain';
import { createDefaultRegistry, marketplacePlatformContext, openSecrets, sealSecrets, type AdapterContext, type CommerceProvider, type IntegrationRegistry } from '@crm/integrations';
import { processOnce } from '@crm/kafka';
import type { Logger } from '@crm/observability';
import { z } from 'zod';
import { integrationContext } from './adapters';
import type { WorkerDeps } from './deps';

const GROUP = 'worker-marketplace';
const Data = z.object({ shopId: z.string().uuid(), orderIds: z.array(z.string()).min(1).max(100) });
const ACTOR = { type: 'integration' as const, id: 'marketplace' };

/** Token của shop sàn mã hoá với AAD riêng từng shop: không chép được sang shop khác */
export const shopSecretAad = (tenantId: string, shopId: string) => `${tenantId}/marketplace/${shopId}`;

/** Adapter + ngữ cảnh cho một shop: cấu hình app đối tác (integration_configs loại commerce) cộng token của shop. */
export async function shopAdapter(tx: Tx, reg: IntegrationRegistry, tenantId: string, shopId: string): Promise<{ adapter: CommerceProvider; ctx: AdapterContext; shop: { id: string; external_shop_id: string; adapter: string } }> {
  const shop = await tx.selectFrom('marketplace_shops').select(['id', 'adapter', 'external_shop_id', 'secret_enc', 'token_expires_at', 'status']).where('id', '=', shopId).forUpdate().executeTakeFirstOrThrow();
  const adapter = reg.get<CommerceProvider>('commerce', shop.adapter);
  if (shop.status === 'disconnected') throw new Error('Shop đã ngắt kết nối');
  const aad = shopSecretAad(tenantId, shop.id);
  let own = shop.secret_enc ? openSecrets(shop.secret_enc, aad) : {};
  const cfg = own.platformAppId ? undefined : await tx.selectFrom('integration_configs').selectAll().where('kind', '=', 'commerce').where('adapter', '=', shop.adapter).executeTakeFirst();
  const base = own.platformAppId ? marketplacePlatformContext(tenantId, shop.adapter)
    : cfg ? integrationContext(tenantId, cfg) : { tenantId, settings: {}, secrets: {} };
  if (!base || (own.platformAppId && base.settings.platformAppId !== own.platformAppId)) throw new Error('Ứng dụng sàn đã thay đổi, cần kết nối lại');
  const expires = shop.token_expires_at ? new Date(shop.token_expires_at).getTime() : null;
  if (expires && expires - Date.now() < 15 * 60_000 && adapter.oauth?.refresh && own.refreshToken) {
    const refreshed = await adapter.oauth.refresh(base, { ...own, shopId: shop.external_shop_id });
    own = { ...own, ...refreshed.secrets };
    await tx.updateTable('marketplace_shops').set({ secret_enc: sealSecrets(own, aad), token_expires_at: refreshed.expiresAt ?? null })
      .where('id', '=', shop.id).execute();
  }
  return { adapter, ctx: { ...base, secrets: { ...base.secrets, ...own } }, shop };
}

/** Webhook sàn chỉ có mã đơn: worker lấy chi tiết từ sàn rồi nhận vào CRM (processOnce chống xử lý lặp). */
export async function startMarketplaceSync(d: WorkerDeps) {
  await d.bus.subscribe(GROUP, [Topics.MarketplaceOrderChanged], (ev) => handleMarketplaceOrderChanged(d, ev));
}

export async function handleMarketplaceOrderChanged(d: Pick<WorkerDeps, 'db' | 'integrations' | 'log'>, ev: EventEnvelope) {
  const { shopId, orderIds } = Data.parse(ev.data);
  await withTenant(d.db, ev.tenantId, (tx) => processOnce(tx, GROUP, ev, async () => {
    const { adapter, ctx, shop } = await shopAdapter(tx, d.integrations, ev.tenantId, shopId);
    try {
      const orders = await adapter.getOrders(ctx, shop.external_shop_id, orderIds);
      for (const o of orders) await receiveMarketplaceOrder(tx, ev.tenantId, shopId, o, ACTOR);
      await markShopSynced(tx, shopId);
    } catch (e) {
      await markShopError(tx, ev.tenantId, shopId, (e as Error).message);
      d.log.warn({ shopId, err: (e as Error).message }, 'không lấy được đơn sàn');
    }
  }));
}

/** Kéo bù đơn đổi trong 1 giờ qua (lỡ webhook) cho một shop; trả số đơn nhận. */
export async function pullShop(db: Db, reg: IntegrationRegistry, tenantId: string, shopId: string, now = new Date()) {
  return withTenant(db, tenantId, async (tx) => {
    const { adapter, ctx, shop } = await shopAdapter(tx, reg, tenantId, shopId);
    try {
      const orders = await adapter.listOrders(ctx, shop.external_shop_id, { updatedFrom: new Date(now.getTime() - 3_600_000).toISOString(), updatedTo: now.toISOString() });
      for (const o of orders) await receiveMarketplaceOrder(tx, tenantId, shopId, o, ACTOR);
      await markShopSynced(tx, shopId);
      return orders.length;
    } catch (e) {
      await markShopError(tx, tenantId, shopId, (e as Error).message);
      return 0;
    }
  });
}

/** Lấy danh sách sản phẩm trên sàn và tự khớp theo SKU */
export async function pullShopProducts(tx: Tx, reg: IntegrationRegistry, tenantId: string, shopId: string) {
  const { adapter, ctx, shop } = await shopAdapter(tx, reg, tenantId, shopId);
  // Giả lập: "sàn" có sẵn các sản phẩm theo SKU trong CRM để thử tự khớp
  if (adapter.id.startsWith('mock')) {
    const products = await tx.selectFrom('products').select(['id', 'sku', 'name']).where('active', '=', true).where('track_stock', '=', true).orderBy('created_at', 'desc').limit(5).execute();
    ctx.settings = { ...ctx.settings, items: products.map((p) => ({ externalItemId: `GL-${p.id}`, externalSku: p.sku, name: `${p.name} (trên sàn)` })) };
  }
  return upsertMarketplaceItems(tx, tenantId, shopId, await adapter.listProducts(ctx, shop.external_shop_id));
}

/** Mỗi 15 phút: kéo bù mọi shop sàn thật đang kết nối (shop giả lập không kéo) */
export async function sweepAllMarketplaces(db: Db, log: Logger, reg: IntegrationRegistry = createDefaultRegistry(), now = new Date()) {
  const shops = await withSystem(db, (tx) => tx.selectFrom('marketplace_shops').select(['tenant_id', 'id']).where('status', '!=', 'disconnected').where('adapter', 'not like', 'mock%').execute());
  let pulled = 0;
  for (const s of shops) {
    try { pulled += await pullShop(db, reg, s.tenant_id, s.id, now); } catch (err) { log.error({ err, shopId: s.id }, 'kéo bù đơn sàn lỗi'); }
  }
  if (pulled) log.info({ pulled, shops: shops.length }, 'đã kéo bù đơn sàn');
  return { pulled };
}
