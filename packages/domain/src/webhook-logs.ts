import { newId, sql, type Tx } from '@crm/db';
import { z } from 'zod';
import { json } from './json';
import { paginate, type ListQuery } from './list';
import { notifyUsers, usersWithRole } from './workflow-engine';

/**
 * M12c (M14): nhật ký webhook dùng chung mọi loại kết nối. Không lưu nội dung tin, SĐT (M13): chỉ loại sự kiện,
 * kết quả, lỗi và mã tham chiếu (số lượng, mã đơn của kênh). Giữ 30 ngày.
 */
export const WEBHOOK_RESULTS = ['processed', 'duplicate', 'bad_signature', 'error'] as const;
export type WebhookResult = (typeof WEBHOOK_RESULTS)[number];
export const WEBHOOK_KEEP_DAYS = 30;
/** Lỗi liên tục từ lần thứ này thì báo chủ cửa hàng */
export const WEBHOOK_ALERT_AFTER = 3;
const FAIL: WebhookResult[] = ['bad_signature', 'error'];

const KIND_LABEL: Record<string, string> = { messaging: 'Nhắn tin', voice: 'Tổng đài', sms: 'SMS', email: 'Email', payment: 'Thanh toán', invoice: 'Hoá đơn', commerce: 'Sàn TMĐT' };

/** Lỗi có thể lẫn SĐT, email: che trước khi lưu */
export const scrubError = (s: string) => s.replace(/\+?\d[\d\s.-]{7,}\d/g, '***').replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '***').slice(0, 300);

export async function logWebhook(tx: Tx, tenantId: string, e: { kind: string; adapter: string; event?: string | null; result: WebhookResult; error?: string | null; ref?: string | null }) {
  await tx.insertInto('webhook_logs').values({
    tenant_id: tenantId, id: newId(), kind: e.kind.slice(0, 30), adapter: e.adapter.slice(0, 60), event: e.event?.slice(0, 60) ?? null, result: e.result,
    error: e.error ? scrubError(e.error) : null, ref: e.ref?.slice(0, 200) ?? null,
  }).execute();
  if (!FAIL.includes(e.result)) return { alerted: false };
  // Đúng lần lỗi thứ 3 liên tiếp thì báo (lỗi tiếp nữa không báo lặp, có lần thành công thì đếm lại)
  const last = await tx.selectFrom('webhook_logs').select('result').where('kind', '=', e.kind).where('adapter', '=', e.adapter)
    .orderBy('received_at', 'desc').orderBy('id', 'desc').limit(WEBHOOK_ALERT_AFTER + 1).execute();
  const streak = last.findIndex((r) => !FAIL.includes(r.result as WebhookResult));
  const n = streak === -1 ? last.length : streak;
  if (n !== WEBHOOK_ALERT_AFTER) return { alerted: false };
  const owners = await usersWithRole(tx, 'owner');
  await notifyUsers(tx, tenantId, owners, {
    title: `Kết nối ${KIND_LABEL[e.kind] ?? e.kind} (${e.adapter}) lỗi ${WEBHOOK_ALERT_AFTER} lần liên tiếp`,
    body: e.error ? `Lỗi gần nhất: ${scrubError(e.error)}` : undefined, link: '/integrations?tab=logs',
  });
  return { alerted: true };
}

export const WebhookLogFilter = z.object({ kind: z.string().max(30).optional(), adapter: z.string().max(60).optional(), result: z.enum(WEBHOOK_RESULTS).optional() });
export async function listWebhookLogs(tx: Tx, query: ListQuery, f: z.infer<typeof WebhookLogFilter>) {
  let qb = tx.selectFrom('webhook_logs').select(['id', 'kind', 'adapter', 'event', 'result', 'error', 'ref', 'received_at']);
  if (f.kind) qb = qb.where('kind', '=', f.kind);
  if (f.adapter) qb = qb.where('adapter', '=', f.adapter);
  if (f.result) qb = qb.where('result', '=', f.result);
  return paginate(qb, query, { received_at: 'received_at' }, { defaultSort: 'received_at:desc', tiebreak: 'id' });
}

