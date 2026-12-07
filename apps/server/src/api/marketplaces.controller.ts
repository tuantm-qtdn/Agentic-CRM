import { BadRequestException, Body, Controller, Delete, Get, Inject, Param, Patch, Post, Query, Redirect } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { can, type Principal } from '@crm/auth';
import { withTenant, type Db, type Tx } from '@crm/db';
import {
  connectShop, disconnectShop, getShop, invalid, listMarketplaceItems, listMarketplaceOrders, listShops, ListQuery, marketplaceCounts, MarketplaceOrderFilter, MatchFilter,
  matchMarketplaceItem, mockMarketplaceOrder, receiveMarketplaceOrder, retryMarketplaceOrder, ShopSettingsInput, updateShop,
} from '@crm/domain';
import { marketplacePlatformContext, openSecrets, sealSecrets, secretKeyConfigured, type CommerceProvider, type IntegrationRegistry } from '@crm/integrations';
import { actorOf, ApiDoc, Auth, CONFIG, DB, Public, RequirePermission, type AppConfig } from '@crm/nest-common';
import { integrationContext, pullShop, pullShopProducts, shopSecretAad } from '@crm/workers';
import { z } from 'zod';
import { TenantController } from './base.js';
import { API_PREFIX } from './openapi.js';
import { listQueryWith } from './schemas.js';
import { INTEGRATIONS } from '../tokens.js';

const uuid = z.string().uuid();
const STATE_AAD = 'marketplace-oauth-state';
const UUID = /^[0-9a-f-]{36}$/i;
const redirectUri = (cfg: AppConfig, adapter: string) => `${cfg.PUBLIC_BASE_URL.replace(/\/$/, '')}/${API_PREFIX}/marketplaces/oauth/${adapter}/callback`;
const webPage = (cfg: AppConfig, q: Record<string, string>) => `${cfg.WEB_BASE_URL.replace(/\/$/, '')}/marketplaces?${new URLSearchParams(q)}`;
const MockConnect = z.object({ platform: z.enum(['shopee', 'tiktok_shop']), name: z.string().trim().min(1).max(200).optional() });
const MockOrder = z.object({ unmatched: z.boolean().optional(), status: z.enum(['pending', 'confirmed', 'shipping', 'completed', 'cancelled', 'returned']).optional() });

/**
 * M12b: shop sàn TMĐT (Shopee, TikTok Shop). Kết nối, chọn kho sàn và người phụ trách: quyền tích hợp.
 * Khớp sản phẩm sàn: quyền quản lý sản phẩm. Xem đơn sàn: quyền xem đơn.
 */
@Controller()
export class MarketplacesController extends TenantController {
  constructor(@Inject(DB) db: Db, @Inject(CONFIG) private readonly cfg: AppConfig, @Inject(INTEGRATIONS) private readonly reg: IntegrationRegistry) { super(db); }

  @Get('marketplaces') @RequirePermission('order:read')
  @ApiDoc({ summary: 'Shop sàn đã kết nối (kho sàn, người phụ trách, số đơn cần khớp sản phẩm, số đơn chưa cập nhật được)' })
  list(@Auth() p: Principal) {
    return this.tx(p, async (tx) => ({ shops: await listShops(tx), counts: await marketplaceCounts(tx) }));
  }

  @Post('marketplaces/mock') @RequirePermission('integration:configure')
  @ApiDoc({ summary: 'Bật shop sàn giả lập (để thử luồng đơn sàn khi chưa có app đối tác)', body: MockConnect })
  connectMock(@Auth() p: Principal, @Body() body: unknown) {
    const b = MockConnect.parse(body);
    const adapter = b.platform === 'shopee' ? 'mock-shopee' : 'mock-tiktok-shop';
    return this.tx(p, async (tx) => {
      const shop = await connectShop(tx, p.tenantId, { platform: b.platform, adapter, externalShopId: `gl-${b.platform}-${p.tenantId.slice(0, 8)}`, name: b.name ?? (b.platform === 'shopee' ? 'Shop Shopee giả lập' : 'Shop TikTok giả lập') }, actorOf(p));
      await pullShopProducts(tx, this.reg, p.tenantId, shop.id);
      return shop;
    });
  }

