import { sql, withSystem, withTenant } from '@crm/db';
import { executeTimer, fireSchedules, recordStepFailure, startRunsForEvent, TRIGGER_TOPICS, type TimerRow } from '@crm/domain';
import { processOnce } from '@crm/kafka';
import type { WorkerDeps } from './deps';
import { loop } from './deps';

const GROUP = 'workflow-triggers';

/** Sự kiện nghiệp vụ → tạo lần chạy workflow (mỗi sự kiện xử lý đúng một lần nhờ processOnce). */
export async function startWorkflowTriggers(d: WorkerDeps) {
  await d.bus.subscribe(GROUP, TRIGGER_TOPICS, async (ev, meta) => {
    await withTenant(d.db, ev.tenantId, (tx) => processOnce(tx, GROUP, ev, async () => {
      const r = await startRunsForEvent(tx, ev.tenantId, meta.topic, ev);
      if (r.blocked) d.log.warn({ tenantId: ev.tenantId, topic: meta.topic, blocked: r.blocked }, 'workflow bị chặn do chống vòng lặp');
    }));
  });
}

/**
 * Bộ chạy bước: lấy các bước tới hạn (mọi cửa hàng) bằng SKIP LOCKED, giữ 5 phút, chạy từng bước trong transaction của cửa hàng.
 * Bước lỗi: transaction đã rollback, ghi lỗi và xếp thử lại ở transaction mới (L10).
 */
export function startWorkflowRunner(d: WorkerDeps, everyMs = Number(process.env.WORKFLOW_POLL_MS ?? 2000)) {
  return loop('workflow-runner', d.log, async () => runDueSteps(d), everyMs);
}

export async function runDueSteps(d: Pick<WorkerDeps, 'db' | 'log'>, batch = 50): Promise<number> {
  const timers = await withSystem(d.db, async (tx) => (await sql<TimerRow>`
    with c as (
      select tenant_id, id from workflow_timers
      where due_at <= now() and (locked_until is null or locked_until < now())
      order by due_at limit ${batch} for update skip locked
    )
    update workflow_timers t set locked_until = now() + interval '5 minutes'
    from c where t.tenant_id = c.tenant_id and t.id = c.id
    returning t.tenant_id, t.id, t.run_id, t.node_id, t.kind, t.attempt`.execute(tx)).rows);
  for (const tm of timers) {
    try {
      await withTenant(d.db, tm.tenant_id, (tx) => executeTimer(tx, tm));
    } catch (err) {
      d.log.warn({ err, runId: tm.run_id, nodeId: tm.node_id, attempt: tm.attempt }, 'bước workflow lỗi');
      try { await withTenant(d.db, tm.tenant_id, (tx) => recordStepFailure(tx, tm, err)); } catch (e) { d.log.error({ err: e, runId: tm.run_id }, 'không ghi được lỗi bước workflow'); }
    }
  }
  return timers.length;
}

/** Workflow theo lịch: mỗi phút xem cửa hàng nào có workflow tới giờ. */
export async function fireDueSchedules(d: Pick<WorkerDeps, 'db' | 'log'>, now = new Date()) {
  const tenants = await withSystem(d.db, (tx) => tx.selectFrom('workflows').select('tenant_id').distinct().where('status', '=', 'active').where('trigger_kind', '=', 'schedule').execute());
  let started = 0;
  for (const t of tenants) {
    try { started += await withTenant(d.db, t.tenant_id, (tx) => fireSchedules(tx, t.tenant_id, now)); } catch (err) { d.log.error({ err, tenantId: t.tenant_id }, 'workflow theo lịch lỗi'); }
  }
  if (started) d.log.info({ started }, 'workflow theo lịch');
  return started;
}
