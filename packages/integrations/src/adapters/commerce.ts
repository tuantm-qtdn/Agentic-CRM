import { createHmac, timingSafeEqual } from 'node:crypto';
import type {
  AdapterContext, CommerceProvider, ConfigField, ConnectedAccount, MarketplaceItem, MarketplaceOrder, MarketplaceOrderStatus, MarketplacePlatform, MarketplaceWebhook, OAuthProvider, RawWebhookInput,
} from '../types';

/**
 * Sàn giả lập (M12b): đơn do người dùng bấm "Tạo đơn giả" hoặc test gửi qua webhook /webhooks/commerce/mock-shopee/<tenant>.
 * Body webhook: { shopId, order: MarketplaceOrder } hoặc { shopId, orders: [...] }. Không gọi ra ngoài.
 */
export class MockMarketplace implements CommerceProvider {
  readonly kind = 'commerce' as const;
  readonly id: string;
  readonly displayName: string;
  /** Đơn đã nhận (để kéo bù trả lại được) */
  private readonly orders = new Map<string, MarketplaceOrder[]>();
  constructor(readonly platform: MarketplacePlatform) {
    this.id = platform === 'shopee' ? 'mock-shopee' : 'mock-tiktok-shop';
    this.displayName = platform === 'shopee' ? 'Shopee giả lập' : 'TikTok Shop giả lập';
  }
  verifyWebhook() { return true; }
  parseWebhook(req: RawWebhookInput): MarketplaceWebhook[] {
    const b = req.body as { shopId?: string; order?: MarketplaceOrder; orders?: MarketplaceOrder[] };
    if (!b?.shopId) return [];
    const orders = b.orders ?? (b.order ? [b.order] : []);
    const list = this.orders.get(b.shopId) ?? [];
    for (const o of orders) { const i = list.findIndex((x) => x.externalOrderId === o.externalOrderId); if (i >= 0) list[i] = o; else list.push(o); }
    this.orders.set(b.shopId, list);
    return [{ shopExternalId: b.shopId, orderIds: orders.map((o) => o.externalOrderId), orders }];
  }
  async getOrders(_ctx: AdapterContext, shop: string, ids: string[]) { return (this.orders.get(shop) ?? []).filter((o) => ids.includes(o.externalOrderId)); }
  async listOrders(_ctx: AdapterContext, shop: string, p: { updatedFrom: string; updatedTo: string }) {
    return (this.orders.get(shop) ?? []).filter((o) => o.updatedAt >= p.updatedFrom && o.updatedAt <= p.updatedTo);
  }
  /** Sản phẩm giả lập trên sàn: lấy theo SKU CRM truyền vào settings.items (để tự khớp), thêm một sản phẩm không có trong CRM */
  async listProducts(ctx: AdapterContext): Promise<MarketplaceItem[]> {
    const items = (ctx.settings.items as MarketplaceItem[] | undefined) ?? [];
    return [...items, { externalItemId: 'GL-KHONG-KHOP', externalSku: null, name: 'Combo quà tặng (chỉ có trên sàn)' }];
  }
}

const hmac = (key: string, data: string) => createHmac('sha256', key).update(data).digest('hex');
const safeEq = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const iso = (sec: number) => new Date(sec * 1000).toISOString();

const SHOPEE_STATUS: Record<string, MarketplaceOrderStatus> = {
  UNPAID: 'pending', READY_TO_SHIP: 'confirmed', PROCESSED: 'confirmed', RETRY_SHIP: 'confirmed', SHIPPED: 'shipping', TO_CONFIRM_RECEIVE: 'shipping',
  COMPLETED: 'completed', IN_CANCEL: 'pending', CANCELLED: 'cancelled', TO_RETURN: 'returned',
};

/**
 * Shopee Open Platform v2 (khung, CHƯA CHẠY THẬT): ký request bằng HMAC-SHA256(partner_id + path + timestamp [+ access_token + shop_id], partner_key).
 * Cần app đối tác (Partner ID, Partner Key) và shop thử để đối chiếu lại tên trường, mã lỗi.
 */
