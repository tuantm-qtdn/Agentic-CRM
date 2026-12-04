import { createHmac, timingSafeEqual } from 'node:crypto';
import { createEvent, Topics, type Actor } from '@crm/contracts';
import { newId, sql, type Tx } from '@crm/db';
import { enqueue } from '@crm/kafka';
import { z } from 'zod';
import { addTimeline } from './contacts';
import { invalid } from './errors';
import { json } from './json';
import { removeVietnameseTones } from './phone';

export type Purpose = 'transactional' | 'care' | 'marketing';
/** Kênh ghi nhận đồng ý (M13). */
export const CONSENT_CHANNELS = ['sms', 'email', 'zalo', 'messenger', 'call'] as const;
export type ConsentChannel = (typeof CONSENT_CHANNELS)[number];
/** Nguồn bằng chứng đồng ý. */
export const CONSENT_SOURCES = ['web_form', 'chat', 'call', 'in_person', 'import', 'unsubscribe_link', 'keyword', 'staff', 'merge', 'dsr', 'agent'] as const;

const CHANNEL_LABEL: Record<string, string> = { sms: 'SMS', email: 'Email', zalo: 'Zalo', messenger: 'Messenger', call: 'Gọi điện' };
const PURPOSE_LABEL: Record<string, string> = { transactional: 'giao dịch', care: 'chăm sóc', marketing: 'quảng cáo' };

/**
 * Ghi nhận đồng ý hoặc từ chối có bằng chứng (Luật BVDLCN): thời điểm, kênh, mục đích, nguồn, người ghi.
 * Bảng chỉ thêm dòng; trạng thái hiện tại là dòng mới nhất của mỗi cặp kênh, mục đích.
 */
export async function recordConsent(tx: Tx, tenantId: string, p: {
  contactId: string; channel: string; purpose: Purpose; granted: boolean; source: string; evidence?: Record<string, unknown>; recordedBy?: string | null; actor?: Actor
}) {
  const id = newId();
  await tx.insertInto('consents').values({
    tenant_id: tenantId, id, contact_id: p.contactId, channel: p.channel, purpose: p.purpose, granted: p.granted, source: p.source,
    evidence: json(p.evidence ?? {}), recorded_by: p.recordedBy ?? null,
  }).execute();
  if (p.actor) {
    await addTimeline(tx, tenantId, p.contactId, p.granted ? 'consent.granted' : 'consent.withdrawn',
      `${p.granted ? 'Đồng ý' : 'Từ chối'} nhận tin ${PURPOSE_LABEL[p.purpose] ?? p.purpose} qua ${CHANNEL_LABEL[p.channel] ?? p.channel}`, p.actor, id);
    const topic = p.granted ? Topics.ConsentGranted : Topics.ConsentWithdrawn;
    await enqueue(tx, topic, createEvent({ type: topic, tenantId, actor: p.actor, data: { contactId: p.contactId, channel: p.channel, purpose: p.purpose, source: p.source } }));
  }
  return id;
}

/**
 * Được gửi không? Tin giao dịch (đơn, thanh toán) dựa trên hợp đồng nên cho phép trừ khi khách đã từ chối;
 * chăm sóc/marketing cần đồng ý gần nhất là "có".
 */
export async function canContact(tx: Tx, contactId: string, channel: string, purpose: Purpose): Promise<boolean> {
  const last = await tx.selectFrom('consents').select(['granted']).where('contact_id', '=', contactId).where('channel', '=', channel).where('purpose', '=', purpose)
    .orderBy('recorded_at', 'desc').executeTakeFirst();
  if (purpose === 'transactional') return last?.granted !== false;
  return last?.granted === true;
}

export const RecordConsentInput = z.object({
  channel: z.enum(CONSENT_CHANNELS),
  purpose: z.enum(['transactional', 'care', 'marketing']),
  granted: z.boolean(),
  source: z.enum(CONSENT_SOURCES).default('staff'),
  /** Ghi đồng ý cần mô tả bằng chứng (ví dụ "khách đồng ý qua cuộc gọi 10:15, có ghi âm"); rút đồng ý không cần. */
  evidenceNote: z.string().trim().max(500).optional(),
}).refine((v) => !v.granted || (v.evidenceNote && v.evidenceNote.length >= 5), { message: 'Ghi đồng ý cần mô tả bằng chứng', path: ['evidenceNote'] });

