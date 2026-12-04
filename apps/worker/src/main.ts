import { createServer } from 'node:http';
import { createDb, sql } from '@crm/db';
import { createBusFromEnv } from '@crm/kafka';
import { createLogger } from '@crm/observability';
import { startRoles, type Role } from '@crm/workers';

/**
 * Worker K8s: mỗi Deployment chạy một hoặc vài vai trò (WORKER_ROLES=relay | sender | agent | scheduler | workflow)
 * để scale theo độ trễ consumer (KEDA). Health ở cổng HEALTH_PORT cho liveness/readiness probe.
 */
const roles = (process.env.WORKER_ROLES ?? 'relay,sender,agent,scheduler,workflow').split(',').map((s) => s.trim()) as Role[];
const log = createLogger(`worker-${roles.join('-')}`);
const db = createDb();
const bus = createBusFromEnv(`worker-${roles.join('-')}`, log);
const stop = await startRoles(roles, { db, bus, log });

const health = createServer(async (req, res) => {
  if (req.url === '/readyz') {
    try { await sql`select 1`.execute(db); res.writeHead(200).end('ok'); } catch { res.writeHead(503).end('db'); }
    return;
  }
  res.writeHead(200).end('ok');
}).listen(Number(process.env.HEALTH_PORT ?? 8081));

let closing = false;
for (const sig of ['SIGTERM', 'SIGINT'] as const) {
  process.once(sig, async () => {
    if (closing) return;
    closing = true;
    log.info({ sig }, 'đang dừng êm');
    await stop();
    await bus.close();
    await db.destroy();
    health.close();
    process.exit(0);
  });
}
