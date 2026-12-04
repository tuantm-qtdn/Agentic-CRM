import { relayOutboxOnce } from '@crm/kafka';
import { loop, type WorkerDeps } from './deps';

/** Outbox relay: chuyển sự kiện đã commit trong DB sang Kafka. Nhiều bản chạy song song an toàn nhờ SKIP LOCKED. */
export function startOutboxRelay(d: Pick<WorkerDeps, 'db' | 'bus' | 'log'>, idleMs = Number(process.env.OUTBOX_IDLE_MS ?? 300)) {
  return loop('outbox-relay', d.log, () => relayOutboxOnce(d.db, d.bus), idleMs);
}
