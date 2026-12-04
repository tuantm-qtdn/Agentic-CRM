import { randomUUID } from 'node:crypto';
import { z } from 'zod';

/** Ai gây ra sự kiện: người dùng, agent hay hệ thống. */
export const ActorSchema = z.object({
  type: z.enum(['user', 'agent', 'system', 'integration']),
  id: z.string(),
});
export type Actor = z.infer<typeof ActorSchema>;

export const EnvelopeSchema = z.object({
  eventId: z.string().uuid(),
  type: z.string(),
  version: z.number().int().positive(),
  tenantId: z.string().uuid(),
  occurredAt: z.string(),
  traceId: z.string().optional(),
  actor: ActorSchema,
  /** Khóa partition: mặc định tenantId, tin nhắn dùng tenantId:conversationId */
  key: z.string(),
  data: z.unknown(),
});

export interface EventEnvelope<T = unknown> {
  eventId: string;
  type: string;
  version: number;
  tenantId: string;
  occurredAt: string;
  traceId?: string;
  actor: Actor;
  key: string;
  data: T;
}

export interface CreateEventInput<T> {
  type: string;
  tenantId: string;
  data: T;
  actor?: Actor;
  key?: string;
  version?: number;
  traceId?: string;
}

export function createEvent<T>(input: CreateEventInput<T>): EventEnvelope<T> {
  return {
    eventId: randomUUID(),
    type: input.type,
    version: input.version ?? 1,
    tenantId: input.tenantId,
    occurredAt: new Date().toISOString(),
    traceId: input.traceId,
    actor: input.actor ?? { type: 'system', id: 'system' },
    key: input.key ?? input.tenantId,
    data: input.data,
  };
}

export function parseEnvelope(raw: unknown): EventEnvelope {
  return EnvelopeSchema.parse(raw) as EventEnvelope;
}

export const conversationKey = (tenantId: string, conversationId: string): string =>
  `${tenantId}:${conversationId}`;