  @Get('marketplaces/connect/:adapter') @RequirePermission('integration:configure')
  @ApiDoc({ summary: 'URL cấp quyền kết nối Shopee hoặc TikTok Shop', response: z.object({ url: z.string() }) })
  connect(@Auth() p: Principal, @Param('adapter') adapterId: string) {
    const adapter = this.oauthAdapter(adapterId);
    if (!secretKeyConfigured()) throw new BadRequestException('Máy chủ chưa bật lưu secret (thiếu INTEGRATION_SECRET_KEY)');
    return this.tx(p, async (tx) => {
      const platform = marketplacePlatformContext(p.tenantId, adapterId);
      const ctx = platform ?? await privateMarketplaceContext(tx, p.tenantId, adapterId);
      const state = sealSecrets({ tenantId: p.tenantId, userId: p.userId, adapter: adapterId,
        platformAppId: String(platform?.settings.platformAppId ?? ''), exp: String(Date.now() + 15 * 60_000), nonce: randomUUID() }, STATE_AAD);
      return { url: adapter.oauth!.authorizeUrl(ctx, { redirectUri: redirectUri(this.cfg, adapterId), state, codeChallenge: '' }) };
    });
  }

  @Patch('marketplaces/:id') @RequirePermission('integration:configure')
  @ApiDoc({ summary: 'Chọn kho sàn (chi nhánh), người phụ trách đơn sàn, bật đẩy tồn kho', body: ShopSettingsInput })
  update(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    return this.tx(p, (tx) => updateShop(tx, p.tenantId, uuid.parse(id), body, actorOf(p)));
  }

  @Delete('marketplaces/:id') @RequirePermission('integration:configure')
  @ApiDoc({ summary: 'Ngắt kết nối shop (giữ đơn đã về)' })
  async remove(@Auth() p: Principal, @Param('id') id: string) {
    await this.tx(p, (tx) => disconnectShop(tx, p.tenantId, uuid.parse(id), actorOf(p)));
    return { ok: true };
  }

  @Post('marketplaces/:id/sync') @RequirePermission('order:write')
  @ApiDoc({ summary: 'Kéo bù đơn đổi trong 1 giờ qua và lấy lại danh sách sản phẩm sàn' })
  async sync(@Auth() p: Principal, @Param('id') id: string) {
    const shopId = uuid.parse(id);
    const products = await this.tx(p, (tx) => pullShopProducts(tx, this.reg, p.tenantId, shopId));
    const orders = await pullShop(this.db, this.reg, p.tenantId, shopId);
    return { orders, products };
  }

  @Post('marketplaces/:id/mock-order') @RequirePermission('order:write')
  @ApiDoc({ summary: 'Shop giả lập: tạo một đơn sàn giả và nhận như webhook', body: MockOrder })
  mockOrder(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    const b = MockOrder.parse(body ?? {});
    return this.tx(p, async (tx) => {
      const shop = await getShop(tx, uuid.parse(id));
      const o = await mockMarketplaceOrder(tx, shop.id, b);
      return { externalOrderId: o.externalOrderId, ...(await receiveMarketplaceOrder(tx, p.tenantId, shop.id, o, { type: 'integration', id: shop.adapter })) };
    });
  }

  @Get('marketplaces/orders') @RequirePermission('order:read')
  @ApiDoc({ summary: 'Đơn sàn đã nhận (lọc shop, cần khớp sản phẩm, chưa cập nhật được, trạng thái sàn)', query: listQueryWith(MarketplaceOrderFilter.shape) })
  orders(@Auth() p: Principal, @Query() query: Record<string, string>) {
    return this.tx(p, (tx) => listMarketplaceOrders(tx, ListQuery.parse(query), MarketplaceOrderFilter.parse(query)));
  }

  @Post('marketplaces/orders/:id/retry') @RequirePermission('order:write')
  @ApiDoc({ summary: 'Thử cập nhật lại đơn sàn chưa cập nhật được (thiếu hàng, ...)' })
  retry(@Auth() p: Principal, @Param('id') id: string) {
    return this.tx(p, (tx) => retryMarketplaceOrder(tx, p.tenantId, uuid.parse(id), actorOf(p)));
  }

  @Get('marketplaces/items') @RequirePermission('order:read')
  @ApiDoc({ summary: 'Sản phẩm sàn và sản phẩm CRM đã khớp', query: listQueryWith(MatchFilter.shape) })
  items(@Auth() p: Principal, @Query() query: Record<string, string>) {
    return this.tx(p, (tx) => listMarketplaceItems(tx, ListQuery.parse(query), MatchFilter.parse(query)));
  }

  @Patch('marketplaces/items/:id') @RequirePermission('product:manage')
  @ApiDoc({ summary: 'Chọn tay sản phẩm CRM cho sản phẩm sàn; đơn đang chờ khớp được xử lý lại', body: z.object({ productId: z.string().uuid().nullable() }) })
  match(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    return this.tx(p, (tx) => matchMarketplaceItem(tx, p.tenantId, uuid.parse(id), body, actorOf(p)));
  }

