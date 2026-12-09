import { sql, withSystem, withTenant, type Db } from '@crm/db';
import { inCampaignWindow, runCampaigns, autoMergeDuplicates, purgeWebhookLogs, expireStaleHolds, expireQueueOffers, flagOverdueDsr, scanDuplicates, sendMorningSummaries, sweepInbox, sweepLeadSla, sweepStaleRingingCalls, sweepTicketSla, sweepWorkReminders, weeklyInsightDigest, tenantsNeedingWorkSweep } from '@crm/domain';
import type { Logger } from '@crm/observability';
import { loop } from './deps';
import { sweepCollections } from './collections-agent';
import { fireDueSchedules } from './workflow';
import { sweepAllMarketplaces } from './marketplace-sync';

/**
 * Việc định kỳ (một bản chạy duy nhất nhờ pg advisory lock, có thể chạy nhiều replica để HA):
 * - đánh dấu lượt chạy agent bị treo (> 10 phút) là failed;
 * - hết hạn yêu cầu duyệt quá 24 giờ;
 * - báo phiếu yêu cầu dữ liệu cá nhân quá hạn;
 * - lead quá hạn liên hệ đầu: nhắc rồi giao lại theo cấu hình của cửa hàng (M3);
 * - hộp thư: nhắc hạn phản hồi, tự trả lại AI, tự đóng hội thoại im lặng (M4);
 * - giữ chỗ căn hết hạn thì trả căn (gói bất động sản, Q2);
 * - công việc, lịch hẹn (M7): nhắc trước hạn, báo trễ cho trưởng nhóm, nhắc khách qua ZNS/SMS, tóm tắt buổi sáng;
 * - ticket CSKH trễ hạn SLA phản hồi đầu, xử lý xong: báo người xử lý và quản lý (M11);
 * - sáng thứ Hai từ 8 giờ: A7 gửi chủ, quản lý việc cần chú ý trong tuần (agent Phân tích bật) (M9);
 * - 2 giờ sáng (giờ Việt Nam) quét cặp hồ sơ khách trùng của mọi cửa hàng (M2);
 * - 8 giờ sáng: A3 tạo việc nhắc thu tiền, gọi lại báo giá sắp hết hạn.
 */
