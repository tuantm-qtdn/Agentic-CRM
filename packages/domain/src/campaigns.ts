import type { Actor } from '@crm/contracts';
import { newId, sql, type Tx } from '@crm/db';
import { z } from 'zod';
import { audit } from './audit';
import { queueEmail, type EmailLinks } from './email';
import { invalid, notFound } from './errors';
import { json } from './json';
import { SegmentFilter, segmentWhere } from './segments';
import { queueSms, templateParams } from './sms';

/**
 * M10 Marketing: chiến dịch SMS/email gửi theo phân khúc, chia A/B, lên lịch.
 * - Người nhận chốt lúc bấm gửi: chỉ khách có SĐT/email và đang đồng ý nhận tin (mục đích của mẫu) ở kênh đó.
 * - Worker gửi dần theo lô qua cổng SMS/email; tin chăm sóc, quảng cáo chỉ gửi 8h–21h giờ Việt Nam.
 * - Không dùng mẫu giao dịch cho chiến dịch (giao dịch là tin về đơn của chính khách).
 */
export const CAMPAIGN_CHANNELS = ['sms', 'email'] as const;
export const CAMPAIGN_MAX_RECIPIENTS = 50_000;
/** Khung giờ gửi tin chăm sóc, quảng cáo (giờ Việt Nam). */
export const CAMPAIGN_WINDOW = { from: 8, to: 21 };
const AUTO_PARAMS = new Set(['shop', 'name']);

export const CampaignInput = z.object({
  name: z.string().trim().min(1, 'Nhập tên chiến dịch').max(200),
  channel: z.enum(CAMPAIGN_CHANNELS),
  segmentId: z.string().uuid().nullable().optional(),
  filter: SegmentFilter.default({}),
  templateId: z.string().uuid({ message: 'Chọn mẫu tin' }),
  templateBId: z.string().uuid().nullable().optional(),
  /** % người nhận nhận mẫu B (A/B test) */
  splitB: z.number().int().min(0).max(90).default(0),
  params: z.record(z.string().max(40), z.union([z.string().max(500), z.number()])).default({}),
}).refine((v) => !v.templateBId || v.splitB > 0, { message: 'Chọn tỷ lệ gửi mẫu B', path: ['splitB'] })
  .refine((v) => !v.templateBId || v.templateBId !== v.templateId, { message: 'Mẫu B phải khác mẫu A', path: ['templateBId'] });
export type CampaignInput = z.infer<typeof CampaignInput>;

type Tpl = { id: string; name: string; purpose: string; active: boolean; body: string; subject?: string };

async function loadTemplate(tx: Tx, channel: string, id: string): Promise<Tpl> {
  const t = channel === 'sms'
    ? await tx.selectFrom('sms_templates').select(['id', 'name', 'purpose', 'active', 'body']).where('id', '=', id).executeTakeFirst()
    : await tx.selectFrom('email_templates').select(['id', 'name', 'purpose', 'active', 'body', 'subject']).where('id', '=', id).executeTakeFirst();
  if (!t || !t.active) throw notFound('mẫu tin');
  if (t.purpose === 'transactional') throw invalid(`Mẫu "${t.name}" là tin giao dịch, không dùng cho chiến dịch. Chọn mẫu chăm sóc hoặc quảng cáo`);
  return t as Tpl;
}

/** Kiểm tra mẫu A, B cùng mục đích và đủ tham số (shop, name tự điền). */
async function checkTemplates(tx: Tx, b: CampaignInput) {
  const a = await loadTemplate(tx, b.channel, b.templateId);
  const bb = b.templateBId ? await loadTemplate(tx, b.channel, b.templateBId) : null;
  if (bb && bb.purpose !== a.purpose) throw invalid('Mẫu A và B phải cùng mục đích (chăm sóc hoặc quảng cáo)');
  for (const t of [a, bb]) {
    if (!t) continue;
    const need = templateParams(`${t.subject ?? ''} ${t.body}`).filter((k) => !AUTO_PARAMS.has(k!) && !k!.startsWith('khach.') && (b.params[k!] === undefined || b.params[k!] === ''));
    if (need.length) throw invalid(`Mẫu "${t.name}" cần giá trị cho: ${need.join(', ')}`);
  }
  return { purpose: a.purpose as 'care' | 'marketing', a, b: bb };
}