export class ShopeeMarketplace implements CommerceProvider {
  readonly kind = 'commerce' as const;
  readonly id = 'shopee';
  readonly platform = 'shopee' as const;
  readonly displayName = 'Shopee';
  readonly configFields: ConfigField[] = [
    { key: 'host', label: 'Máy chủ API', placeholder: 'https://partner.shopeemobile.com' },
    { key: 'partnerId', label: 'Partner ID', required: true },
    { key: 'partnerKey', label: 'Partner Key', secret: true, required: true },
  ];
  private host(ctx: AdapterContext) { return String(ctx.settings.host ?? 'https://partner.shopeemobile.com').replace(/\/$/, ''); }
  private sign(ctx: AdapterContext, path: string, ts: number, token = '', shop = '') {
    const key = ctx.secrets.partnerKey;
    if (!key || !ctx.settings.partnerId) throw new Error('Chưa nhập Partner ID, Partner Key của Shopee');
    return hmac(key, `${ctx.settings.partnerId}${path}${ts}${token}${shop}`);
  }
  private async call<T>(ctx: AdapterContext, path: string, shop: string, query: Record<string, string>, method: 'GET' | 'POST' = 'GET', body?: unknown): Promise<T> {
    const ts = Math.floor(Date.now() / 1000);
    const token = ctx.secrets.accessToken ?? '';
    const q = new URLSearchParams({ partner_id: String(ctx.settings.partnerId), timestamp: String(ts), access_token: token, shop_id: shop, sign: this.sign(ctx, path, ts, token, shop), ...query });
    const f = ctx.fetch ?? fetch;
    const res = await f(`${this.host(ctx)}${path}?${q}`, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(20_000) });
    const j = await res.json() as { error?: string; message?: string; response?: T };
    if (!res.ok || j.error) throw new Error(`Shopee báo lỗi: ${j.message || j.error || res.status}`);
    return j.response as T;
  }
  readonly oauth: OAuthProvider = {
    authorizeUrl: (ctx, p) => {
      const path = '/api/v2/shop/auth_partner';
      const ts = Math.floor(Date.now() / 1000);
      return `${this.host(ctx)}${path}?${new URLSearchParams({ partner_id: String(ctx.settings.partnerId), timestamp: String(ts), sign: this.sign(ctx, path, ts), redirect: `${p.redirectUri}?state=${p.state}` })}`;
    },
    exchange: async (ctx, p): Promise<ConnectedAccount[]> => {
      const path = '/api/v2/auth/token/get';
      const ts = Math.floor(Date.now() / 1000);
      const shop = p.query.shop_id ?? '';
      if (typeof shop !== 'string' || !/^\d+$/.test(shop)) throw new Error('Shopee chưa trả mã shop hợp lệ');
      const f = ctx.fetch ?? fetch;
      const res = await f(`${this.host(ctx)}${path}?${new URLSearchParams({ partner_id: String(ctx.settings.partnerId), timestamp: String(ts), sign: this.sign(ctx, path, ts) })}`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: p.code, shop_id: Number(shop), partner_id: Number(ctx.settings.partnerId) }),
      });
      const j = await res.json() as { access_token?: string; refresh_token?: string; expire_in?: number; message?: string };
      if (!j.access_token) throw new Error(`Shopee không cấp token: ${j.message ?? res.status}`);
      return [{ externalId: shop, name: `Shop ${shop}`, secrets: { accessToken: j.access_token, refreshToken: j.refresh_token ?? '' }, expiresAt: new Date(Date.now() + (j.expire_in ?? 14_400) * 1000).toISOString() }];
    },
    refresh: async (ctx, secrets) => {
      const path = '/api/v2/auth/access_token/get';
      const ts = Math.floor(Date.now() / 1000);
      const query = new URLSearchParams({ partner_id: String(ctx.settings.partnerId), timestamp: String(ts), sign: this.sign(ctx, path, ts) });
      const res = await (ctx.fetch ?? fetch)(`${this.host(ctx)}${path}?${query}`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(15_000),
        body: JSON.stringify({ refresh_token: secrets.refreshToken, shop_id: Number(secrets.shopId), partner_id: Number(ctx.settings.partnerId) }),
      });
      const token = await res.json() as { access_token?: string; refresh_token?: string; expire_in?: number; error?: string };
      if (!res.ok || token.error || !token.access_token) throw new Error('Không gia hạn được quyền Shopee, vui lòng kết nối lại nếu quyền truy cập đã hết');
      return { secrets: { accessToken: token.access_token, refreshToken: token.refresh_token ?? secrets.refreshToken! },
        expiresAt: new Date(Date.now() + (token.expire_in ?? 14_400) * 1000).toISOString() };
    },
  };
  /** Push mechanism: header Authorization = HMAC-SHA256(url + '|' + body, partner_key) */
  verifyWebhook(ctx: AdapterContext, req: RawWebhookInput) {
    const sig = req.headers.authorization ?? '';
    const url = String(ctx.settings.webhookUrl ?? '');
    const key = ctx.secrets.partnerKey;
    return !!key && !!sig && safeEq(sig, hmac(key, `${url}|${req.rawBody ?? ''}`));
  }
  parseWebhook(req: RawWebhookInput): MarketplaceWebhook[] {
    const b = req.body as { shop_id?: number; code?: number; data?: { ordersn?: string } };
    // code 3: đổi trạng thái đơn
    return b?.shop_id && b.data?.ordersn ? [{ shopExternalId: String(b.shop_id), orderIds: [b.data.ordersn] }] : [];
  }
  private map(o: any): MarketplaceOrder {
    return {
      externalOrderId: o.order_sn, status: SHOPEE_STATUS[o.order_status] ?? 'pending',
      buyer: { externalId: String(o.buyer_user_id ?? o.buyer_username ?? o.order_sn), name: o.recipient_address?.name ?? o.buyer_username ?? null, phone: null },
      lines: (o.item_list ?? []).map((i: any) => ({ externalItemId: String(i.model_id ? `${i.item_id}:${i.model_id}` : i.item_id), externalSku: i.model_sku || i.item_sku || null, name: i.item_name, quantity: i.model_quantity_purchased, unitPriceVnd: Math.round(i.model_discounted_price ?? i.model_original_price) })),
      totalVnd: Math.round(o.total_amount ?? 0), shippingFeeVnd: Math.round(o.actual_shipping_fee ?? o.estimated_shipping_fee ?? 0),
      shipAddress: o.recipient_address?.full_address ?? null, placedAt: iso(o.create_time), updatedAt: iso(o.update_time),
    };
  }
  async getOrders(ctx: AdapterContext, shop: string, ids: string[]) {
    const r = await this.call<{ order_list: any[] }>(ctx, '/api/v2/order/get_order_detail', shop, { order_sn_list: ids.join(','), response_optional_fields: 'buyer_user_id,buyer_username,item_list,total_amount,recipient_address,actual_shipping_fee,estimated_shipping_fee' });
    return r.order_list.map((o) => this.map(o));
  }
  async listOrders(ctx: AdapterContext, shop: string, p: { updatedFrom: string; updatedTo: string }) {
    const r = await this.call<{ order_list: { order_sn: string }[] }>(ctx, '/api/v2/order/get_order_list', shop, {
      time_range_field: 'update_time', time_from: String(Math.floor(Date.parse(p.updatedFrom) / 1000)), time_to: String(Math.floor(Date.parse(p.updatedTo) / 1000)), page_size: '100',
    });
    return r.order_list.length ? this.getOrders(ctx, shop, r.order_list.map((o) => o.order_sn)) : [];
  }
  async listProducts(ctx: AdapterContext, shop: string) {
    const r = await this.call<{ item: { item_id: number }[] }>(ctx, '/api/v2/product/get_item_list', shop, { offset: '0', page_size: '100', item_status: 'NORMAL' });
    if (!r.item?.length) return [];
    const d = await this.call<{ item_list: { item_id: number; item_name: string; item_sku?: string }[] }>(ctx, '/api/v2/product/get_item_base_info', shop, { item_id_list: r.item.map((i) => i.item_id).join(',') });
    return d.item_list.map((i) => ({ externalItemId: String(i.item_id), externalSku: i.item_sku || null, name: i.item_name }));
  }
}

