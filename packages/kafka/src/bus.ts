import type { EventEnvelope } from '@crm/contracts';

export type Handler = (event: EventEnvelope, meta: { topic: string; attempt: number }) => Promise<void>;

/** Giao diện bus sự kiện. Production: Kafka. Test và chạy đơn giản: in-memory. */
export interface EventBus {
  publish(topic: string, events: EventEnvelope[]): Promise<void>;
  subscribe(groupId: string, topics: string[], handler: Handler): Promise<void>;
  close(): Promise<void>;
}

export interface InMemoryBusOptions {
  /** true: giao sự kiện bất đồng bộ (không giữ transaction của outbox relay khi handler chạy lâu, vd. gọi LLM). */
  async?: boolean;
  maxAttempts?: number;
  onError?: (err: unknown, topic: string, event: EventEnvelope) => void;
}

/**
 * Bus trong bộ nhớ: dùng cho unit test và chế độ demo một tiến trình (EMBED_WORKERS, không Kafka).
 * Không bền vững, không scale ngang: KHÔNG dùng ở production.
 */
export class InMemoryEventBus implements EventBus {
  readonly published: { topic: string; event: EventEnvelope }[] = [];
  readonly deadLetters: { topic: string; event: EventEnvelope; error: string }[] = [];
  private readonly subs: { groupId: string; topics: string[]; handler: Handler }[] = [];

  constructor(private readonly o: InMemoryBusOptions = {}) {}

  async publish(topic: string, events: EventEnvelope[]): Promise<void> {
    for (const event of events) {
      this.published.push({ topic, event });
      for (const s of this.subs.filter((x) => x.topics.includes(topic))) {
        if (this.o.async) setImmediate(() => void this.deliver(s.handler, topic, event));
        else await s.handler(event, { topic, attempt: 0 });
      }
    }
  }

  private async deliver(handler: Handler, topic: string, event: EventEnvelope): Promise<void> {
    const max = this.o.maxAttempts ?? 3;
    for (let attempt = 0; attempt < max; attempt++) {
      try { await handler(event, { topic, attempt }); return; } catch (err) {
        if (attempt === max - 1) {
          this.deadLetters.push({ topic, event, error: (err as Error).message });
          this.o.onError?.(err, topic, event);
        } else await new Promise((r) => setTimeout(r, 200 * 2 ** attempt));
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
