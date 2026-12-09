import { randomBytes } from 'node:crypto';
import type { Actor } from '@crm/contracts';
import { newId, type Tx } from '@crm/db';
import { json } from './json';
import { z } from 'zod';
import { audit } from './audit';
import { invalid, notFound } from './errors';

/** Kênh chat của hộp thư (M4). */
export const CHAT_CHANNELS = ['zalo', 'messenger', 'webchat', 'instagram', 'whatsapp', 'telegram'] as const;
export type ChatChannel = (typeof CHAT_CHANNELS)[number];
export const CHANNEL_NAME: Record<string, string> = { zalo: 'Zalo OA', messenger: 'Messenger', webchat: 'Webchat', instagram: 'Instagram', whatsapp: 'WhatsApp', telegram: 'Telegram' };

/**
 * Cửa sổ gửi mặc định theo chính sách kênh (I03). Cửa hàng chỉnh trong cấu hình tài khoản kênh, không cứng trong code.
 * - Zalo OA: tin tư vấn trong 7 ngày (168 giờ) kể từ lần khách tương tác cuối.
 * - Messenger: 24 giờ; nhân viên trả lời được tới 7 ngày bằng thẻ HUMAN_AGENT.
 * - Instagram: như Messenger (24 giờ, nhân viên tới 7 ngày bằng HUMAN_AGENT).
 * - WhatsApp: 24 giờ; ngoài 24 giờ phải dùng mẫu tin đã duyệt (chưa hỗ trợ nên khóa ô nhập).
 * - Webchat, Telegram: không giới hạn.
 */
export const DEFAULT_SEND_WINDOW: Record<string, { hours: number | null; humanHours: number | null }> = {
  zalo: { hours: 168, humanHours: null },
  messenger: { hours: 24, humanHours: 168 },
  webchat: { hours: null, humanHours: null },
  instagram: { hours: 24, humanHours: 168 },
  whatsapp: { hours: 24, humanHours: null },
  telegram: { hours: null, humanHours: null },
};

/** Cấu hình của một tài khoản kênh (lưu jsonb). */
export const ChannelSettings = z.object({
  /** Giờ còn gửi được kể từ tin cuối của khách; bỏ trống (hoặc gửi null để xóa) = theo chính sách kênh */
  sendWindowHours: z.number().int().min(1).max(24 * 365).nullable().optional(),
  /** Messenger, Instagram: nhân viên còn trả lời được tới số giờ này bằng thẻ HUMAN_AGENT */
  humanWindowHours: z.number().int().min(1).max(24 * 30).nullable().optional(),
  /** Câu chào khi khách nhắn lần đầu (cho biết đang chat với trợ lý AI nếu AI bật) */
  greeting: z.string().trim().max(500).optional(),
  /** AI trả lời trên kênh này (còn phụ thuộc mức tự chủ của agent ở M8) */
  aiEnabled: z.boolean().default(true),
  /** Webchat: giao diện và hỏi SĐT (Q6) */
  widgetTitle: z.string().trim().max(60).optional(),
  widgetColor: z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Màu dạng #RRGGBB').optional(),
  askPhone: z.boolean().default(true),
});
export type ChannelSettings = z.infer<typeof ChannelSettings>;

export function channelSettings(raw: unknown): ChannelSettings {
  const r = ChannelSettings.safeParse(raw ?? {});
  return r.success ? r.data : ChannelSettings.parse({});
}

/**
 * Cửa sổ gửi của một hội thoại: còn gửi được không, đến khi nào, có phải dùng thẻ HUMAN_AGENT không.
 * Hết cửa sổ thì khóa ô nhập (I03) và gợi ý kênh khác (ZNS, SMS khi có M16).
 */
export function sendWindow(p: { channel: string; lastInboundAt: Date | string | null; settings?: ChannelSettings; byHuman: boolean; now?: Date }) {
  const def = DEFAULT_SEND_WINDOW[p.channel] ?? { hours: null, humanHours: null };
  // Webchat không giới hạn; kênh khác chỉnh được số giờ nhưng không bỏ được hạn của nền tảng
  const meta = p.channel === 'messenger' || p.channel === 'instagram' || p.channel === 'whatsapp';
  const hours = def.hours === null ? null : Math.min(p.settings?.sendWindowHours ?? def.hours, meta ? def.hours : Infinity);
  // Thẻ HUMAN_AGENT chỉ có ở kênh của Meta hỗ trợ (Messenger, Instagram); WhatsApp ngoài 24 giờ phải dùng mẫu tin
  const humanHours = def.humanHours === null ? null : Math.min(p.settings?.humanWindowHours ?? def.humanHours, def.humanHours);
  if (hours === null) return { open: true, until: null as Date | null, humanAgent: false };
  if (!p.lastInboundAt) return { open: false, until: null as Date | null, humanAgent: false };
  const now = (p.now ?? new Date()).getTime();
  const base = new Date(p.lastInboundAt).getTime();
  const until = base + hours * 3600_000;
  if (now <= until) return { open: true, until: new Date(until), humanAgent: false };
  if (p.byHuman && humanHours) {
    const hu = base + humanHours * 3600_000;
    if (now <= hu) return { open: true, until: new Date(hu), humanAgent: true };
  }
  return { open: false, until: new Date(until), humanAgent: false };
}