  private oauthAdapter(id: string) {
    let a: CommerceProvider;
    try { a = this.reg.get<CommerceProvider>('commerce', id); } catch { throw invalid('Sàn không tồn tại'); }
    if (!a.oauth) throw invalid('Sàn này không kết nối bằng uỷ quyền');
    return a;
  }
}

/** Callback uỷ quyền shop từ Shopee/TikTok Shop (trình duyệt chủ cửa hàng chuyển về, không mang token CRM). */
@Controller('marketplaces/oauth')
export class MarketplaceOAuthController {
  constructor(@Inject(DB) private readonly db: Db, @Inject(CONFIG) private readonly cfg: AppConfig, @Inject(INTEGRATIONS) private readonly reg: IntegrationRegistry) {}

  @Public() @Get(':adapter/callback') @Redirect()
  async callback(@Param('adapter') adapterId: string, @Query() query: Record<string, string>) {
    const fail = (msg: string) => ({ url: webPage(this.cfg, { result: 'error', message: msg.slice(0, 200) }) });
    let st: Record<string, string>;
    try { st = openSecrets(String(query.state ?? ''), STATE_AAD); } catch { return fail('Phiên kết nối không hợp lệ, thử lại'); }
    if (st.adapter !== adapterId || !UUID.test(st.tenantId ?? '') || !Number.isFinite(Number(st.exp)) || Number(st.exp) < Date.now()) return fail('Phiên kết nối đã hết hạn, thử lại');
    const code = query.code ?? (adapterId === 'tiktok-shop' ? query.auth_code : undefined);
    if (typeof code !== 'string' || !code || query.error) return fail('Chưa cấp quyền cho CRM');
    let adapter: CommerceProvider;
    try { adapter = this.reg.get<CommerceProvider>('commerce', adapterId); } catch { return fail('Sàn không tồn tại'); }
    try {
      const names = await withTenant(this.db, st.tenantId!, async (tx) => {
        const user = await tx.selectFrom('users as u')
          .leftJoin('roles as r', (join) => join.onRef('u.tenant_id', '=', 'r.tenant_id').onRef('u.role', '=', 'r.key'))
          .select(['u.role', 'u.active', 'u.status', 'r.permissions']).where('u.id', '=', st.userId ?? '').executeTakeFirst();
        if (!user?.active || user.status !== 'active' ||
            !(user.permissions?.includes('integration:configure') ?? can(user.role, 'integration:configure'))) {
          throw invalid('Tài khoản không còn quyền kết nối sàn');
        }
        const ctx = st.platformAppId ? marketplacePlatformContext(st.tenantId!, adapterId)
          : await privateMarketplaceContext(tx, st.tenantId!, adapterId);
        if (!ctx || (st.platformAppId && ctx.settings.platformAppId !== st.platformAppId)) throw invalid('Ứng dụng đối tác đã thay đổi, vui lòng kết nối lại');
        const accounts = await adapter.oauth!.exchange(ctx, { code, redirectUri: redirectUri(this.cfg, adapterId), codeVerifier: '', query });
        if (!accounts.length) throw invalid('Sàn không trả cửa hàng được cấp quyền');
        const out: string[] = [];
        for (const a of accounts) {
          const shop = await connectShop(tx, st.tenantId!, { platform: adapter.platform, adapter: adapterId, externalShopId: a.externalId, name: a.name, tokenExpiresAt: a.expiresAt ?? null }, { type: 'user', id: st.userId! });
          await tx.updateTable('marketplace_shops').set({ secret_enc: sealSecrets({ ...a.secrets, ...(st.platformAppId ? { platformAppId: st.platformAppId } : {}) }, shopSecretAad(st.tenantId!, shop.id)) }).where('id', '=', shop.id).execute();
          out.push(a.name);
        }
        return out;
      });
      return { url: webPage(this.cfg, { result: 'connected', names: names.join(', ').slice(0, 300) }) };
    } catch (e) {
      return fail(e instanceof Error ? e.message : 'Kết nối thất bại');
    }
  }
}

async function privateMarketplaceContext(tx: Tx, tenantId: string, adapter: string) {
  const cfg = await tx.selectFrom('integration_configs').selectAll().where('kind', '=', 'commerce').where('adapter', '=', adapter)
    .where('enabled', '=', true).executeTakeFirst();
  if (!cfg) throw invalid('Kết nối sàn đang chờ kích hoạt trên CRM');
  return integrationContext(tenantId, cfg);
}
