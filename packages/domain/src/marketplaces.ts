import { createEvent, Topics, type Actor } from '@crm/contracts';
import { newId, sql, type Tx } from '@crm/db';
import { enqueue } from '@crm/kafka';
import { z } from 'zod';
import { audit } from './audit';
import { addIdentity, addTimeline, findOrCreateByIdentity } from './contacts';
import { DomainError, invalid, notFound } from './errors';
import { json } from './json';
import { paginate, type ListQuery } from './list';
import { cancelOrder, completeOrder, confirmOrder, createOrder, shipOrder } from './orders';
import { recordPayment } from './payments';
import { stockForOrder } from './products';
import { createTicket } from './tickets';
import { notifyUsers, usersWithRole } from './workflow-engine';

/**
 * M12b Sàn TMĐT. Đơn sàn về M5 để chung khách, kho, báo cáo; không thay phần mềm quản lý sàn.
 * Giá đơn sàn lấy theo số tiền sàn báo (giá khách đã trả trên sàn): ngoại lệ duy nhất của quy tắc "giá từ DB", ghi rõ nguồn.
 */

export const MARKETPLACE_LABEL: Record<string, string> = { shopee: 'Shopee', tiktok_shop: 'TikTok Shop' };
export const MARKETPLACE_STATUSES = ['pending', 'confirmed', 'shipping', 'completed', 'cancelled', 'returned'] as const;
export type MarketplaceStatus = (typeof MARKETPLACE_STATUSES)[number];

export const MarketplaceOrderInput = z.object({
  externalOrderId: z.string().trim().min(1).max(64),
  status: z.enum(MARKETPLACE_STATUSES),
  buyer: z.object({ externalId: z.string().trim().min(1).max(100), name: z.string().trim().max(200).nullish(), phone: z.string().trim().max(20).nullish() }),
  lines: z.array(z.object({
    externalItemId: z.string().trim().min(1).max(100), externalSku: z.string().trim().max(100).nullish(), name: z.string().trim().min(1).max(300),
    quantity: z.number().positive().max(100_000), unitPriceVnd: z.number().int().min(0),
  })).min(1).max(200),
  totalVnd: z.number().int().min(0), shippingFeeVnd: z.number().int().min(0).default(0),
  platformFeeVnd: z.number().int().nullish(), subsidyVnd: z.number().int().nullish(),
  shipAddress: z.string().trim().max(500).nullish(), placedAt: z.string(), updatedAt: z.string(),
});
export type MarketplaceOrderInput = z.infer<typeof MarketplaceOrderInput>;

// ---------- Shop ----------

export const ShopSettingsInput = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  /** Chi nhánh làm kho sàn (mỗi chi nhánh một kho) */
  branchId: z.string().uuid().nullish(),
  /** Người phụ trách đơn sàn */
  ownerId: z.string().uuid().nullish(),
  /** Đẩy tồn kho lên sàn (D4: mặc định tắt) */
  pushStock: z.boolean().optional(),
});

export async function listShops(tx: Tx) {
  return tx.selectFrom('marketplace_shops as s').leftJoin('branches as b', 'b.id', 's.branch_id').leftJoin('users as u', 'u.id', 's.owner_id')
    .select(['s.id', 's.platform', 's.adapter', 's.external_shop_id', 's.name', 's.branch_id', 's.owner_id', 's.push_stock', 's.status', 's.last_synced_at', 's.last_error', 's.created_at',
      'b.name as branch_name', 'u.full_name as owner_name',
      sql<number>`(select count(*)::int from marketplace_orders mo where mo.shop_id = s.id and mo.needs_matching)`.as('needs_matching'),
      sql<number>`(select count(*)::int from marketplace_orders mo where mo.shop_id = s.id and mo.sync_error is not null)`.as('sync_failed'),
      sql<number>`(select count(*)::int from marketplace_products mp where mp.shop_id = s.id and mp.product_id is null)`.as('unmatched_products')])
    .where('s.status', '!=', 'disconnected').orderBy('s.created_at').execute();
}

