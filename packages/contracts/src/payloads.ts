import { z } from 'zod';

export const ChannelKind = z.enum(['zalo', 'messenger', 'webchat', 'instagram', 'whatsapp', 'telegram', 'sms', 'email', 'voice']);
export type ChannelKind = z.infer<typeof ChannelKind>;

export const RawWebhookSchema = z.object({
  kind: z.enum(['messaging', 'voice', 'sms', 'email', 'payment', 'invoice', 'commerce']),
  adapter: z.string(),
  tenantKey: z.string(),
  headers: z.record(z.string(), z.string()),
  body: z.unknown(),
  receivedAt: z.string(),
});
export type RawWebhook = z.infer<typeof RawWebhookSchema>;

export const MessageReceivedSchema = z.object({
  conversationId: z.string().uuid(),
  contactId: z.string().uuid(),
  messageId: z.string().uuid(),
  channel: ChannelKind,
  text: z.string(),
});
export type MessageReceived = z.infer<typeof MessageReceivedSchema>;

export const MessageSendRequestedSchema = z.object({
  conversationId: z.string().uuid(),
  messageId: z.string().uuid(),
  channel: ChannelKind,
  to: z.string(),
  text: z.string(),
  requestedBy: z.enum(['user', 'agent']),
  /** Messenger: nhân viên trả lời ngoài 24 giờ bằng thẻ HUMAN_AGENT */
  humanAgent: z.boolean().optional(),
});
export type MessageSendRequested = z.infer<typeof MessageSendRequestedSchema>;

export const AgentRunRequestedSchema = z.object({
  agentKey: z.enum(['sales_chat', 'lead_nurture', 'collections', 'copilot', 'marketing', 'support', 'analytics']),
  trigger: z.string(),
  input: z.record(z.string(), z.unknown()),
});
export type AgentRunRequested = z.infer<typeof AgentRunRequestedSchema>;

export const PaymentSucceededSchema = z.object({
  orderId: z.string().uuid(),
  provider: z.string(),
  providerTxnId: z.string(),
  amountVnd: z.number().int().nonnegative(),
});
export type PaymentSucceeded = z.infer<typeof PaymentSucceededSchema>;
