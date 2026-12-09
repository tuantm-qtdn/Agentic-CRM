import type { AdapterContext } from './types';

export function marketplacePlatformContext(tenantId: string, adapter: string): AdapterContext | null {
  if (adapter === 'shopee') {
    const partnerId = process.env.SHOPEE_PLATFORM_PARTNER_ID?.trim();
    const partnerKey = process.env.SHOPEE_PLATFORM_PARTNER_KEY?.trim();
    if (!partnerId || !/^\d+$/.test(partnerId) || !partnerKey) return null;
    return { tenantId, settings: { partnerId, platformAppId: partnerId }, secrets: { partnerKey } };
  }
  if (adapter === 'tiktok-shop') {
    const appKey = process.env.TIKTOK_SHOP_PLATFORM_APP_KEY?.trim();
    const appSecret = process.env.TIKTOK_SHOP_PLATFORM_APP_SECRET?.trim();
    const serviceId = process.env.TIKTOK_SHOP_PLATFORM_SERVICE_ID?.trim();
    if (!appKey || !appSecret || !serviceId) return null;
    return { tenantId, settings: { appKey, serviceId, platformAppId: appKey }, secrets: { appSecret } };
  }
  return null;
}
