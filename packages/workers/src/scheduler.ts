import { sql, type Db } from '@crm/db';
import { autoMergeDuplicates, flagOverdueDsr, scanDuplicates } from '@crm/domain';
import type { Logger } from '@crm/observability';
import { loop } from './deps';
import { fireDueSchedules } from './workflow';

/**
 * Việc định kỳ (một bản chạy duy nhất nhờ pg advisory lock, có thể chạy nhiều replica để HA):
 * - đánh dấu lượt chạy agent bị treo (> 10 phút) là failed;
 * - hết hạn yêu cầu duyệt quá 24 giờ;
 * - báo phiếu yêu cầu dữ liệu cá nhân quá hạn;
 * - 2 giờ sáng (giờ Việt Nam) quét cặp hồ sơ khách trùng của mọi cửa hàng (M2).
 */
const NIGHTLY_HOUR = Number(process.env.DUPLICATE_SCAN_HOUR ?? 2);
/** Ngày theo giờ Việt Nam (YYYY-MM-DD) và giờ hiện tại. */
const vnNow = () => { const d = new Date(Date.now() + 7 * 3_600_000); return { day: d.toISOString().slice(0, 10), hour: d.getUTCHours() }; };
export function startScheduler(db: Db, log: Logger, everyMs = Number(process.env.SCHEDULER_INTERVAL_MS ?? 60_000)) {
  let scannedDay = '';
  return loop('scheduler', log, async () => {
    await db.transaction().execute(async (tx) => {
      const lock = await sql<{ ok: boolean }>`select pg_try_advisory_xact_lock(424242) as ok`.execute(tx);
      if (!lock.rows[0]?.ok) return;
      const stale = await sql`update agent_runs set status = 'failed', finished_at = now() where status = 'running' and started_at < now() - interval '10 minutes'`.execute(tx);
      const expired = await sql`update approval_requests set status = 'expired' where status = 'pending' and source = 'agent' and created_at < now() - interval '24 hours'`.execute(tx);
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
    const now = vnNow();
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
        log.info({ found, merged }, 'quét hồ sơ trùng hằng đêm');
      });
    }
    return 0;
  }, everyMs);
}
