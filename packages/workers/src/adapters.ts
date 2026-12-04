import type { Tx } from '@crm/db';
import type { AdapterContext, AnyProvider, IntegrationKind, IntegrationRegistry, MessagingProvider } from '@crm/integrations';

/**
 * Chọn adapter của tenant theo integration_configs; chưa cấu hình thì dùng adapter giả lập (dev/demo).
 * Secret không nằm trong DB: secret_ref là tên biến môi trường (production: đường dẫn Vault).
 */
export async function resolveAdapter<T extends AnyProvider>(tx: Tx, reg: IntegrationRegistry, tenantId: string, kind: IntegrationKind, match?: (a: T) => boolean): Promise<{ adapter: T; ctx: AdapterContext }> {
  const configs = await tx.selectFrom('integration_configs').selectAll().where('kind', '=', kind).where('enabled', '=', true).execute();
  for (const c of configs) {
    let a: T;
    try { a = reg.get<T>(kind, c.adapter); } catch { continue; }
    if (match && !match(a)) continue;
    return { adapter: a, ctx: { tenantId, settings: (c.settings ?? {}) as Record<string, unknown>, secrets: readSecrets(c.secret_ref) } };
  }
  const fallback = reg.list(kind).find((a) => a.id.startsWith('mock') && (!match || match(a as T))) as T | undefined;
  if (!fallback) throw new Error(`Tenant chưa cấu hình tích hợp ${kind}`);
  return { adapter: fallback, ctx: { tenantId, settings: {}, secrets: {} } };
}

export const messagingFor = (channel: string) => (a: MessagingProvider) => a.channel === channel;

function readSecrets(ref: string | null): Record<string, string> {
  if (!ref) return {};
  const raw = process.env[ref];
  if (!raw) return {};
  try { return JSON.parse(raw) as Record<string, string>; } catch { return { value: raw }; }
}