/** Việc theo lịch: xoá nhật ký quá 30 ngày (chạy bằng quyền hệ thống cho mọi cửa hàng) */
export async function purgeWebhookLogs(tx: Tx, now = new Date()) {
  const r = await tx.deleteFrom('webhook_logs').where('received_at', '<', new Date(now.getTime() - WEBHOOK_KEEP_DAYS * 86_400_000)).executeTakeFirst();
  return Number(r.numDeletedRows ?? 0);
}

export type ConnectionStatus = 'running' | 'pending' | 'mock' | 'recent_error' | 'token_expiring' | 'off';
export const CONNECTION_STATUS_LABEL: Record<ConnectionStatus, string> = { running: 'Đang chạy', pending: 'Chờ xác nhận', mock: 'Giả lập', recent_error: 'Lỗi gần đây', token_expiring: 'Token sắp hết hạn', off: 'Tắt' };

/**
 * Trạng thái từng kết nối trên trang Tích hợp: Đang chạy, Giả lập, Lỗi gần đây (webhook lỗi hoặc lần kiểm tra cuối lỗi trong 24 giờ),
 * Token sắp hết hạn (tài khoản kênh hết hạn trong 7 ngày).
 */
export async function connectionStatuses(tx: Tx, now = new Date()) {
  const cfgs = await tx.selectFrom('integration_configs').select(['kind', 'adapter', 'enabled', 'last_check']).execute();
  const since = new Date(now.getTime() - 86_400_000);
  const stats = await tx.selectFrom('webhook_logs').select(['kind', 'adapter',
    sql<number>`count(*) filter (where result in ('bad_signature', 'error'))::int`.as('failed'),
    sql<number>`count(*)::int`.as('total'), sql<Date>`max(received_at)`.as('last_at')])
    .where('received_at', '>=', since).groupBy(['kind', 'adapter']).execute();
  const lastResult = await tx.selectFrom('webhook_logs').select(['kind', 'adapter', 'result']).distinctOn(['kind', 'adapter'])
    .where('received_at', '>=', since).orderBy('kind').orderBy('adapter').orderBy('received_at', 'desc').execute();
  const expiring = await tx.selectFrom('channel_accounts').select(['adapter', sql<Date>`min(token_expires_at)`.as('exp')])
    .where('status', '!=', 'disconnected').where('token_expires_at', 'is not', null).where('token_expires_at', '<', new Date(now.getTime() + 7 * 86_400_000))
    .groupBy('adapter').execute();
  const key = (k: string, a: string) => `${k}/${a}`;
  const stat = new Map(stats.map((s) => [key(s.kind, s.adapter), s]));
  const lastR = new Map(lastResult.map((s) => [key(s.kind, s.adapter), s.result]));
  const exp = new Map(expiring.map((e) => [e.adapter, e.exp]));
  return cfgs.map((c) => {
    const s = stat.get(key(c.kind, c.adapter));
    const check = (c.last_check ?? null) as { ok: boolean; detail: string; at: string } | null;
    const checkFailed = !!check && !check.ok && new Date(check.at) >= since;
    const failingNow = FAIL.includes(lastR.get(key(c.kind, c.adapter)) as WebhookResult);
    const status: ConnectionStatus = !c.enabled ? 'off'
      : failingNow || checkFailed ? 'recent_error'
      : exp.has(c.adapter) ? 'token_expiring'
      : c.adapter.startsWith('mock') ? 'mock'
      : check?.ok || (s && s.total > s.failed) ? 'running' : 'pending';
    return { kind: c.kind, adapter: c.adapter, status, label: CONNECTION_STATUS_LABEL[status], webhooks24h: s?.total ?? 0, failed24h: s?.failed ?? 0,
      lastWebhookAt: s?.last_at ?? null, lastCheck: check, tokenExpiresAt: exp.get(c.adapter) ?? null };
  });
}

export async function saveConnectionCheck(tx: Tx, kind: string, adapter: string, r: { ok: boolean; detail: string }, now = new Date()) {
  const v = { ok: r.ok, detail: scrubError(r.detail), at: now.toISOString() };
  await tx.updateTable('integration_configs').set({ last_check: json(v) }).where('kind', '=', kind).where('adapter', '=', adapter).execute();
  return v;
}