async function filterOf(tx: Tx, b: Pick<CampaignInput, 'segmentId' | 'filter'>): Promise<SegmentFilter> {
  if (!b.segmentId) return b.filter ?? {};
  const s = await tx.selectFrom('segments').select('filter').where('id', '=', b.segmentId).executeTakeFirst();
  if (!s) throw notFound('phân khúc');
  return SegmentFilter.parse(s.filter ?? {});
}

/** Điều kiện "đang đồng ý" (bản ghi mới nhất theo kênh và mục đích là đồng ý). */
const consentGranted = (channel: string, purpose: string) => sql<boolean>`(select cs.granted from consents cs
  where cs.contact_id = contacts.id and cs.channel = ${channel} and cs.purpose = ${purpose} order by cs.recorded_at desc limit 1) is true`;
const hasAddress = (channel: string) => channel === 'sms' ? sql<boolean>`coalesce(contacts.phone, '') <> ''` : sql<boolean>`coalesce(contacts.email, '') <> ''`;

/** Đếm người nhận: trong phân khúc, có SĐT/email, đang đồng ý nhận tin (không tính khách mẫu). */
export async function campaignAudience(tx: Tx, raw: unknown) {
  const b = z.object({ channel: z.enum(CAMPAIGN_CHANNELS), segmentId: z.string().uuid().nullable().optional(), filter: SegmentFilter.default({}), templateId: z.string().uuid().optional() }).parse(raw);
  const f = await filterOf(tx, b);
  const purpose = b.templateId ? (await loadTemplate(tx, b.channel, b.templateId)).purpose : 'marketing';
  const r = await tx.selectFrom('contacts').where('contacts.deleted_at', 'is', null).where(segmentWhere(f)).where(notSample)
    .select([
      sql<string>`count(*)`.as('segment'),
      sql<string>`count(*) filter (where ${hasAddress(b.channel)})`.as('reachable'),
      sql<string>`count(*) filter (where ${hasAddress(b.channel)} and ${consentGranted(b.channel, purpose)})`.as('eligible'),
    ]).executeTakeFirstOrThrow();
  // R4: khách mẫu đủ điều kiện, chỉ dùng để chạy thử (không gửi tin thật) khi chưa có khách thật nào nhận được
  const sample = await tx.selectFrom('contacts').where('contacts.deleted_at', 'is', null).where(segmentWhere(f)).where(sql<boolean>`not ${notSample}`)
    .where(hasAddress(b.channel)).where(consentGranted(b.channel, purpose)).select(sql<string>`count(*)`.as('n')).executeTakeFirstOrThrow();
  return { purpose, segment: Number(r.segment), reachable: Number(r.reachable), eligible: Number(r.eligible), sampleEligible: Number(sample.n) };
}

const notSample = sql<boolean>`not exists (select 1 from sample_records sr where sr.table_name = 'contacts' and sr.record_id = contacts.id)`;

export async function createCampaign(tx: Tx, tenantId: string, raw: unknown, actor: Actor) {
  const b = CampaignInput.parse(raw);
  await checkTemplates(tx, b);
  const id = newId();
  await tx.insertInto('campaigns').values({
    tenant_id: tenantId, id, name: b.name, channel: b.channel, segment_id: b.segmentId ?? null, filter: json(b.segmentId ? {} : b.filter),
    template_id: b.templateId, template_b_id: b.templateBId ?? null, split_b: b.templateBId ? b.splitB : 0, params: json(b.params),
    created_by: actor.type === 'user' ? actor.id : null,
  }).execute();
  await audit(tx, tenantId, actor, 'campaign.create', 'campaigns', id, null, { name: b.name, channel: b.channel });
  return getCampaign(tx, id);
}