const NIGHTLY_HOUR = Number(process.env.DUPLICATE_SCAN_HOUR ?? 2);
const REMINDER_HOUR = Number(process.env.COLLECTIONS_HOUR ?? 8);
/** Ngày theo giờ Việt Nam (YYYY-MM-DD) và giờ hiện tại. */
const vnNow = () => { const d = new Date(Date.now() + 7 * 3_600_000); return { day: d.toISOString().slice(0, 10), hour: d.getUTCHours(), dow: d.getUTCDay() }; };
export function startScheduler(db: Db, log: Logger, everyMs = Number(process.env.SCHEDULER_INTERVAL_MS ?? 60_000)) {
  let scannedDay = '';
  let remindedDay = '';
  let digestDay = '';
  let lastMarketplacePull = 0;
  return loop('scheduler', log, async () => {
    await db.transaction().execute(async (tx) => {
      const lock = await sql<{ ok: boolean }>`select pg_try_advisory_xact_lock(424242) as ok`.execute(tx);
      if (!lock.rows[0]?.ok) return;
      const stale = await sql`update agent_runs set status = 'failed', finished_at = now() where status = 'running' and started_at < now() - interval '10 minutes'`.execute(tx);
      // Yêu cầu duyệt của agent quá hạn (M8: hạn đặt trong Agent Studio, bản ghi cũ không có hạn thì 24 giờ): lượt chạy chuyển người
      const expired = await sql`with x as (update approval_requests set status = 'expired', decided_at = now()
          where status = 'pending' and source = 'agent' and coalesce(due_at, created_at + interval '24 hours') < now() returning tenant_id, run_id)
        update agent_runs r set status = 'handed_off', finished_at = now(), output = '{"error":"Hết hạn chờ duyệt"}'::jsonb
        from x where r.tenant_id = x.tenant_id and r.id = x.run_id and r.status = 'waiting_approval'`.execute(tx);
      // Phiếu yêu cầu của khách quá hạn: phát sự kiện một lần để báo người phụ trách (M13)
      const overdue = await flagOverdueDsr(tx);
      if (overdue) log.warn({ overdue }, 'phiếu yêu cầu dữ liệu cá nhân quá hạn');
      if (Number(stale.numAffectedRows ?? 0) + Number(expired.numAffectedRows ?? 0) > 0) log.info({ stale: Number(stale.numAffectedRows), expired: Number(expired.numAffectedRows) }, 'scheduler dọn dẹp');
    });
    // Workflow theo lịch (M18): khóa riêng để một bản chạy duy nhất
    await db.transaction().execute(async (tx) => {
      const lock = await sql<{ ok: boolean }>`select pg_try_advisory_xact_lock(424244) as ok`.execute(tx);
      if (lock.rows[0]?.ok) await fireDueSchedules({ db, log });
    });
    // Hạn liên hệ đầu của lead (M3): khóa riêng, mỗi cửa hàng một transaction có RLS
    await db.transaction().execute(async (tx) => {
      const lock = await sql<{ ok: boolean }>`select pg_try_advisory_xact_lock(424245) as ok`.execute(tx);
      if (lock.rows[0]?.ok) await sweepAllLeadSla(db, log);
    });
    // Hộp thư (M4): khóa riêng
    await db.transaction().execute(async (tx) => {
      const lock = await sql<{ ok: boolean }>`select pg_try_advisory_xact_lock(424247) as ok`.execute(tx);
      if (lock.rows[0]?.ok) await sweepAllInbox(db, log);
    });
    // Giữ chỗ căn hết hạn: khóa riêng
    await db.transaction().execute(async (tx) => {
      const lock = await sql<{ ok: boolean }>`select pg_try_advisory_xact_lock(424248) as ok`.execute(tx);
      if (lock.rows[0]?.ok) await sweepAllUnitHolds(db, log);
    });
    // Công việc, lịch hẹn (M7): khóa riêng
    await db.transaction().execute(async (tx) => {
      const lock = await sql<{ ok: boolean }>`select pg_try_advisory_xact_lock(424249) as ok`.execute(tx);
      if (lock.rows[0]?.ok) await sweepAllWork(db, log);
    });
    // Chiến dịch marketing (M10): gửi dần theo lô, khóa riêng
    await db.transaction().execute(async (tx) => {
      const lock = await sql<{ ok: boolean }>`select pg_try_advisory_xact_lock(424250) as ok`.execute(tx);
      if (lock.rows[0]?.ok) await sweepAllCampaigns(db, log);
    });
    // Ticket CSKH trễ hạn SLA (M11): khóa riêng
    await db.transaction().execute(async (tx) => {
      const lock = await sql<{ ok: boolean }>`select pg_try_advisory_xact_lock(424251) as ok`.execute(tx);
      if (lock.rows[0]?.ok) await sweepAllTicketSla(db, log);
    });
    // Cuộc gọi đổ chuông quá 2 phút không có sự kiện mới: tính là nhỡ, tạo việc gọi lại
    await db.transaction().execute(async (tx) => {
      const lock = await sql<{ ok: boolean }>`select pg_try_advisory_xact_lock(424253) as ok`.execute(tx);
      if (lock.rows[0]?.ok) await sweepAllStaleCalls(db, log);
    });
    // M12b: kéo bù đơn sàn mỗi 15 phút
    if (Date.now() - lastMarketplacePull >= 15 * 60_000) {
      lastMarketplacePull = Date.now();
      await db.transaction().execute(async (tx) => {
        const lock = await sql<{ ok: boolean }>`select pg_try_advisory_xact_lock(424254) as ok`.execute(tx);
        if (lock.rows[0]?.ok) await sweepAllMarketplaces(db, log);
      });
    }
    const now = vnNow();
    // A3 nhắc việc: một lần mỗi ngày từ 8 giờ (quét lại cũng không tạo trùng việc)
    if (now.hour >= REMINDER_HOUR && remindedDay !== now.day) {
      remindedDay = now.day;
      await db.transaction().execute(async (tx) => {
        const lock = await sql<{ ok: boolean }>`select pg_try_advisory_xact_lock(424246) as ok`.execute(tx);
        if (lock.rows[0]?.ok) await sweepCollections(db, log);
      });
    }
    if (now.dow === 1 && now.hour >= REMINDER_HOUR && digestDay !== now.day) {
      digestDay = now.day;
      await db.transaction().execute(async (tx) => {
        const lock = await sql<{ ok: boolean }>`select pg_try_advisory_xact_lock(424252) as ok`.execute(tx);
        if (lock.rows[0]?.ok) await sendWeeklyDigests(db, log);
      });
    }
    if (now.hour === NIGHTLY_HOUR && scannedDay !== now.day) {
      scannedDay = now.day;
      await db.transaction().execute(async (tx) => {
        // Khóa riêng để nhiều replica không quét cùng lúc; quét lại cũng không tạo trùng (on conflict do nothing)
        const lock = await sql<{ ok: boolean }>`select pg_try_advisory_xact_lock(424243) as ok`.execute(tx);
        if (!lock.rows[0]?.ok) return;
        const found = await scanDuplicates(tx);
        // Cửa hàng bật tự gộp: gộp luôn cặp trùng chắc chắn (SĐT, email)
        let merged = 0;
        const tenants = await tx.selectFrom('tenants').select('id').where('auto_merge_duplicates', '=', true).where('status', '=', 'active').execute();
        for (const t of tenants) merged += await autoMergeDuplicates(tx, t.id);
        // M12c: nhật ký webhook chỉ giữ 30 ngày
        const purged = await purgeWebhookLogs(tx);
        log.info({ found, merged, purged }, 'quét hồ sơ trùng hằng đêm, xoá nhật ký webhook cũ');
      });
    }
    return 0;
  }, everyMs);
}