const ACCOUNT_COLUMNS = ['channel_accounts.id', 'channel_accounts.channel', 'channel_accounts.adapter', 'channel_accounts.external_id', 'channel_accounts.name',
  'channel_accounts.branch_id', 'channel_accounts.status', 'channel_accounts.settings', 'channel_accounts.token_expires_at', 'channel_accounts.last_error',
  'channel_accounts.avatar_url', 'channel_accounts.created_at', 'channel_accounts.updated_at'] as const;

/** Danh sách tài khoản kênh (không bao giờ trả token). */
export async function listChannelAccounts(tx: Tx) {
  const rows = await tx.selectFrom('channel_accounts').leftJoin('branches', 'branches.id', 'channel_accounts.branch_id')
    .select([...ACCOUNT_COLUMNS, 'branches.name as branch_name'])
    .where('channel_accounts.channel', 'in', [...CHAT_CHANNELS]).orderBy('channel_accounts.created_at').execute();
  return rows.map((r) => ({ ...r, settings: channelSettings(r.settings) }));
}

async function assertBranch(tx: Tx, branchId: string | null | undefined) {
  if (!branchId) return;
  const b = await tx.selectFrom('branches').select('id').where('id', '=', branchId).executeTakeFirst();
  if (!b) throw notFound('chi nhánh');
}

/** Ghi tài khoản kênh vừa ủy quyền (OA, Fanpage). Kết nối lại cùng OA thì cập nhật token, giữ chi nhánh và cấu hình. */
export async function saveConnectedAccount(tx: Tx, tenantId: string, a: {
  channel: ChatChannel; adapter: string; externalId: string; name: string; avatarUrl?: string | null; tokenExpiresAt?: string | null; branchId?: string | null;
  /** Mã hóa token theo mã tài khoản (AAD riêng từng tài khoản) */
  seal: (accountId: string) => string;
  initialSettings?: Partial<ChannelSettings>;
  managedAppId?: string;
}, actor: Actor) {
  await assertBranch(tx, a.branchId);
  const existing = await tx.selectFrom('channel_accounts').select(['id', 'branch_id']).where('channel', '=', a.channel).where('external_id', '=', a.externalId).executeTakeFirst();
  const id = existing?.id ?? newId();
  const values = {
    managed_app_id: a.managedAppId ?? null, adapter: a.adapter, name: a.name, avatar_url: a.avatarUrl ?? null, secret_enc: a.seal(id), token_expires_at: a.tokenExpiresAt ?? null,
    status: 'connected', last_error: null, updated_at: new Date(),
  };
  const row = existing
    ? await tx.updateTable('channel_accounts').set({ ...values, branch_id: a.branchId !== undefined ? a.branchId : existing.branch_id }).where('id', '=', id).returning(['id', 'name']).executeTakeFirstOrThrow()
    : await tx.insertInto('channel_accounts').values({ tenant_id: tenantId, id, channel: a.channel, external_id: a.externalId, branch_id: a.branchId ?? null, ...(a.initialSettings ? { settings: json(ChannelSettings.parse(a.initialSettings)) } : {}), ...values })
      .returning(['id', 'name']).executeTakeFirstOrThrow();
  await audit(tx, tenantId, actor, existing ? 'channel.reconnect' : 'channel.connect', 'channel_accounts', row.id, null, { channel: a.channel, adapter: a.adapter, externalId: a.externalId, name: a.name });
  return row;
}

export const WebchatInput = z.object({
  name: z.string().trim().min(1, 'Nhập tên webchat').max(120),
  branchId: z.string().uuid().nullable().optional(),
  settings: ChannelSettings.partial().optional(),
});