const TIKTOK_STATUS: Record<string, MarketplaceOrderStatus> = {
  UNPAID: 'pending', ON_HOLD: 'pending', AWAITING_SHIPMENT: 'confirmed', AWAITING_COLLECTION: 'confirmed', PARTIALLY_SHIPPING: 'shipping', IN_TRANSIT: 'shipping',
  DELIVERED: 'completed', COMPLETED: 'completed', CANCELLED: 'cancelled',
};

/**
 * TikTok Shop Open API 202309 (khung, CHƯA CHẠY THẬT): ký bằng HMAC-SHA256(app_secret + path + tham số sắp xếp + body + app_secret, app_secret).
 * Cần App Key, App Secret ở Partner Center và shop thử.
 */
export class TiktokShopMarketplace implements CommerceProvider {
  readonly kind = 'commerce' as const;
  readonly id = 'tiktok-shop';
  readonly platform = 'tiktok_shop' as const;
  readonly displayName = 'TikTok Shop';
  readonly configFields: ConfigField[] = [
    { key: 'appKey', label: 'App Key', required: true },
    { key: 'appSecret', label: 'App Secret', secret: true, required: true },
  ];
  private sign(secret: string, path: string, q: Record<string, string>, body = '') {
    const base = Object.keys(q).filter((k) => k !== 'sign' && k !== 'access_token').sort().map((k) => `${k}${q[k]}`).join('');
    return hmac(secret, `${secret}${path}${base}${body}${secret}`);
  }
  private async call<T>(ctx: AdapterContext, path: string, shopCipher: string, query: Record<string, string>, body?: unknown): Promise<T> {
    const secret = ctx.secrets.appSecret;
    if (!secret || !ctx.settings.appKey) throw new Error('Chưa nhập App Key, App Secret của TikTok Shop');
    const q: Record<string, string> = { app_key: String(ctx.settings.appKey), timestamp: String(Math.floor(Date.now() / 1000)), ...(shopCipher ? { shop_cipher: ctx.secrets.shopCipher ?? shopCipher } : {}), ...query };
    const b = body ? JSON.stringify(body) : '';
    q.sign = this.sign(secret, path, q, b);
    const f = ctx.fetch ?? fetch;
    const res = await f(`https://open-api.tiktokglobalshop.com${path}?${new URLSearchParams(q)}`, {
      method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', 'x-tts-access-token': ctx.secrets.accessToken ?? '' }, body: b || undefined, signal: AbortSignal.timeout(20_000),
    });
    const j = await res.json() as { code?: number; message?: string; data?: T };
    if (!res.ok || j.code) throw new Error(`TikTok Shop báo lỗi: ${j.message ?? res.status}`);
    return j.data as T;
  }
  readonly oauth: OAuthProvider = {
    authorizeUrl: (ctx, p) => `https://services.tiktokshop.com/open/authorize?${new URLSearchParams({ service_id: String(ctx.settings.serviceId ?? ctx.settings.appKey), state: p.state })}`,
    exchange: async (ctx, p) => {
      const f = ctx.fetch ?? fetch;
      const res = await f(`https://auth.tiktok-shops.com/api/v2/token/get?${new URLSearchParams({ app_key: String(ctx.settings.appKey), app_secret: ctx.secrets.appSecret ?? '', auth_code: p.code, grant_type: 'authorized_code' })}`);
      const j = await res.json() as { data?: { access_token: string; refresh_token: string; access_token_expire_in: number; seller_name?: string; open_id?: string }; message?: string };
      if (!j.data?.access_token) throw new Error(`TikTok Shop không cấp token: ${j.message ?? res.status}`);
      const secrets = { accessToken: j.data.access_token, refreshToken: j.data.refresh_token };
      const { shops } = await this.call<{ shops: { id: string; cipher: string; name: string }[] }>(
        { ...ctx, secrets: { ...ctx.secrets, ...secrets } }, '/authorization/202309/shops', '', {});
      return (shops ?? []).filter((shop) => shop.id && shop.cipher).map((shop) => ({
        externalId: shop.id, name: shop.name || 'TikTok Shop', secrets: { ...secrets, shopCipher: shop.cipher },
        expiresAt: iso(j.data!.access_token_expire_in),
      }));
    },
    refresh: async (ctx, secrets) => {
      const query = new URLSearchParams({ app_key: String(ctx.settings.appKey), app_secret: ctx.secrets.appSecret ?? '',
        refresh_token: secrets.refreshToken ?? '', grant_type: 'refresh_token' });
      const res = await (ctx.fetch ?? fetch)(`https://auth.tiktok-shops.com/api/v2/token/refresh?${query}`, { signal: AbortSignal.timeout(15_000) });
      const token = await res.json() as { code?: number; data?: { access_token?: string; refresh_token?: string; access_token_expire_in: number } };
      if (!res.ok || token.code || !token.data?.access_token) throw new Error('Không gia hạn được quyền TikTok Shop, vui lòng kết nối lại nếu quyền truy cập đã hết');
      return { secrets: { accessToken: token.data.access_token, refreshToken: token.data.refresh_token ?? secrets.refreshToken! },
        expiresAt: iso(token.data.access_token_expire_in) };
    },
  };
  /** Header Authorization = HMAC-SHA256(app_key + body, app_secret) */
  verifyWebhook(ctx: AdapterContext, req: RawWebhookInput) {
    const secret = ctx.secrets.appSecret;
    const sig = req.headers.authorization ?? '';
    return !!secret && !!sig && safeEq(sig, hmac(secret, `${ctx.settings.appKey ?? ''}${req.rawBody ?? ''}`));
  }
  parseWebhook(req: RawWebhookInput): MarketplaceWebhook[] {
    const b = req.body as { shop_id?: string; data?: { order_id?: string } };
    return b?.shop_id && b.data?.order_id ? [{ shopExternalId: b.shop_id, orderIds: [b.data.order_id] }] : [];
  }
  private map(o: any): MarketplaceOrder {
    return {
      externalOrderId: o.id, status: TIKTOK_STATUS[o.status] ?? 'pending',
      buyer: { externalId: String(o.user_id ?? o.id), name: o.recipient_address?.name ?? null, phone: null },
      lines: (o.line_items ?? []).map((l: any) => ({ externalItemId: String(l.sku_id), externalSku: l.seller_sku || null, name: l.product_name, quantity: 1, unitPriceVnd: Math.round(Number(l.sale_price)) })),
      totalVnd: Math.round(Number(o.payment?.total_amount ?? 0)), shippingFeeVnd: Math.round(Number(o.payment?.shipping_fee ?? 0)), subsidyVnd: Math.round(Number(o.payment?.platform_discount ?? 0)),
      shipAddress: o.recipient_address?.full_address ?? null, placedAt: iso(o.create_time), updatedAt: iso(o.update_time),
    };
  }
  async getOrders(ctx: AdapterContext, shop: string, ids: string[]) {
    const r = await this.call<{ orders: any[] }>(ctx, '/order/202309/orders', shop, { ids: ids.join(',') });
    return r.orders.map((o) => this.map(o));
  }
  async listOrders(ctx: AdapterContext, shop: string, p: { updatedFrom: string; updatedTo: string }) {
    const r = await this.call<{ orders: any[] }>(ctx, '/order/202309/orders/search', shop, { page_size: '50' }, { update_time_ge: Math.floor(Date.parse(p.updatedFrom) / 1000), update_time_lt: Math.floor(Date.parse(p.updatedTo) / 1000) });
    return (r.orders ?? []).map((o) => this.map(o));
  }
  async listProducts(ctx: AdapterContext, shop: string) {
    const r = await this.call<{ products: { id: string; title: string; skus: { id: string; seller_sku?: string }[] }[] }>(ctx, '/product/202309/products/search', shop, { page_size: '100' }, {});
    return (r.products ?? []).flatMap((p) => p.skus.map((s) => ({ externalItemId: s.id, externalSku: s.seller_sku || null, name: p.title })));
  }
}