/** Chiến dịch đến giờ gửi: mỗi cửa hàng một transaction có RLS, mỗi lượt một lô. */
export async function sweepAllCampaigns(db: Db, log: Logger, now = new Date()) {
  if (!inCampaignWindow(now)) return { sent: 0 };
  const tenants = await withSystem(db, (tx) => tx.selectFrom('campaigns').select('tenant_id').distinct().where('status', 'in', ['scheduled', 'sending']).where('send_at', '<=', now).execute());
  let sent = 0;
  for (const t of tenants) {
    try { sent += (await withTenant(db, t.tenant_id, (tx) => runCampaigns(tx, t.tenant_id, now))).sent; }
    catch (err) { log.error({ err, tenantId: t.tenant_id }, 'gửi chiến dịch lỗi'); }
  }
  if (sent) log.info({ sent }, 'chiến dịch đã xếp tin gửi');
  return { sent };
}

/** A7 báo cáo tuần: cửa hàng bật agent Phân tích, mỗi cửa hàng một transaction có RLS (chống gửi trùng trong ngày). */
export async function sendWeeklyDigests(db: Db, log: Logger, now = new Date()) {
  const tenants = await withSystem(db, (tx) => tx.selectFrom('agent_configs').select('tenant_id').where('agent_key', '=', 'analytics').where('autonomy', '!=', 'off').execute());
  let sent = 0;
  for (const t of tenants) {
    try { sent += (await withTenant(db, t.tenant_id, (tx) => weeklyInsightDigest(tx, t.tenant_id, now))).sent; }
    catch (err) { log.error({ err, tenantId: t.tenant_id }, 'báo cáo tuần A7 lỗi'); }
  }
  if (sent) log.info({ sent }, 'A7 đã gửi báo cáo tuần');
  return { sent };
}

/** Cửa hàng có cuộc gọi đổ chuông quá 2 phút không có sự kiện mới, rồi đánh dấu nhỡ trong transaction có RLS. */
export async function sweepAllStaleCalls(db: Db, log: Logger, now = new Date()) {
  const cutoff = new Date(now.getTime() - 2 * 60_000);
  const tenants = await withSystem(db, (tx) => tx.selectFrom('calls').select('tenant_id').distinct()
    .where('status', '=', 'ringing').where('external_id', 'is not', null).where('updated_at', '<', cutoff).execute());
  let missed = 0;
  for (const t of tenants) {
    try { missed += (await withTenant(db, t.tenant_id, (tx) => sweepStaleRingingCalls(tx, t.tenant_id, now))).missed; }
    catch (err) { log.error({ err, tenantId: t.tenant_id }, 'quét cuộc gọi treo lỗi'); }
  }
  if (missed) log.info({ missed }, 'cuộc gọi đổ chuông không có sự kiện, tính là nhỡ');
  return { missed };
}

/** Cửa hàng có ticket đang mở đã quá một mốc SLA, rồi quét từng cửa hàng trong transaction có RLS. */
export async function sweepAllTicketSla(db: Db, log: Logger, now = new Date()) {
  const tenants = await withSystem(db, (tx) => tx.selectFrom('tickets').select('tenant_id').distinct()
    .where('status', 'in', ['new', 'open', 'pending'])
    .where((eb) => eb.or([eb.and([eb('first_responded_at', 'is', null), eb('first_response_due', '<', now)]), eb('resolve_due', '<', now)]))
    .where(sql<boolean>`cardinality(sla_breached) < 2`).execute());
  let breached = 0;
  for (const t of tenants) {
    try { breached += (await withTenant(db, t.tenant_id, (tx) => sweepTicketSla(tx, t.tenant_id, now))).breached; }
    catch (err) { log.error({ err, tenantId: t.tenant_id }, 'quét SLA ticket lỗi'); }
  }
  if (breached) log.info({ breached }, 'ticket trễ hạn SLA');
  return { breached };
}

