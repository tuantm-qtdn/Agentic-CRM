import { dlqTopic, type EventEnvelope, parseEnvelope } from '@crm/contracts';
import type { Logger } from '@crm/observability';
import type { EventBus, Handler } from './bus';

export interface KafkaBusOptions {
  brokers: string[];
  clientId: string;
  ssl?: boolean;
  sasl?: { mechanism: 'plain' | 'scram-sha-256' | 'scram-sha-512'; username: string; password: string };
  /** Số lần thử lại trong tiến trình trước khi đẩy sang DLQ. */
  maxAttempts?: number;
  logger?: Logger;
}

/* eslint-disable @typescript-eslint/no-explicit-any */
type AnyKafka = any;

/**
 * Bus Kafka dùng @confluentinc/kafka-javascript (API tương thích KafkaJS, chạy trên librdkafka).
 * Producer: acks=all + idempotent. Consumer: commit sau khi xử lý xong, lỗi quá số lần thì sang DLQ.
 */
export class KafkaEventBus implements EventBus {
  private kafka: AnyKafka;
  private producer: AnyKafka | undefined;
  private readonly consumers: AnyKafka[] = [];

  constructor(private readonly opts: KafkaBusOptions) {
    // Nạp lười để unit test không cần thư viện native.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { KafkaJS } = require('@confluentinc/kafka-javascript');
    this.kafka = new KafkaJS.Kafka({
      kafkaJS: {
        clientId: opts.clientId,
        brokers: opts.brokers,
        ssl: opts.ssl ?? false,
        sasl: opts.sasl,
      },
    });
  }

  private async getProducer(): Promise<AnyKafka> {
    if (!this.producer) {
      this.producer = this.kafka.producer({ kafkaJS: { idempotent: true, acks: -1 } });
      await this.producer.connect();
    }
    return this.producer;
  }

  async publish(topic: string, events: EventEnvelope[]): Promise<void> {
    if (events.length === 0) return;
    const producer = await this.getProducer();
    await producer.send({
      topic,
      messages: events.map((e) => ({
        key: e.key,
        value: JSON.stringify(e),
        headers: { 'tenant-id': e.tenantId, 'event-type': e.type, ...(e.traceId ? { 'trace-id': e.traceId } : {}) },
      })),
    });
  }

  async subscribe(groupId: string, topics: string[], handler: Handler): Promise<void> {
    const consumer = this.kafka.consumer({ kafkaJS: { groupId, fromBeginning: false } });
    await consumer.connect();
    await consumer.subscribe({ topics });
    this.consumers.push(consumer);
    const maxAttempts = this.opts.maxAttempts ?? 3;
    await consumer.run({
      eachMessage: async ({ topic, message }: { topic: string; message: { value: Buffer | null } }) => {
        if (!message.value) return;
        let event: EventEnvelope;
        try {
          event = parseEnvelope(JSON.parse(message.value.toString()));
        } catch (err) {
          this.opts.logger?.error({ err, topic }, 'sự kiện sai định dạng, chuyển DLQ');
          await (await this.getProducer()).send({ topic: dlqTopic(topic), messages: [{ value: message.value }] });
          return;
        }
        for (let attempt = 1; attempt <= maxAttempts; attempt++) {
          try {
            await handler(event, { topic, attempt });
            return;
          } catch (err) {
            this.opts.logger?.warn({ err, topic, eventId: event.eventId, attempt }, 'xử lý sự kiện lỗi');
            if (attempt === maxAttempts) {
              await this.publish(dlqTopic(topic), [event]);
              return;
            }
            await new Promise((r) => setTimeout(r, 200 * 2 ** attempt));
          }
        }
      },
    });
  }

  async close(): Promise<void> {
    await Promise.all(this.consumers.map((c) => c.disconnect()));
    await this.producer?.disconnect();
  }
}

/** Tạo bus theo biến môi trường: có KAFKA_BROKERS thì dùng Kafka, không thì in-memory (chỉ cho dev). */
export function createBusFromEnv(clientId: string, logger?: Logger): EventBus {
  const brokers = (process.env.KAFKA_BROKERS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  if (brokers.length === 0) {
    if (process.env.APP_ENV === 'production') throw new Error('Production bắt buộc KAFKA_BROKERS');
    logger?.warn('KAFKA_BROKERS trống: dùng bus in-memory (chỉ dành cho dev)');
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { InMemoryEventBus } = require('./bus');
    return new InMemoryEventBus({ async: true, onError: (err: unknown, topic: string) => logger?.error({ err, topic }, 'handler lỗi (in-memory DLQ)') });
  }
  const sasl = process.env.KAFKA_SASL_USERNAME
    ? {
        mechanism: (process.env.KAFKA_SASL_MECHANISM ?? 'scram-sha-256') as 'scram-sha-256',
        username: process.env.KAFKA_SASL_USERNAME,
        password: process.env.KAFKA_SASL_PASSWORD ?? '',
      }
    : undefined;
  return new KafkaEventBus({ brokers, clientId, ssl: process.env.KAFKA_SSL === 'true', sasl, logger });
}
