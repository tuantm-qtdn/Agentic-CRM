import type { EventEnvelope } from '@crm/contracts';

export type Handler = (event: EventEnvelope, meta: { topic: string; attempt: number }) => Promise<void>;

/** Giao diện bus sự kiện. Production: Kafka. Test và chạy đơn giản: in-memory. */
export interface EventBus {
  publish(topic: string, events: EventEnvelope[]): Promise<void>;
  subscribe(groupId: string, topics: string[], handler: Handler): Promise<void>;
  close(): Promise<void>;
}

/** Bus trong bộ nhớ: dùng cho unit test và khi KAFKA_BROKERS để trống ở máy dev. */
export class InMemoryEventBus implements EventBus {
  readonly published: { topic: string; event: EventEnvelope }[] = [];
  private readonly subs: { groupId: string; topics: string[]; handler: Handler }[] = [];

  async publish(topic: string, events: EventEnvelope[]): Promise<void> {
    for (const event of events) {
      this.published.push({ topic, event });
      for (const s of this.subs.filter((x) => x.topics.includes(topic))) {
        await s.handler(event, { topic, attempt: 0 });
      }
    }
  }

  async subscribe(groupId: string, topics: string[], handler: Handler): Promise<void> {
    this.subs.push({ groupId, topics, handler });
  }

  async close(): Promise<void> {
    this.subs.length = 0;
  }
}
