import type { AdapterContext } from './types';

export function metaPlatformContext(tenantId: string): AdapterContext | null {
  const appId = process.env.META_PLATFORM_APP_ID?.trim();
  const appSecret = process.env.META_PLATFORM_APP_SECRET?.trim();
  const verifyToken = process.env.META_PLATFORM_WEBHOOK_VERIFY_TOKEN?.trim();
  const graphVersion = process.env.META_PLATFORM_GRAPH_VERSION?.trim() || 'v23.0';
  if (!appId || !/^\d+$/.test(appId) || !appSecret || !verifyToken || !/^v\d+\.\d+$/.test(graphVersion)) return null;
  return { tenantId, settings: { appId, graphVersion }, secrets: { appSecret, verifyToken } };
}

export function whatsappSignupConfig(tenantId: string) {
  const ctx = metaPlatformContext(tenantId);
  const configId = process.env.META_PLATFORM_WHATSAPP_CONFIG_ID?.trim();
  if (!ctx || !configId || !/^\d+$/.test(configId)) return null;
  return { appId: String(ctx.settings.appId), version: String(ctx.settings.graphVersion), configId };
}