export async function updateCampaign(tx: Tx, tenantId: string, id: string, raw: unknown, actor: Actor) {
  const c = await rawCampaign(tx, id);
  if (c.status !== 'draft') throw invalid('Chỉ sửa được chiến dịch nháp. Chiến dịch đã lên lịch thì hủy rồi tạo lại');
  const b = CampaignInput.parse(raw);
  if (b.channel !== c.channel) throw invalid('Không đổi được kênh của chiến dịch');
  await checkTemplates(tx, b);
  await tx.updateTable('campaigns').set({
    name: b.name, segment_id: b.segmentId ?? null, filter: json(b.segmentId ? {} : b.filter), template_id: b.templateId, template_b_id: b.templateBId ?? null,
    split_b: b.templateBId ? b.splitB : 0, params: json(b.params), updated_at: new Date(),
  }).where('id', '=', id).execute();
  await audit(tx, tenantId, actor, 'campaign.update', 'campaigns', id, { name: c.name }, { name: b.name });
  return getCampaign(tx, id);
}

export async function deleteCampaign(tx: Tx, tenantId: string, id: string, actor: Actor) {
  const c = await rawCampaign(tx, id);
  if (c.status !== 'draft') throw invalid('Chỉ xóa được chiến dịch nháp');
  await tx.deleteFrom('campaigns').where('id', '=', id).execute();
  await audit(tx, tenantId, actor, 'campaign.delete', 'campaigns', id, { name: c.name }, null);
  return { ok: true };
}

async function rawCampaign(tx: Tx, id: string) {
  const c = await tx.selectFrom('campaigns').selectAll().where('id', '=', id).executeTakeFirst();
  if (!c) throw notFound('chiến dịch');
  return c;
}

export const LaunchInput = z.object({
  /** Gửi lúc nào; bỏ trống = gửi ngay (trong khung giờ cho phép) */
  sendAt: z.string().datetime({ offset: true }).nullable().optional(),
});

/**
 * Bấm gửi hoặc lên lịch: chốt danh sách người nhận đủ điều kiện, chia A/B ngẫu nhiên theo tỷ lệ.
 * `links` cần cho email (link theo dõi, link hủy nhận tin ký sẵn cho từng khách).
 */
export async function launchCampaign(tx: Tx, tenantId: string, id: string, raw: unknown, actor: Actor, links?: EmailLinks, now = new Date()) {
  const { sendAt } = LaunchInput.parse(raw ?? {});
  const c = await rawCampaign(tx, id);
  if (c.status !== 'draft') throw invalid('Chiến dịch đã được gửi hoặc lên lịch');
  const at = sendAt ? new Date(sendAt) : now;
  if (at.getTime() < now.getTime() - 60_000) throw invalid('Thời điểm gửi đã qua');
  if (c.channel === 'email' && !links) throw invalid('Thiếu cấu hình link theo dõi email');
  const input = CampaignInput.parse({ name: c.name, channel: c.channel, segmentId: c.segment_id, filter: c.filter, templateId: c.template_id, templateBId: c.template_b_id, splitB: c.split_b || (c.template_b_id ? 1 : 0), params: c.params });
  const { purpose } = await checkTemplates(tx, input);
  const f = await filterOf(tx, input);

  const audience = await campaignAudience(tx, { channel: c.channel, segmentId: c.segment_id, filter: c.filter, templateId: c.template_id });
  // Chưa có khách thật nào nhận được nhưng có khách mẫu: chạy thử (đi đủ các bước, không gửi tin thật)
  const rehearsal = audience.eligible === 0 && audience.sampleEligible > 0;
  if (audience.eligible === 0 && !rehearsal) throw invalid('Không có khách nào đủ điều kiện nhận (có SĐT/email và đang đồng ý nhận tin)');
  if (audience.eligible > CAMPAIGN_MAX_RECIPIENTS) throw invalid(`Tối đa ${CAMPAIGN_MAX_RECIPIENTS.toLocaleString('vi-VN')} người nhận mỗi chiến dịch, hãy thu hẹp phân khúc`);

  const rows = await tx.selectFrom('contacts').select('contacts.id').where('contacts.deleted_at', 'is', null).where(segmentWhere(f)).where(rehearsal ? sql<boolean>`not ${notSample}` : notSample)
    .where(hasAddress(c.channel)).where(consentGranted(c.channel, purpose)).orderBy(sql`random()`).execute();
  const nB = c.template_b_id ? Math.round((rows.length * c.split_b) / 100) : 0;
  for (let i = 0; i < rows.length; i += 1000) {
    await tx.insertInto('campaign_recipients').values(rows.slice(i, i + 1000).map((r, j) => ({
      tenant_id: tenantId, id: newId(), campaign_id: id, contact_id: r.id, variant: i + j < nB ? 'B' : 'A',
      unsubscribe_url: c.channel === 'email' ? links!.unsubscribeUrl(r.id) : null,
    }))).onConflict((oc) => oc.doNothing()).execute();
  }
  await tx.updateTable('campaigns').set({
    status: 'scheduled', send_at: at, total: rows.length, track_base: c.channel === 'email' ? links!.trackBase : null, updated_at: new Date(),
    excluded: json({ noAddress: audience.segment - audience.reachable, noConsent: audience.reachable - audience.eligible, ...(rehearsal && { rehearsal: true }) }),
  }).where('id', '=', id).execute();
  await audit(tx, tenantId, actor, 'campaign.launch', 'campaigns', id, null, { recipients: rows.length, sendAt: at.toISOString(), variantB: nB });
  return getCampaign(tx, id);
}

