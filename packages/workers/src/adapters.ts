import { invalid } from '@crm/domain';
import type { Tx } from '@crm/db';
import { openSecrets, sealSecrets, type AdapterContext, type AnyProvider, type IntegrationKind, type IntegrationRegistry, type MessagingProvider } from '@crm/integrations';

/**
 * Ưu tiên kết nối thật đã bật. Dev/demo có thể tự dùng adapter giả lập.
 * Secret: bản mã trong DB (chủ cửa hàng tự nhập, khóa chính ở INTEGRATION_SECRET_KEY) hoặc tên biến môi trường (secret_ref).
 */
export async function findAdapter<T extends AnyProvider>(tx: Tx, reg: IntegrationRegistry, tenantId: string, kind: IntegrationKind, match?: (a: T) => boolean): Promise<{ adapter: T; ctx: AdapterContext } | null> {
  const env = process.env.APP_ENV ?? 'dev';
  const configs = await tx.selectFrom('integration_configs').selectAll().where('kind', '=', kind).where('enabled', '=', true).orderBy('adapter').execute();
  let configuredMock: { adapter: T; ctx: AdapterContext } | null = null;
  for (const c of configs) {
    let a: T;
    try { a = reg.get<T>(kind, c.adapter); } catch { continue; }
    if (match && !match(a)) continue;
    if (a.id.startsWith('mock')) {
      if (env !== 'production') configuredMock ??= { adapter: a, ctx: integrationContext(tenantId, c) };
      continue;
    }
    return { adapter: a, ctx: integrationContext(tenantId, c) };
  }
  if (configuredMock) return configuredMock;
  if (env !== 'dev' && env !== 'demo') return null;
  const fallback = reg.list(kind).find((a) => a.id.startsWith('mock') && (!match || match(a as T))) as T | undefined;
  return fallback ? { adapter: fallback, ctx: { tenantId, settings: {}, secrets: {} } } : null;
}

export async function resolveAdapter<T extends AnyProvider>(tx: Tx, reg: IntegrationRegistry, tenantId: string, kind: IntegrationKind, match?: (a: T) => boolean) {
  const connection = await findAdapter<T>(tx, reg, tenantId, kind, match);
  if (!connection) throw invalid(`Chưa bật kết nối ${kind}. Mở trang Tích hợp để cấu hình.`);
  return connection;
}

export const messagingFor = (channel: string) => (a: MessagingProvider) => a.channel === channel;

/** Ngữ cảnh adapter từ một dòng integration_configs: cấu hình thường + secret (env và bản mã đã giải). */
export function integrationContext(tenantId: string, c: { kind: string; adapter: string; settings: unknown; secret_ref: string | null; secret_enc?: string | null }): AdapterContext {
  const sealed = c.secret_enc ? openSecrets(c.secret_enc, secretAad(tenantId, c.kind, c.adapter)) : {};
  return { tenantId, settings: (c.settings ?? {}) as Record<string, unknown>, secrets: { ...readSecrets(c.secret_ref), ...sealed } };
}
export const secretAad = (tenantId: string, kind: string, adapter: string) => `${tenantId}/${kind}/${adapter}`;

function readSecrets(ref: string | null): Record<string, string> {
  if (!ref) return {};
  const raw = process.env[ref];
  if (!raw) return {};
  try { return JSON.parse(raw) as Record<string, string>; } catch { return { value: raw }; }
}

/** Token của tài khoản kênh (OA, Fanpage) được mã hóa với AAD riêng từng tài khoản: không chép được sang tài khoản khác. */
export const channelSecretAad = (tenantId: string, accountId: string) => `${tenantId}/channel/${accountId}`;

/**
 * Adapter + ngữ cảnh để gửi tin trên một tài khoản kênh: cấu hình ứng dụng (App ID, App Secret ở integration_configs)
 * cộng token của chính OA/Fanpage. Zalo: access token gần hết hạn (còn dưới 10 phút) thì làm mới và lưu cặp token mới.
 */
export async function channelAdapter(tx: Tx, reg: IntegrationRegistry, tenantId: string, accountId: string, now = new Date()): Promise<{ adapter: MessagingProvider; ctx: AdapterContext; account: { id: string; name: string } }> {
  const acc = await tx.selectFrom('channel_accounts').selectAll().where('id', '=', accountId).executeTakeFirst();
  if (!acc) throw new Error('Không tìm thấy tài khoản kênh');
  if (acc.status === 'disconnected') throw new Error(`Kênh ${acc.name} đã ngắt kết nối`);
  const adapter = reg.get<MessagingProvider>('messaging', acc.adapter);
  const cfg = await tx.selectFrom('integration_configs').selectAll().where('kind', '=', 'messaging').where('adapter', '=', acc.adapter).executeTakeFirst();
  // Webchat được bật theo widget, không có cấu hình app hoặc token nhà cung cấp.
  if (adapter.channel !== 'webchat' && !cfg?.enabled) throw new Error('Adapter của tài khoản kênh chưa bật');
  const base = cfg ? integrationContext(tenantId, cfg) : { tenantId, settings: {}, secrets: {} };
  let own = acc.secret_enc ? openSecrets(acc.secret_enc, channelSecretAad(tenantId, acc.id)) : {};
  const ctx: AdapterContext = { ...base, secrets: { ...base.secrets, ...own } };
  const exp = acc.token_expires_at ? new Date(acc.token_expires_at).getTime() : null;
  if (exp !== null && exp - now.getTime() < 10 * 60_000 && adapter.oauth?.refresh) {
    const r = await adapter.oauth.refresh(ctx, own);
    own = { ...own, ...r.secrets };
    await tx.updateTable('channel_accounts').set({ secret_enc: sealSecrets(own, channelSecretAad(tenantId, acc.id)), token_expires_at: r.expiresAt ?? null, status: 'connected', last_error: null, updated_at: new Date() })
      .where('id', '=', acc.id).execute();
    ctx.secrets = { ...base.secrets, ...own };
  }
  return { adapter, ctx, account: { id: acc.id, name: acc.name } };
}