/** Kho mặc định cho shop sàn: chi nhánh còn nhiều hàng nhất (hoà thì chi nhánh tạo trước). */
export async function stockiestBranchId(tx: Tx): Promise<string | null> {
  const b = await tx.selectFrom('branches as b').leftJoin('stock_levels as sl', 'sl.branch_id', 'b.id')
    .select(['b.id', sql<number>`coalesce(sum(greatest(sl.on_hand - sl.reserved, 0)), 0)::bigint`.as('free')])
    .groupBy(['b.id', 'b.created_at']).orderBy(sql`2`, 'desc').orderBy('b.created_at').orderBy('b.id').executeTakeFirst();
  return b?.id ?? null;
}

/** Lưu shop sau khi uỷ quyền (OAuth) hoặc bật shop giả lập. Kho mặc định: chi nhánh còn nhiều hàng nhất. */
export async function connectShop(tx: Tx, tenantId: string, p: { platform: 'shopee' | 'tiktok_shop'; adapter: string; externalShopId: string; name: string; secretEnc?: string | null; tokenExpiresAt?: string | null }, actor: Actor) {
  const branch = { id: await stockiestBranchId(tx) };
  const existing = await tx.selectFrom('marketplace_shops').select('id').where('platform', '=', p.platform).where('external_shop_id', '=', p.externalShopId).executeTakeFirst();
  const id = existing?.id ?? newId();
  if (existing) {
    await tx.updateTable('marketplace_shops').set({ adapter: p.adapter, name: p.name, status: 'active', last_error: null, error_count: 0, ...(p.secretEnc !== undefined && { secret_enc: p.secretEnc }), token_expires_at: p.tokenExpiresAt ?? null, updated_at: new Date() })
      .where('id', '=', id).execute();
  } else {
    await tx.insertInto('marketplace_shops').values({
      tenant_id: tenantId, id, platform: p.platform, adapter: p.adapter, external_shop_id: p.externalShopId, name: p.name, branch_id: branch?.id ?? null,
      owner_id: actor.type === 'user' ? actor.id : null, secret_enc: p.secretEnc ?? null, token_expires_at: p.tokenExpiresAt ?? null, last_error: null,
    }).execute();
  }
  await audit(tx, tenantId, actor, 'marketplace.connected', 'marketplace_shop', id, null, { platform: p.platform, adapter: p.adapter, shop: p.externalShopId });
  return getShop(tx, id);
}

export async function getShop(tx: Tx, id: string) {
  const s = await tx.selectFrom('marketplace_shops').selectAll().where('id', '=', id).executeTakeFirst();
  if (!s) throw notFound('shop sàn');
  return s;
}
export async function shopByExternal(tx: Tx, platform: string, externalShopId: string) {
  return tx.selectFrom('marketplace_shops').selectAll().where('platform', '=', platform).where('external_shop_id', '=', externalShopId).where('status', '!=', 'disconnected').executeTakeFirst();
}

export async function updateShop(tx: Tx, tenantId: string, id: string, raw: unknown, actor: Actor) {
  const b = ShopSettingsInput.parse(raw);
  await getShop(tx, id);
  if (b.branchId) await tx.selectFrom('branches').select('id').where('id', '=', b.branchId).executeTakeFirstOrThrow().catch(() => { throw invalid('Chi nhánh không tồn tại'); });
  await tx.updateTable('marketplace_shops').set({
    ...(b.name !== undefined && { name: b.name }), ...(b.branchId !== undefined && { branch_id: b.branchId }), ...(b.ownerId !== undefined && { owner_id: b.ownerId }),
    ...(b.pushStock !== undefined && { push_stock: b.pushStock }), updated_at: new Date(),
  }).where('id', '=', id).execute();
  await audit(tx, tenantId, actor, 'marketplace.updated', 'marketplace_shop', id, null, b);
  return getShop(tx, id);
}

export async function disconnectShop(tx: Tx, tenantId: string, id: string, actor: Actor) {
  await getShop(tx, id);
  await tx.updateTable('marketplace_shops').set({ status: 'disconnected', secret_enc: null, updated_at: new Date() }).where('id', '=', id).execute();
  await audit(tx, tenantId, actor, 'marketplace.disconnected', 'marketplace_shop', id, null, {});
}

