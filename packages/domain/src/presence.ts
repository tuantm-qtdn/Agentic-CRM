import type { Actor } from '@crm/contracts';
import type { Tx } from '@crm/db';
import { z } from 'zod';
import { audit } from './audit';

/** D6: quá 10 phút không có tín hiệu từ web thì coi là vắng */
export const AWAY_AFTER_MS = 10 * 60_000;
export const PRESENCES = ['on_duty', 'away'] as const;
export type Presence = (typeof PRESENCES)[number];

/** Mốc tín hiệu cũ nhất còn tính là đang trực */
export const onDutySince = (now = new Date()) => new Date(now.getTime() - AWAY_AFTER_MS);

/** Đang trực = tự bật "Đang trực" và web còn gửi tín hiệu trong 10 phút qua */
export function isOnDuty(u: { presence: string; last_seen_at: Date | string | null }, now = new Date()) {
  return u.presence === 'on_duty' && !!u.last_seen_at && new Date(u.last_seen_at).getTime() >= onDutySince(now).getTime();
}

/** Web gửi mỗi phút khi đang mở ứng dụng */
export async function heartbeat(tx: Tx, userId: string, now = new Date()) {
  await tx.updateTable('users').set({ last_seen_at: now }).where('id', '=', userId).execute();
  return myPresence(tx, userId, now);
}

export async function myPresence(tx: Tx, userId: string, now = new Date()) {
  const u = await tx.selectFrom('users').select(['presence', 'last_seen_at']).where('id', '=', userId).executeTakeFirstOrThrow();
  return { presence: u.presence as Presence, onDuty: isOnDuty(u, now) };
}

export const PresenceInput = z.object({ presence: z.enum(PRESENCES) });

/** Nhân viên bật tắt Đang trực / Tạm vắng (nút ở góc trên hộp thư) */
export async function setPresence(tx: Tx, tenantId: string, userId: string, raw: unknown, actor: Actor, now = new Date()) {
  const { presence } = PresenceInput.parse(raw);
  const before = await tx.selectFrom('users').select('presence').where('id', '=', userId).executeTakeFirstOrThrow();
  await tx.updateTable('users').set({ presence, last_seen_at: now }).where('id', '=', userId).execute();
  if (before.presence !== presence) await audit(tx, tenantId, actor, 'user.presence', 'user', userId, { presence: before.presence }, { presence });
  return myPresence(tx, userId, now);
}

/** Ai đang trực (chấm xanh ở danh sách nhân viên và ô chuyển hội thoại) */
export async function onDutyUserIds(tx: Tx, now = new Date()) {
  const rows = await tx.selectFrom('users').select('id').where('presence', '=', 'on_duty').where('last_seen_at', '>=', onDutySince(now)).execute();
  return rows.map((r) => r.id);
}