/** Hủy chiến dịch đang chờ hoặc đang gửi: người nhận chưa gửi thì bỏ qua. */
export async function cancelCampaign(tx: Tx, tenantId: string, id: string, actor: Actor) {
  const c = await rawCampaign(tx, id);
  if (!['scheduled', 'sending'].includes(c.status)) throw invalid('Chiến dịch không ở trạng thái chờ hoặc đang gửi');
  await tx.updateTable('campaign_recipients').set({ status: 'skipped', error: 'Chiến dịch đã hủy', processed_at: new Date() }).where('campaign_id', '=', id).where('status', '=', 'pending').execute();
  await tx.updateTable('campaigns').set({ status: 'cancelled', finished_at: new Date(), updated_at: new Date() }).where('id', '=', id).execute();
  await audit(tx, tenantId, actor, 'campaign.cancel', 'campaigns', id, { status: c.status }, { status: 'cancelled' });
  return getCampaign(tx, id);
}

const vnHour = (d: Date) => (d.getUTCHours() + 7) % 24;
export const inCampaignWindow = (d: Date) => vnHour(d) >= CAMPAIGN_WINDOW.from && vnHour(d) < CAMPAIGN_WINDOW.to;

/**
 * Gửi một lô cho các chiến dịch đến giờ (gọi từ worker theo từng tenant). Ngoài khung giờ thì chờ.
 * Mỗi người nhận đi qua queueSms/queueEmail nên vẫn kiểm tra lại đồng ý ngay lúc gửi (khách có thể vừa từ chối).
 */
export async function runCampaigns(tx: Tx, tenantId: string, now = new Date(), batch = 200) {
  if (!inCampaignWindow(now)) return { sent: 0, waiting: true };
  const due = await tx.selectFrom('campaigns').selectAll().where('status', 'in', ['scheduled', 'sending']).where('send_at', '<=', now).orderBy('send_at').limit(5).execute();
  const actor: Actor = { type: 'system', id: 'campaign' };
  let sent = 0;
  for (const c of due) {
    if (c.status === 'scheduled') await tx.updateTable('campaigns').set({ status: 'sending', started_at: now }).where('id', '=', c.id).execute();
    const pending = await tx.selectFrom('campaign_recipients').selectAll().where('campaign_id', '=', c.id).where('status', '=', 'pending')
      .orderBy('id').limit(batch).forUpdate().skipLocked().execute();
    const rehearsal = (c.excluded as { rehearsal?: boolean } | null)?.rehearsal === true;
    for (const r of pending) {
      if (rehearsal) {
        await tx.updateTable('campaign_recipients').set({ status: 'skipped', error: 'Chạy thử với khách mẫu: không gửi tin thật', processed_at: now }).where('id', '=', r.id).execute();
        continue;
      }
      const templateId = r.variant === 'B' && c.template_b_id ? c.template_b_id : c.template_id;
      const body = { contactId: r.contact_id, templateId, params: c.params as Record<string, string | number>, ref: { type: 'campaign', id: c.id } };
      let status: 'queued' | 'skipped' | 'failed' = 'queued', messageId: string | null = null, error: string | null = null;
      // Lỗi một khách không làm hỏng cả lô: mỗi người nhận một savepoint
      await sql`savepoint campaign_rcpt`.execute(tx);
      try {
        const m = c.channel === 'sms'
          ? await queueSms(tx, tenantId, body, actor, { source: 'system', now })
          : await queueEmail(tx, tenantId, body, actor, { trackBase: c.track_base ?? '', unsubscribeUrl: () => r.unsubscribe_url ?? null }, { source: 'system', now });
        await sql`release savepoint campaign_rcpt`.execute(tx);
        messageId = m.id;
        if (m.status === 'skipped') { status = 'skipped'; error = m.error ?? null; }
      } catch (e) {
        await sql`rollback to savepoint campaign_rcpt`.execute(tx);
        status = 'failed'; error = (e as Error).message.slice(0, 300);
      }
      await tx.updateTable('campaign_recipients').set({ status, message_id: messageId, error, processed_at: now }).where('id', '=', r.id).execute();
      if (status === 'queued') sent++;
    }
    const left = await tx.selectFrom('campaign_recipients').select(sql<string>`count(*)`.as('n')).where('campaign_id', '=', c.id).where('status', '=', 'pending').executeTakeFirstOrThrow();
    if (Number(left.n) === 0) await tx.updateTable('campaigns').set({ status: 'done', finished_at: now, updated_at: now }).where('id', '=', c.id).execute();
  }
  return { sent, waiting: false };
}