/** Ghi lỗi đồng bộ; lỗi lần đầu (hoặc mỗi 3 lần liên tiếp) thì báo chủ cửa hàng */
export async function markShopError(tx: Tx, tenantId: string, id: string, error: string) {
  const s = await tx.updateTable('marketplace_shops').set({ status: 'error', last_error: error.slice(0, 500), error_count: sql`error_count + 1`, updated_at: new Date() })
    .where('id', '=', id).returning(['name', 'platform', 'error_count']).executeTakeFirst();
  if (!s) return;
  if (s.error_count === 1 || s.error_count % 3 === 0) {
    await enqueue(tx, Topics.MarketplaceSyncFailed, createEvent({ type: Topics.MarketplaceSyncFailed, tenantId, data: { shopId: id, platform: s.platform, error: error.slice(0, 500) } }));
    const owners = await tx.selectFrom('users').select('id').where('role', '=', 'owner').where('status', 'not in', ['locked', 'left', 'expired']).execute();
    for (const u of owners) {
      await tx.insertInto('notifications').values({ tenant_id: tenantId, id: newId(), user_id: u.id, title: `Mất kết nối ${MARKETPLACE_LABEL[s.platform]}: ${s.name}`.slice(0, 200), body: error.slice(0, 1000), link: '/marketplaces' }).execute();
    }
  }
}
export async function markShopSynced(tx: Tx, id: string) {
  await tx.updateTable('marketplace_shops').set({ status: 'active', last_error: null, error_count: 0, last_synced_at: new Date(), updated_at: new Date() }).where('id', '=', id).execute();
}

// ---------- Khớp sản phẩm ----------

/** Lưu danh sách sản phẩm sàn; tự khớp theo SKU người bán đặt trên sàn trùng SKU sản phẩm CRM. Khớp tay rồi thì giữ. */
export async function upsertMarketplaceItems(tx: Tx, tenantId: string, shopId: string, items: { externalItemId: string; externalSku?: string | null; name: string }[]) {
  let matched = 0;
  for (const it of items) {
    const p = it.externalSku ? await tx.selectFrom('products').select('id').where(sql`lower(sku)`, '=', it.externalSku.trim().toLowerCase()).executeTakeFirst() : undefined;
    const cur = await tx.selectFrom('marketplace_products').select(['id', 'product_id', 'matched_by']).where('shop_id', '=', shopId).where('external_item_id', '=', it.externalItemId).executeTakeFirst();
    if (cur) {
      const keep = cur.matched_by === 'manual' && cur.product_id;
      await tx.updateTable('marketplace_products').set({ name: it.name.slice(0, 300), external_sku: it.externalSku ?? null, updated_at: new Date(),
        ...(!keep && !cur.product_id && p ? { product_id: p.id, matched_by: 'sku' } : {}) }).where('id', '=', cur.id).execute();
      if (!keep && !cur.product_id && p) matched++;
    } else {
      await tx.insertInto('marketplace_products').values({ tenant_id: tenantId, id: newId(), shop_id: shopId, external_item_id: it.externalItemId, external_sku: it.externalSku ?? null, name: it.name.slice(0, 300), product_id: p?.id ?? null, matched_by: p ? 'sku' : null }).execute();
      if (p) matched++;
    }
  }
  return { total: items.length, matched };
}

export const MatchFilter = z.object({ shopId: z.string().uuid().optional(), unmatched: z.enum(['1', 'true']).optional() });
export async function listMarketplaceItems(tx: Tx, query: ListQuery, f: z.infer<typeof MatchFilter>) {
  let qb = tx.selectFrom('marketplace_products as mp').innerJoin('marketplace_shops as s', 's.id', 'mp.shop_id').leftJoin('products as p', 'p.id', 'mp.product_id')
    .select(['mp.id', 'mp.shop_id', 'mp.external_item_id', 'mp.external_sku', 'mp.name', 'mp.product_id', 'mp.matched_by', 's.name as shop_name', 's.platform', 'p.name as product_name', 'p.sku as product_sku']);
  if (f.shopId) qb = qb.where('mp.shop_id', '=', f.shopId);
  if (f.unmatched) qb = qb.where('mp.product_id', 'is', null);
  if (query.q) { const q = `%${query.q.replace(/[%_\\]/g, '\\$&')}%`; qb = qb.where((eb) => eb.or([eb('mp.name', 'ilike', q), eb('mp.external_sku', 'ilike', q)])); }
  return paginate(qb, query, { name: 'mp.name' }, { defaultSort: 'name:asc', tiebreak: 'mp.id' });
}

