import { sql, type Db } from '@crm/db';
import type { Logger } from '@crm/observability';
import { loop } from './deps';

/**
 * Việc định kỳ (một bản chạy duy nhất nhờ pg advisory lock, có thể chạy nhiều replica để HA):
 * - đánh dấu lượt chạy agent bị treo (> 10 phút) là failed;
 * - hết hạn yêu cầu duyệt quá 24 giờ.
 */
export function startScheduler(db: Db, log: Logger, everyMs = Number(process.env.SCHEDULER_INTERVAL_MS ?? 60_000)) {
  return loop('scheduler', log, async () => {
    await db.transaction().execute(async (tx) => {
      const lock = await sql<{ ok: boolean }>`select pg_try_advisory_xact_lock(424242) as ok`.execute(tx);
      if (!lock.rows[0]?.ok) return;
      const stale = await sql`update agent_runs set status = 'failed', finished_at = now() where status = 'running' and started_at < now() - interval '10 minutes'`.execute(tx);
      const expired = await sql`update approval_requests set status = 'expired' where status = 'pending' and created_at < now() - interval '24 hours'`.execute(tx);
      if (Number(stale.numAffectedRows ?? 0) + Number(expired.numAffectedRows ?? 0) > 0) log.info({ stale: Number(stale.numAffectedRows), expired: Number(expired.numAffectedRows) }, 'scheduler dọn dẹp');
    });
    return 0;
  }, everyMs);
}
