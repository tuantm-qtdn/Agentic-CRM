import { decide } from '@crm/agent-core';
import { can } from '@crm/auth';
import type { AutonomyLevel, RiskLevel } from '@crm/contracts';
import { withSystem, withTenant, type Db } from '@crm/db';
import { collectionReminders, finishRun, startRun } from '@crm/domain';
import type { Logger } from '@crm/observability';

export const COLLECTIONS_AGENT_KEY = 'collections';
/** Hành động duy nhất của A3: tạo việc nhắc nội bộ (không gửi tin cho khách, không đụng tiền). */
export const CREATE_REMINDER_ACTION = { name: 'create_reminder_task', risk: 'write' as RiskLevel, permission: 'task:write' as const };

/**
 * A3 nhắc việc: chạy mỗi ngày một lần cho các cửa hàng đã bật agent "collections".
 * Mỗi cửa hàng một transaction có RLS; có việc mới thì ghi một lượt chạy agent để xem lại ở Agent Studio.
 */
export async function sweepCollections(db: Db, log: Logger, now = new Date()) {
  const configs = await withSystem(db, (tx) => tx.selectFrom('agent_configs').innerJoin('tenants', 'tenants.id', 'agent_configs.tenant_id')
    .select(['agent_configs.tenant_id', 'agent_configs.autonomy']).where('agent_configs.agent_key', '=', COLLECTIONS_AGENT_KEY)
    .where('agent_configs.autonomy', '!=', 'off').where('tenants.status', '=', 'active').execute());
  let debt = 0, quotes = 0;
  for (const c of configs) {
    if (decide(c.autonomy as AutonomyLevel, CREATE_REMINDER_ACTION.risk, can('agent', CREATE_REMINDER_ACTION.permission)) !== 'execute') continue;
    try {
      const r = await withTenant(db, c.tenant_id, async (tx) => {
        const r = await collectionReminders(tx, c.tenant_id, now);
        if (r.created.length) {
          const run = await startRun(tx, c.tenant_id, COLLECTIONS_AGENT_KEY, 'schedule.daily', { at: now.toISOString() });
          await finishRun(tx, c.tenant_id, run.id, {
            status: 'completed', output: { debt: r.debt, quotes: r.quotes }, tokensIn: 0, tokensOut: 0,
            steps: r.created.slice(0, 100).map((t, i) => ({ seq: i + 1, kind: 'tool', name: CREATE_REMINDER_ACTION.name, input: { refType: t.refType, code: t.code }, output: { title: t.title } })),
          });
        }
        return r;
      });
      debt += r.debt; quotes += r.quotes;
    } catch (err) { log.error({ err, tenantId: c.tenant_id }, 'A3 nhắc việc lỗi'); }
  }
  if (debt || quotes) log.info({ debt, quotes }, 'A3 đã tạo việc nhắc');
  return { debt, quotes };
}