/** Chọn tay sản phẩm CRM cho sản phẩm sàn; đơn sàn đang chờ khớp được xử lý lại ngay. */
export async function matchMarketplaceItem(tx: Tx, tenantId: string, id: string, raw: unknown, actor: Actor) {
  const { productId } = z.object({ productId: z.string().uuid().nullable() }).parse(raw);
  const mp = await tx.selectFrom('marketplace_products').select(['id', 'shop_id']).where('id', '=', id).executeTakeFirst();
  if (!mp) throw notFound('sản phẩm sàn');
  if (productId && !(await tx.selectFrom('products').select('id').where('id', '=', productId).executeTakeFirst())) throw notFound('sản phẩm');
  await tx.updateTable('marketplace_products').set({ product_id: productId, matched_by: productId ? 'manual' : null, updated_at: new Date() }).where('id', '=', id).execute();
  const pending = await tx.selectFrom('marketplace_orders').select('id').where('shop_id', '=', mp.shop_id).where('needs_matching', '=', true).execute();
  let resolved = 0;
  for (const o of pending) if ((await processMarketplaceOrder(tx, tenantId, o.id, actor)).orderId) resolved++;
  return { resolved };
}

// ---------- Đơn sàn ----------

const ORDER_TARGET: Record<MarketplaceStatus, 'draft' | 'confirmed' | 'shipping' | 'completed' | 'cancelled'> = {
  pending: 'draft', confirmed: 'confirmed', shipping: 'shipping', completed: 'completed', cancelled: 'cancelled', returned: 'completed',
};
const RANK: Record<string, number> = { draft: 0, confirmed: 1, shipping: 2, completed: 3 };

/**
 * Nhận một đơn sàn (webhook hoặc kéo bù). Idempotent: khoá theo shop + mã đơn sàn, gửi lại cùng đơn không tạo trùng,
 * trạng thái chỉ đi tới (sàn báo lùi thì bỏ qua). Trả mã đơn M5 nếu đã tạo được.
 */
export async function receiveMarketplaceOrder(tx: Tx, tenantId: string, shopId: string, raw: unknown, actor: Actor) {
  const mo = MarketplaceOrderInput.parse(raw);
  const values = {
    status: mo.status, buyer: json(mo.buyer), lines: json(mo.lines), total_vnd: mo.totalVnd, shipping_fee_vnd: mo.shippingFeeVnd, platform_fee_vnd: mo.platformFeeVnd ?? null,
    subsidy_vnd: mo.subsidyVnd ?? null, ship_address: mo.shipAddress ?? null, placed_at: new Date(mo.placedAt), updated_at: new Date(),
  };
  const ins = await tx.insertInto('marketplace_orders').values({ tenant_id: tenantId, id: newId(), shop_id: shopId, external_order_id: mo.externalOrderId, ...values, order_id: null, contact_id: null, note: null })
    .onConflict((oc) => oc.columns(['tenant_id', 'shop_id', 'external_order_id']).doNothing()).returning('id').executeTakeFirst();
  let id = ins?.id;
  let duplicate = false;
  if (!id) {
    const cur = await tx.selectFrom('marketplace_orders').select(['id', 'status', 'updated_at']).where('shop_id', '=', shopId).where('external_order_id', '=', mo.externalOrderId).forUpdate().executeTakeFirstOrThrow();
    id = cur.id;
    duplicate = cur.status === mo.status;
    // Chỉ nhận trạng thái mới hơn (webhook đến lệch thứ tự)
    if (!duplicate && (RANK[ORDER_TARGET[mo.status]] ?? 9) >= (RANK[ORDER_TARGET[cur.status as MarketplaceStatus]] ?? 9) || mo.status === 'cancelled' || mo.status === 'returned') {
      await tx.updateTable('marketplace_orders').set(values).where('id', '=', id).execute();
    }
  }
  const r = await processMarketplaceOrder(tx, tenantId, id, actor);
  return { ...r, duplicate };
}

