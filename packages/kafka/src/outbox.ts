import type { EventEnvelope } from '@crm/contracts';
import { type Db, type Tx, sql } from '@crm/db';
import type { EventBus } from './bus';

/** Ghi sự kiện vào outbox trong CÙNG transaction với thay đổi nghiệp vụ. */
export async function enqueue(tx: Tx, topic: string, event: EventEnvelope): Promise<void> {
  await tx.insertInto('outbox').values({
    tenant_id: event.tenantId,
    id: event.eventId,
    topic,
    key: event.key,
    payload: JSON.stringify(event),
  }).execute();
}

/**
 * Đẩy outbox sang Kafka. Chạy trong worker; nhiều bản sao chạy song song an toàn nhờ FOR UPDATE SKIP LOCKED.
 * Production có thể thay bằng Debezium Outbox Event Router.
 */
export async function relayOutboxOnce(db: Db, bus: EventBus, batchSize = 200): Promise<number> {
  return db.transaction().execute(async (tx) => {
    const rows = await sql<{ tenant_id: string; id: string; topic: string; payload: EventEnvelope }>`
      select tenant_id, id, topic, payload from outbox
      where published_at is null
      order by created_at
      limit ${batchSize}
      for update skip locked`.execute(tx);
    if (rows.rows.length === 0) return 0;
    const byTopic = new Map<string, EventEnvelope[]>();
    for (const r of rows.rows) {
      const list = byTopic.get(r.topic) ?? [];
      list.push(typeof r.payload === 'string' ? JSON.parse(r.payload) : r.payload);
      byTopic.set(r.topic, list);
    }
    for (const [topic, events] of byTopic) await bus.publish(topic, events);
    for (const r of rows.rows) {
      await tx.updateTable('outbox').set({ published_at: new Date() })
        .where('tenant_id', '=', r.tenant_id).where('id', '=', r.id).execute();
    }
    return rows.rows.length;
  });
}

/**
 * Bọc handler để xử lý đúng một lần theo (consumer, event_id).
 * Trả về false nếu sự kiện đã xử lý trước đó.
 */
export async function processOnce(
  tx: Tx,
  consumer: string,
  event: EventEnvelope,
  fn: () => Promise<void>,
): Promise<boolean> {
  const inserted = await tx.insertInto('processed_events')
    .values({ tenant_id: event.tenantId, consumer, event_id: event.eventId })
    .onConflict((oc) => oc.doNothing())
    .returning('event_id')
    .executeTakeFirst();
  if (!inserted) return false;
  await fn();
  return true;
}
