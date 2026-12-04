import { describe, expect, it } from 'vitest';
import { createEvent, Topics } from '@crm/contracts';
import { InMemoryEventBus } from '../src/bus';

describe('InMemoryEventBus', () => {
  it('giao sự kiện tới subscriber đúng topic', async () => {
    const bus = new InMemoryEventBus();
    const got: string[] = [];
    await bus.subscribe('g', [Topics.LeadCreated], async (e) => { got.push(e.type); });
    const tenantId = '0193a0b2-7c1e-7000-8000-000000000001';
    await bus.publish(Topics.LeadCreated, [createEvent({ type: Topics.LeadCreated, tenantId, data: {} })]);
    await bus.publish(Topics.OrderCreated, [createEvent({ type: Topics.OrderCreated, tenantId, data: {} })]);
    expect(got).toEqual([Topics.LeadCreated]);
    expect(bus.published).toHaveLength(2);
  });
});