/** Rút đồng ý chăm sóc và quảng cáo ở một kênh hoặc mọi kênh; có hiệu lực ngay, tin giao dịch vẫn gửi. */
export async function withdrawMarketing(tx: Tx, tenantId: string, contactId: string, channel: ConsentChannel | 'all', source: string, actor: Actor, evidence: Record<string, unknown> = {}) {
  const channels = channel === 'all' ? [...CONSENT_CHANNELS] : [channel];
  for (const ch of channels) for (const purpose of ['care', 'marketing'] as const) {
    await recordConsent(tx, tenantId, { contactId, channel: ch, purpose, granted: false, source, evidence, recordedBy: actor.type === 'user' ? actor.id : null, actor });
  }
}

/** Lịch sử đồng ý của khách, mới nhất trước. */
export type ConsentRow = { id: string; channel: string; purpose: string; granted: boolean; source: string; evidence: unknown; recorded_at: Date; recorded_by_name: string | null };
export async function consentHistory(tx: Tx, contactId: string): Promise<ConsentRow[]> {
  return tx.selectFrom('consents').leftJoin('users as u', 'u.id', 'consents.recorded_by')
    .select(['consents.id', 'channel', 'purpose', 'granted', 'source', 'evidence', 'recorded_at', 'u.full_name as recorded_by_name'])
    .where('contact_id', '=', contactId).orderBy('recorded_at', 'desc').limit(200).execute();
}

/** Tỷ lệ khách đang đồng ý quảng cáo theo kênh (báo cáo M13). */
export async function marketingConsentRates(tx: Tx) {
  const r = await sql<{ channel: string; granted: string }>`
    select channel, count(*) filter (where granted) as granted from (
      select distinct on (contact_id, channel) channel, granted from consents where purpose = 'marketing' order by contact_id, channel, recorded_at desc
    ) x group by channel`.execute(tx);
  return r.rows.map((x) => ({ channel: x.channel, granted: Number(x.granted) }));
}

// ---------- Từ khóa hủy nhận tin trong chat ----------

const OPT_OUT = new Set(['huy', 'stop', 'huy dang ky', 'huy nhan tin', 'khong nhan tin', 'tu choi nhan tin', 'unsubscribe']);

/** Tin nhắn khách gửi là lệnh hủy nhận tin ("HỦY", "STOP"...). Chỉ khớp cả tin, tránh hiểu nhầm "hủy đơn". */
export function isOptOutText(text: string): boolean {
  const t = removeVietnameseTones(text).toLowerCase().replace(/[^a-z ]/g, ' ').replace(/\s+/g, ' ').trim();
  return OPT_OUT.has(t);
}

// ---------- Link hủy đăng ký trong email/SMS (Q6: MVP) ----------

const b64 = (b: Buffer) => b.toString('base64url');

/** Tạo mã hủy đăng ký cho một khách, một kênh (ký HMAC, không hết hạn, không lộ thông tin khách). */
export function createUnsubscribeToken(secret: string, tenantId: string, contactId: string, channel: ConsentChannel) {
  const body = `${tenantId}.${contactId}.${channel}`;
  const sig = createHmac('sha256', secret).update(body).digest().subarray(0, 16);
  return `${b64(Buffer.from(body))}.${b64(sig)}`;
}

export function verifyUnsubscribeToken(secret: string, token: string): { tenantId: string; contactId: string; channel: ConsentChannel } {
  const [bodyB64, sigB64] = token.split('.');
  if (!bodyB64 || !sigB64) throw invalid('Link hủy đăng ký không hợp lệ');
  const body = Buffer.from(bodyB64, 'base64url').toString();
  const expect = createHmac('sha256', secret).update(body).digest().subarray(0, 16);
  const got = Buffer.from(sigB64, 'base64url');
  if (got.length !== expect.length || !timingSafeEqual(got, expect)) throw invalid('Link hủy đăng ký không hợp lệ');
  const [tenantId, contactId, channel] = body.split('.');
  if (!tenantId || !contactId || !(CONSENT_CHANNELS as readonly string[]).includes(channel ?? '')) throw invalid('Link hủy đăng ký không hợp lệ');
  return { tenantId, contactId, channel: channel as ConsentChannel };
}