/** Tạo webchat: mã nhúng gồm mã cửa hàng và một khóa ngẫu nhiên (đổi được khi lộ). */
export async function createWebchat(tx: Tx, tenantId: string, raw: unknown, actor: Actor) {
  const input = WebchatInput.parse(raw);
  await assertBranch(tx, input.branchId);
  const row = await tx.insertInto('channel_accounts').values({
    tenant_id: tenantId, id: newId(), channel: 'webchat', adapter: 'webchat', external_id: `wc_${randomBytes(12).toString('base64url')}`, name: input.name,
    branch_id: input.branchId ?? null, settings: json(ChannelSettings.parse(input.settings ?? {})),
  }).returning(['id', 'external_id', 'name']).executeTakeFirstOrThrow();
  await audit(tx, tenantId, actor, 'channel.connect', 'channel_accounts', row.id, null, { channel: 'webchat', name: input.name });
  return row;
}

export const UpdateChannelInput = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  branchId: z.string().uuid().nullable().optional(),
  /** Một phần cấu hình; khóa gửi null hoặc chuỗi rỗng = bỏ cấu hình riêng (kiểm lại cả bộ bằng ChannelSettings) */
  settings: z.record(z.string(), z.unknown()).optional(),
});

/** Đổi tên, gán chi nhánh (Q1), sửa cấu hình kênh. */
export async function updateChannelAccount(tx: Tx, tenantId: string, id: string, raw: unknown, actor: Actor) {
  const input = UpdateChannelInput.parse(raw);
  const cur = await tx.selectFrom('channel_accounts').selectAll().where('id', '=', id).executeTakeFirst();
  if (!cur) throw notFound('tài khoản kênh');
  if (input.branchId !== undefined) await assertBranch(tx, input.branchId);
  // Giá trị null = bỏ cấu hình riêng, quay về mặc định của kênh
  const merged: Record<string, unknown> = { ...channelSettings(cur.settings), ...input.settings };
  for (const k of Object.keys(merged)) if (merged[k] === null || merged[k] === '') delete merged[k];
  const settings = input.settings ? ChannelSettings.parse(merged) : undefined;
  await tx.updateTable('channel_accounts').set({
    ...(input.name ? { name: input.name } : {}), ...(input.branchId !== undefined ? { branch_id: input.branchId } : {}),
    ...(settings ? { settings: json(settings) } : {}), updated_at: new Date(),
  }).where('id', '=', id).execute();
  await audit(tx, tenantId, actor, 'channel.update', 'channel_accounts', id, { name: cur.name, branchId: cur.branch_id, settings: cur.settings }, input);
  return (await listChannelAccounts(tx)).find((a) => a.id === id)!;
}

/** Ngắt kết nối: xóa token, giữ lịch sử hội thoại. Webchat ngắt thì widget ngừng nhận tin. */
export async function disconnectChannelAccount(tx: Tx, tenantId: string, id: string, actor: Actor) {
  const cur = await tx.selectFrom('channel_accounts').select(['id', 'name', 'status', 'channel', 'external_id']).where('id', '=', id).executeTakeFirst();
  if (!cur) throw notFound('tài khoản kênh');
  await tx.updateTable('channel_accounts').set({ status: 'disconnected', secret_enc: null, token_expires_at: null, updated_at: new Date() }).where('id', '=', id).execute();
  if (cur.channel === 'zalo') await tx.deleteFrom('zalo_platform_routes').where('oa_id', '=', cur.external_id).execute();
  await audit(tx, tenantId, actor, 'channel.disconnect', 'channel_accounts', id, { status: cur.status }, { status: 'disconnected' });
  return { ok: true };
}

/** Kênh báo lỗi token hoặc gửi: đánh dấu để chủ cửa hàng kết nối lại. */
export async function markChannelError(tx: Tx, id: string, error: string) {
  await tx.updateTable('channel_accounts').set({ status: 'error', last_error: error.slice(0, 500), updated_at: new Date() }).where('id', '=', id).where('status', '!=', 'disconnected').execute();
}

/** Webchat theo khóa nhúng (đã chạy trong tenant của mã nhúng). */
export async function webchatByKey(tx: Tx, key: string) {
  const a = await tx.selectFrom('channel_accounts').select(['id', 'name', 'settings', 'status', 'branch_id', 'external_id']).where('channel', '=', 'webchat').where('external_id', '=', key).executeTakeFirst();
  if (!a || a.status === 'disconnected') throw notFound('webchat');
  return { ...a, settings: channelSettings(a.settings) };
}

export function assertChatChannel(ch: string): asserts ch is ChatChannel {
  if (!(CHAT_CHANNELS as readonly string[]).includes(ch)) throw invalid(`Kênh ${ch} chưa hỗ trợ trong hộp thư`);
}
