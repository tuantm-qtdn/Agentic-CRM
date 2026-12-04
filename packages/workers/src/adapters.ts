import type { Tx } from '@crm/db';
import { openSecrets, type AdapterContext, type AnyProvider, type IntegrationKind, type IntegrationRegistry, type MessagingProvider } from '@crm/integrations';

/**
 * Chọn adapter của tenant theo integration_configs; chưa cấu hình thì dùng adapter giả lập (dev/demo).
 * Secret: bản mã trong DB (chủ cửa hàng tự nhập, khóa chính ở INTEGRATION_SECRET_KEY) hoặc tên biến môi trường (secret_ref).
 */
export async function resolveAdapter<T extends AnyProvider>(tx: Tx, reg: IntegrationRegistry, tenantId: string, kind: IntegrationKind, match?: (a: T) => boolean): Promise<{ adapter: T; ctx: AdapterContext }> {
  const configs = await tx.selectFrom('integration_configs').selectAll().where('kind', '=', kind).where('enabled', '=', true).execute();
  for (const c of configs) {
    let a: T;
    try { a = reg.get<T>(kind, c.adapter); } catch { continue; }
    if (match && !match(a)) continue;
    return { adapter: a, ctx: integrationContext(tenantId, c) };
  }
  const fallback = reg.list(kind).find((a) => a.id.startsWith('mock') && (!match || match(a as T))) as T | undefined;
  if (!fallback) throw new Error(`Tenant chưa cấu hình tích hợp ${kind}`);
  return { adapter: fallback, ctx: { tenantId, settings: {}, secrets: {} } };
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