async function contactFor(tx: Tx, tenantId: string, platform: string, buyer: MarketplaceOrderInput['buyer'], actor: Actor) {
  // Có SĐT thật (sàn không che) thì khớp vào khách sẵn có
  const phone = buyer.phone && /^0\d{9}$/.test(buyer.phone) ? buyer.phone : null;
  const known = await tx.selectFrom('contact_identities').select('contact_id').where('kind', '=', platform).where('value', '=', buyer.externalId).executeTakeFirst();
  if (known) return known.contact_id;
  if (phone) {
    const c = await tx.selectFrom('contacts').select('id').where('phone', '=', phone).where('deleted_at', 'is', null).executeTakeFirst();
    if (c) { await addIdentity(tx, tenantId, c.id, platform, buyer.externalId); return c.id; }
  }
  // Khách sàn mới: không tự có đồng ý nhận tin marketing
  const name = buyer.name?.trim() || `Khách ${MARKETPLACE_LABEL[platform]} …${buyer.externalId.slice(-4)}`;
  return (await findOrCreateByIdentity(tx, tenantId, platform, buyer.externalId, name, actor)).contactId;
}

/** Xử lý đơn sàn đã lưu: khớp sản phẩm, tạo đơn M5, đưa trạng thái đơn tới đúng trạng thái sàn. */
export async function processMarketplaceOrder(tx: Tx, tenantId: string, id: string, actor: Actor): Promise<{ id: string; orderId: string | null; needsMatching: boolean }> {
  const mo = await tx.selectFrom('marketplace_orders').selectAll().where('id', '=', id).forUpdate().executeTakeFirstOrThrow();
  const shop = await tx.selectFrom('marketplace_shops').selectAll().where('id', '=', mo.shop_id).executeTakeFirstOrThrow();
  const label = MARKETPLACE_LABEL[shop.platform] ?? shop.platform;
  const lines = mo.lines as unknown as MarketplaceOrderInput['lines'];
  const buyer = mo.buyer as unknown as MarketplaceOrderInput['buyer'];
  const status = mo.status as MarketplaceStatus;
  let orderId = mo.order_id;

  if (!orderId) {
    if (status === 'cancelled') {
      await tx.updateTable('marketplace_orders').set({ needs_matching: false, note: 'Sàn huỷ trước khi về CRM', updated_at: new Date() }).where('id', '=', id).execute();
      return { id, orderId: null, needsMatching: false };
    }
    // Ghi nhận sản phẩm sàn mới gặp (tự khớp theo SKU), rồi kiểm tra đủ khớp chưa
    await upsertMarketplaceItems(tx, tenantId, shop.id, lines.map((l) => ({ externalItemId: l.externalItemId, externalSku: l.externalSku, name: l.name })));
    const maps = await tx.selectFrom('marketplace_products').select(['external_item_id', 'product_id']).where('shop_id', '=', shop.id).where('external_item_id', 'in', lines.map((l) => l.externalItemId)).execute();
    const pmap = new Map(maps.map((m) => [m.external_item_id, m.product_id]));
    const missing = lines.filter((l) => !pmap.get(l.externalItemId));
    const contactId = mo.contact_id ?? await contactFor(tx, tenantId, shop.platform, buyer, actor);
    if (missing.length) {
      const note = `Cần khớp sản phẩm: ${missing.map((l) => l.name).join(', ')}`.slice(0, 500);
      await tx.updateTable('marketplace_orders').set({ needs_matching: true, contact_id: contactId, note, updated_at: new Date() }).where('id', '=', id).execute();
      return { id, orderId: null, needsMatching: true };
    }
    const fixed = new Map<string, number>();
    for (const l of lines) fixed.set(pmap.get(l.externalItemId)!, l.unitPriceVnd);
    const order = await createOrder(tx, tenantId, {
      contactId, items: lines.map((l) => ({ productId: pmap.get(l.externalItemId)!, quantity: l.quantity })), shippingFeeVnd: Number(mo.shipping_fee_vnd),
      shipAddress: mo.ship_address ?? undefined, recipientName: buyer.name ?? undefined, ownerId: shop.owner_id ?? undefined,
      note: `Đơn ${label} ${mo.external_order_id}. Giá theo số tiền sàn báo${mo.platform_fee_vnd ? `, phí sàn ${Number(mo.platform_fee_vnd).toLocaleString('vi-VN')}đ` : ''}${mo.subsidy_vnd ? `, sàn trợ giá ${Number(mo.subsidy_vnd).toLocaleString('vi-VN')}đ` : ''}`,
    }, actor, { branchId: shop.branch_id, source: shop.platform as 'shopee' | 'tiktok_shop', fixedPrices: fixed, unlimitedDiscount: true });
    orderId = order.id;
    await tx.updateTable('marketplace_orders').set({ order_id: orderId, contact_id: contactId, needs_matching: false, note: null, updated_at: new Date() }).where('id', '=', id).execute();
  }
  await advanceOrder(tx, tenantId, orderId, mo, label, actor);
  return { id, orderId, needsMatching: false };
}