// ===== Đọc, thống kê =====

export const CampaignFilter = z.object({ status: z.enum(['draft', 'scheduled', 'sending', 'done', 'cancelled']).optional(), channel: z.enum(CAMPAIGN_CHANNELS).optional() });

export async function listCampaigns(tx: Tx, raw: unknown = {}) {
  const f = CampaignFilter.parse(raw ?? {});
  let q = tx.selectFrom('campaigns').selectAll();
  if (f.status) q = q.where('status', '=', f.status);
  if (f.channel) q = q.where('channel', '=', f.channel);
  const rows = await q.orderBy('created_at', 'desc').limit(200).execute();
  const stats = await variantStats(tx, rows.map((r) => r.id));
  return rows.map((r) => ({ ...r, stats: sumVariants(stats.get(r.id) ?? []) }));
}

export async function getCampaign(tx: Tx, id: string) {
  const c = await rawCampaign(tx, id);
  const v = (await variantStats(tx, [id])).get(id) ?? [];
  const tplTable = c.channel === 'sms' ? 'sms_templates' : 'email_templates';
  const tpls = await tx.selectFrom(tplTable).select(['id', 'name']).where('id', 'in', [c.template_id, ...(c.template_b_id ? [c.template_b_id] : [])]).execute();
  const name = (tid: string | null | undefined) => tpls.find((t) => t.id === tid)?.name ?? null;
  const segment = c.segment_id ? await tx.selectFrom('segments').select(['id', 'name']).where('id', '=', c.segment_id).executeTakeFirst() : null;
  return { ...c, template_name: name(c.template_id), template_b_name: name(c.template_b_id), segment_name: segment?.name ?? null, stats: sumVariants(v), variants: v, winner: abWinner(c.channel, v) };
}

export interface VariantStat { variant: string; recipients: number; pending: number; queued: number; skipped: number; failed: number; sent: number; delivered: number; opened: number; clicked: number }

/** Số liệu theo biến thể A/B: lấy trạng thái thật từ bảng tin SMS/email (không lưu sẵn). */
async function variantStats(tx: Tx, ids: string[]): Promise<Map<string, VariantStat[]>> {
  const out = new Map<string, VariantStat[]>();
  if (!ids.length) return out;
  const rows = await tx.selectFrom('campaign_recipients as r')
    .leftJoin('sms_messages as s', 's.id', 'r.message_id')
    .leftJoin('email_messages as e', 'e.id', 'r.message_id')
    .where('r.campaign_id', 'in', ids)
    .select([
      'r.campaign_id', 'r.variant',
      sql<string>`count(*)`.as('recipients'),
      sql<string>`count(*) filter (where r.status = 'pending')`.as('pending'),
      sql<string>`count(*) filter (where r.status = 'queued')`.as('queued'),
      sql<string>`count(*) filter (where r.status = 'skipped' or coalesce(s.status, e.status) = 'skipped')`.as('skipped'),
      sql<string>`count(*) filter (where r.status = 'failed' or coalesce(s.status, e.status) in ('failed', 'bounced'))`.as('failed'),
      sql<string>`count(*) filter (where coalesce(s.status, e.status) in ('sent', 'delivered'))`.as('sent'),
      sql<string>`count(*) filter (where coalesce(s.status, e.status) = 'delivered')`.as('delivered'),
      sql<string>`count(*) filter (where e.open_count > 0)`.as('opened'),
      sql<string>`count(*) filter (where e.click_count > 0)`.as('clicked'),
    ]).groupBy(['r.campaign_id', 'r.variant']).orderBy('r.variant').execute();
  for (const r of rows) {
    const list = out.get(r.campaign_id) ?? [];
    list.push({ variant: r.variant, recipients: +r.recipients, pending: +r.pending, queued: +r.queued, skipped: +r.skipped, failed: +r.failed, sent: +r.sent, delivered: +r.delivered, opened: +r.opened, clicked: +r.clicked });
    out.set(r.campaign_id, list);
  }
  return out;
}

