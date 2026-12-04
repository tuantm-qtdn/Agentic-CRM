import { describe, expect, it } from 'vitest';
import { createEvent, parseEnvelope, conversationKey, Topics, dlqTopic } from '../src';

const tenantId = '0193a0b2-7c1e-7000-8000-000000000001';

describe('envelope', () => {
  it('tạo sự kiện hợp lệ với key mặc định là tenantId', () => {
    const e = createEvent({ type: Topics.LeadCreated, tenantId, data: { leadId: 'x' } });
    expect(e.key).toBe(tenantId);
    expect(parseEnvelope(JSON.parse(JSON.stringify(e))).eventId).toBe(e.eventId);
  });

  it('khóa hội thoại giữ thứ tự theo tenant và hội thoại', () => {
    expect(conversationKey(tenantId, 'c1')).toBe(`${tenantId}:c1`);
  });

  it('từ chối envelope thiếu tenant', () => {
    expect(() => parseEnvelope({ type: 'x' })).toThrow();
  });

  it('đặt tên DLQ', () => {
    expect(dlqTopic(Topics.MessageReceived)).toBe('conversation.message.received.v1.dlq');
  });
});