/** Cửa hàng có lead quá hạn liên hệ đầu, rồi quét từng cửa hàng trong transaction của cửa hàng đó. */
export async function sweepAllLeadSla(db: Db, log: Logger, now = new Date()) {
  const tenants = await withSystem(db, (tx) => tx.selectFrom('leads').select('tenant_id').distinct()
    .where('status', '=', 'new').where('first_contacted_at', 'is', null).where('owner_id', 'is not', null).where('first_contact_due_at', '<=', now).execute());
  let reminded = 0, reassigned = 0;
  for (const t of tenants) {
    try {
      const r = await withTenant(db, t.tenant_id, (tx) => sweepLeadSla(tx, t.tenant_id, now));
      reminded += r.reminded; reassigned += r.reassigned;
    } catch (err) { log.error({ err, tenantId: t.tenant_id }, 'quét hạn liên hệ lead lỗi'); }
  }
  if (reminded || reassigned) log.info({ reminded, reassigned }, 'lead quá hạn liên hệ đầu');
  return { reminded, reassigned };
}

/** Cửa hàng có hội thoại đang mở, rồi quét hộp thư từng cửa hàng trong transaction có RLS của cửa hàng đó. */
export async function sweepAllInbox(db: Db, log: Logger, now = new Date()) {
  const tenants = await withSystem(db, (tx) => tx.selectFrom('conversations').select('tenant_id').distinct().where('status', '!=', 'closed').execute());
  const total = { reminded: 0, escalated: 0, closed: 0, returned: 0 };
  for (const t of tenants) {
    try {
      const r = await withTenant(db, t.tenant_id, (tx) => sweepInbox(tx, t.tenant_id, now));
      for (const k of Object.keys(total) as (keyof typeof total)[]) total[k] += r[k];
    } catch (err) { log.error({ err, tenantId: t.tenant_id }, 'quét hộp thư lỗi'); }
  }
  if (Object.values(total).some(Boolean)) log.info(total, 'hộp thư: nhắc hạn, tự đóng');
  return total;
}

/** Cửa hàng có giữ chỗ căn đã quá hạn, rồi trả căn từng cửa hàng trong transaction có RLS của cửa hàng đó. */
export async function sweepAllUnitHolds(db: Db, log: Logger, now = new Date()) {
  const tenants = await withSystem(db, (tx) => tx.selectFrom('unit_holds').select('tenant_id').distinct().where('status', '=', 'active').where('expires_at', '<=', now).execute());
  let expired = 0;
  for (const t of tenants) {
    try {
      expired += (await withTenant(db, t.tenant_id, (tx) => expireStaleHolds(tx, t.tenant_id, now))).length;
    } catch (err) { log.error({ err, tenantId: t.tenant_id }, 'quét giữ chỗ căn lỗi'); }
  }
  if (expired) log.info({ expired }, 'trả căn hết hạn giữ chỗ');
  // BĐS 4: ráp căn quá hạn xác nhận thì chuyển lượt cho người kế tiếp
  const queued = await withSystem(db, (tx) => tx.selectFrom('re_unit_queue').select('tenant_id').distinct().where('status', '=', 'offered').where('offer_expires_at', '<=', now).execute());
  let offersExpired = 0;
  for (const t of queued) {
    try {
      offersExpired += (await withTenant(db, t.tenant_id, (tx) => expireQueueOffers(tx, t.tenant_id, now))).length;
    } catch (err) { log.error({ err, tenantId: t.tenant_id }, 'quét hàng chờ ráp căn lỗi'); }
  }
  if (offersExpired) log.info({ offersExpired }, 'hết lượt ráp căn');
  return { expired, offersExpired };
}

/** Nhắc việc, báo trễ, nhắc lịch và tóm tắt buổi sáng cho từng cửa hàng, mỗi cửa hàng một transaction có RLS. */
export async function sweepAllWork(db: Db, log: Logger, now = new Date()) {
  const busy = new Set(await withSystem(db, (tx) => tenantsNeedingWorkSweep(tx, now)));
  const active = await withSystem(db, (tx) => tx.selectFrom('tenants').select('id').where('status', '=', 'active').execute());
  const total = { taskReminded: 0, escalated: 0, staffReminded: 0, customerQueued: 0, morning: 0 };
  for (const t of active) {
    try {
      await withTenant(db, t.id, async (tx) => {
        if (busy.has(t.id)) {
          const r = await sweepWorkReminders(tx, t.id, now);
          total.taskReminded += r.taskReminded; total.escalated += r.escalated; total.staffReminded += r.staffReminded; total.customerQueued += r.customerQueued;
        }
        total.morning += await sendMorningSummaries(tx, t.id, now);
      });
    } catch (err) { log.error({ err, tenantId: t.id }, 'quét nhắc việc lỗi'); }
  }
  if (Object.values(total).some(Boolean)) log.info(total, 'nhắc việc, lịch hẹn');
  return total;
}