/** Thử cập nhật lại đơn sàn (sau khi nhập thêm hàng, đổi kho sàn...). Trả lỗi còn lại nếu vẫn chưa được. */
export async function retryMarketplaceOrder(tx: Tx, tenantId: string, id: string, actor: Actor) {
  const mo = await tx.selectFrom('marketplace_orders').select('id').where('id', '=', id).executeTakeFirst();
  if (!mo) throw notFound('đơn sàn');
  const r = await processMarketplaceOrder(tx, tenantId, id, actor);
  const after = await tx.selectFrom('marketplace_orders').select('sync_error').where('id', '=', id).executeTakeFirstOrThrow();
  return { ...r, syncError: after.sync_error };
}

type MoRow = { id: string; status: string; external_order_id: string; returned_at: Date | null; shop_id: string; sync_error: string | null };

async function advanceOrder(tx: Tx, tenantId: string, orderId: string, mo: MoRow, label: string, actor: Actor) {
  let failed = false;
  await advanceSteps(tx, tenantId, orderId, mo, label, actor, () => { failed = true; });
  // Cập nhật được hết thì xoá lỗi cũ
  if (!failed && mo.sync_error) await tx.updateTable('marketplace_orders').set({ sync_error: null, sync_failed_at: null, updated_at: new Date() }).where('id', '=', mo.id).execute();
}

/** Ghi lỗi đồng bộ lên đơn sàn; lần đầu lỗi (hoặc lỗi khác lần trước) thì báo người phụ trách shop và chủ cửa hàng. */
async function markSyncError(tx: Tx, tenantId: string, mo: MoRow, orderCode: string, label: string, message: string) {
  const reason = message.slice(0, 500);
  await tx.updateTable('marketplace_orders').set({ sync_error: reason, sync_failed_at: new Date(), updated_at: new Date() }).where('id', '=', mo.id).execute();
  if (mo.sync_error === reason) return;
  mo.sync_error = reason;
  const shop = await tx.selectFrom('marketplace_shops').select('owner_id').where('id', '=', mo.shop_id).executeTakeFirst();
  const to = [...(shop?.owner_id ? [shop.owner_id] : []), ...(await usersWithRole(tx, 'owner'))];
  await notifyUsers(tx, tenantId, to, {
    title: `Đơn ${label} ${mo.external_order_id} (${orderCode}) chưa cập nhật được`,
    body: `Lý do: ${reason}. Xử lý xong (ví dụ nhập thêm hàng, đổi kho sàn) rồi bấm "Thử lại" ở trang Sàn TMĐT.`,
    link: '/marketplaces?tab=orders&syncFailed=1',
  });
}