function sumVariants(v: VariantStat[]): Omit<VariantStat, 'variant'> {
  const z = { recipients: 0, pending: 0, queued: 0, skipped: 0, failed: 0, sent: 0, delivered: 0, opened: 0, clicked: 0 };
  for (const x of v) for (const k of Object.keys(z) as (keyof typeof z)[]) z[k] += x[k];
  return z;
}

/**
 * Bên thắng A/B: email so tỷ lệ click rồi tỷ lệ mở; SMS so tỷ lệ đến máy. Cần mỗi bên ít nhất 20 tin đã gửi
 * và chênh ít nhất 2 điểm % mới kết luận, không thì "chưa rõ".
 */
export function abWinner(channel: string, v: VariantStat[]): { variant: 'A' | 'B' | null; metric: string; note: string } | null {
  const a = v.find((x) => x.variant === 'A'), b = v.find((x) => x.variant === 'B');
  if (!a || !b) return null;
  const rate = (x: VariantStat, k: 'clicked' | 'opened' | 'delivered') => (x.sent ? (x[k] / x.sent) * 100 : 0);
  if (a.sent < 20 || b.sent < 20) return { variant: null, metric: '', note: 'Chưa đủ tin để so sánh (mỗi mẫu cần ít nhất 20 tin đã gửi)' };
  const metrics: ('clicked' | 'opened' | 'delivered')[] = channel === 'email' ? ['clicked', 'opened'] : ['delivered'];
  const label = { clicked: 'tỷ lệ bấm link', opened: 'tỷ lệ mở', delivered: 'tỷ lệ đến máy' };
  for (const m of metrics) {
    const ra = rate(a, m), rb = rate(b, m);
    if (Math.abs(ra - rb) >= 2) {
      const w = ra > rb ? 'A' : 'B';
      return { variant: w, metric: m, note: `Mẫu ${w} có ${label[m]} cao hơn (${ra.toFixed(1)}% so với ${rb.toFixed(1)}%)` };
    }
  }
  return { variant: null, metric: metrics[0]!, note: 'Hai mẫu chênh nhau chưa đáng kể' };
}

/** Người nhận của chiến dịch (lọc theo trạng thái/biến thể), kèm tên khách và trạng thái tin. */
export async function campaignRecipients(tx: Tx, id: string, raw: unknown = {}) {
  const f = z.object({ status: z.enum(['pending', 'queued', 'skipped', 'failed']).optional(), variant: z.enum(['A', 'B']).optional() }).parse(raw ?? {});
  let q = tx.selectFrom('campaign_recipients as r').innerJoin('contacts as c', 'c.id', 'r.contact_id')
    .leftJoin('sms_messages as s', 's.id', 'r.message_id').leftJoin('email_messages as e', 'e.id', 'r.message_id')
    .where('r.campaign_id', '=', id)
    .select(['r.id', 'r.contact_id', 'c.full_name', 'c.phone', 'c.email', 'r.variant', 'r.status', 'r.error', 'r.processed_at',
      sql<string | null>`coalesce(s.status, e.status)`.as('message_status'), 'e.open_count', 'e.click_count']);
  if (f.status) q = q.where('r.status', '=', f.status);
  if (f.variant) q = q.where('r.variant', '=', f.variant);
  return q.orderBy('r.processed_at', 'desc').limit(500).execute();
}