async function advanceSteps(tx: Tx, tenantId: string, orderId: string, mo: MoRow, label: string, actor: Actor, onFail: () => void) {
  const target = ORDER_TARGET[mo.status as MarketplaceStatus];
  const o = await tx.selectFrom('orders').select(['id', 'code', 'status', 'contact_id', 'branch_id', 'paid_vnd', 'total_vnd']).where('id', '=', orderId).executeTakeFirstOrThrow();
  const step = async (fn: () => Promise<unknown>) => {
    try { await fn(); return true; } catch (e) {
      if (!(e instanceof DomainError)) throw e;
      onFail();
      await addTimeline(tx, tenantId, o.contact_id, 'order.marketplace_sync', `Đơn ${label} ${mo.external_order_id} (${o.code}) chưa cập nhật được: ${e.message}`.slice(0, 500), actor, orderId);
      await markSyncError(tx, tenantId, mo, o.code, label, e.message);
      return false;
    }
  };
  if (target === 'cancelled') {
    if (o.status === 'cancelled' || o.status === 'completed') return;
    const reason = await tx.selectFrom('sales_reasons').select(['id', 'label']).where('kind', '=', 'order_cancelled').orderBy(sql`label = 'Khác'`, 'desc').executeTakeFirst();
    if (reason) await step(() => cancelOrder(tx, tenantId, orderId, { reasonId: reason.id, note: `${label} báo huỷ đơn ${mo.external_order_id}` }, actor));
    return;
  }
  let cur = o.status;
  if (cur === 'cancelled') return;
  if ((RANK[cur] ?? 0) < 1 && RANK[target]! >= 1) { if (!(await step(() => confirmOrder(tx, tenantId, orderId, actor)))) return; cur = 'confirmed'; }
  if (cur === 'confirmed' && RANK[target]! >= 2) { if (!(await step(() => shipOrder(tx, tenantId, orderId, actor)))) return; cur = 'shipping'; }
  if (cur === 'shipping' && target === 'completed') { if (!(await step(() => completeOrder(tx, tenantId, orderId, actor)))) return; cur = 'completed'; }
  // Sàn thu hộ: ghi thanh toán khi đơn hoàn thành (một lần, theo mã đơn sàn)
  if (cur === 'completed' && Number(o.paid_vnd) === 0) {
    const due = Number(o.total_vnd);
    if (due > 0) {
      await step(() => recordPayment(tx, tenantId, orderId, { amountVnd: due, method: 'other', reference: `${label}-${mo.external_order_id}`.slice(0, 100), note: `Sàn thu hộ (${label})` }, actor));
    }
  }
  // Trả hàng: cộng lại kho một lần và mở ticket Trả hàng
  if (mo.status === 'returned' && !mo.returned_at && cur === 'completed') {
    const lines = (await tx.selectFrom('order_items').select(['product_id', 'product_name', 'quantity', 'track_stock']).where('order_id', '=', orderId).execute())
      .map((l) => ({ productId: l.product_id, name: l.product_name ?? '', quantity: Number(l.quantity), trackStock: l.track_stock }));
    if (o.branch_id) await stockForOrder(tx, tenantId, { orderId, orderCode: o.code, branchId: o.branch_id, kind: 'return', lines }, actor);
    await createTicket(tx, tenantId, {
      subject: `Trả hàng đơn ${label} ${mo.external_order_id}`, description: `Sàn báo khách trả hàng đơn ${o.code}. Hàng đã cộng lại kho; xử lý hoàn tiền theo đối soát của sàn.`,
      contactId: o.contact_id, orderId, kind: 'return', channel: 'marketplace', tags: [label],
    }, actor);
    await tx.updateTable('marketplace_orders').set({ returned_at: new Date() }).where('id', '=', mo.id).execute();
  }
}

export const MarketplaceOrderFilter = z.object({
  shopId: z.string().uuid().optional(), needsMatching: z.enum(['1', 'true']).optional(), syncFailed: z.enum(['1', 'true']).optional(), status: z.enum(MARKETPLACE_STATUSES).optional(),
});
export async function listMarketplaceOrders(tx: Tx, query: ListQuery, f: z.infer<typeof MarketplaceOrderFilter>) {
  let qb = tx.selectFrom('marketplace_orders as mo').innerJoin('marketplace_shops as s', 's.id', 'mo.shop_id').leftJoin('orders as o', 'o.id', 'mo.order_id').leftJoin('contacts as c', 'c.id', 'mo.contact_id')
    .select(['mo.id', 'mo.external_order_id', 'mo.status', 'mo.total_vnd', 'mo.needs_matching', 'mo.note', 'mo.sync_error', 'mo.sync_failed_at', 'mo.placed_at', 'mo.order_id', 'mo.lines', 's.name as shop_name', 's.platform', 'o.code as order_code', 'c.full_name as contact_name', 'mo.contact_id']);
  if (f.shopId) qb = qb.where('mo.shop_id', '=', f.shopId);
  if (f.needsMatching) qb = qb.where('mo.needs_matching', '=', true);
  if (f.syncFailed) qb = qb.where('mo.sync_error', 'is not', null);
  if (f.status) qb = qb.where('mo.status', '=', f.status);
  if (query.q) { const q = `%${query.q.replace(/[%_\\]/g, '\\$&')}%`; qb = qb.where((eb) => eb.or([eb('mo.external_order_id', 'ilike', q), eb('o.code', 'ilike', q)])); }
  return paginate(qb, query, { placed_at: 'mo.placed_at', total_vnd: 'mo.total_vnd' }, { defaultSort: 'placed_at:desc', tiebreak: 'mo.id' });
}

export async function marketplaceCounts(tx: Tx) {
  const r = await tx.selectFrom('marketplace_orders')
    .select([sql<number>`count(*) filter (where needs_matching)::int`.as('needs_matching'), sql<number>`count(*) filter (where sync_error is not null)::int`.as('sync_failed')]).executeTakeFirst();
  return { needsMatching: r?.needs_matching ?? 0, syncFailed: r?.sync_failed ?? 0 };
}

/** Đơn giả cho shop giả lập: sản phẩm sàn đã có (hoặc chưa khớp nếu chọn), giá theo giá bán trong CRM làm "giá sàn" */
export async function mockMarketplaceOrder(tx: Tx, shopId: string, opts: { unmatched?: boolean; status?: MarketplaceStatus } = {}): Promise<MarketplaceOrderInput> {
  const shop = await getShop(tx, shopId);
  if (!shop.adapter.startsWith('mock')) throw invalid('Chỉ tạo đơn giả cho shop giả lập');
  const items = await tx.selectFrom('marketplace_products as mp').leftJoin('products as p', 'p.id', 'mp.product_id').select(['mp.external_item_id', 'mp.external_sku', 'mp.name', 'p.price_vnd'])
    .where('mp.shop_id', '=', shopId).where(opts.unmatched ? sql<boolean>`mp.product_id is null` : sql<boolean>`mp.product_id is not null and p.track_stock`).limit(2).execute();
  if (!items.length) throw invalid(opts.unmatched ? 'Không có sản phẩm sàn chưa khớp' : 'Shop chưa có sản phẩm sàn đã khớp: bấm "Lấy sản phẩm sàn" trước');
  const now = new Date().toISOString();
  const lines = items.map((i, k) => ({ externalItemId: i.external_item_id, externalSku: i.external_sku, name: i.name, quantity: k + 1, unitPriceVnd: Math.round(Number(i.price_vnd ?? 199_000) * 0.95 / 1000) * 1000 }));
  const ship = 25_000;
  const code = `${shop.platform === 'shopee' ? 'SP' : 'TT'}${Date.now().toString(36).toUpperCase()}${Math.floor(Math.random() * 1000)}`;
  return {
    externalOrderId: code, status: opts.status ?? 'confirmed', buyer: { externalId: `buyer-${Math.floor(Math.random() * 1e9)}`, name: 'Người mua sàn (giả lập)', phone: null }, lines,
    totalVnd: lines.reduce((s, l) => s + l.quantity * l.unitPriceVnd, 0) + ship, shippingFeeVnd: ship, platformFeeVnd: 12_000, subsidyVnd: null,
    shipAddress: 'Giao qua đơn vị vận chuyển của sàn', placedAt: now, updatedAt: now,
  };
}
