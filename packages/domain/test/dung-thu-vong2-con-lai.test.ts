import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, migrate, newId, withSystem, withTenant, type Db } from '@crm/db';
import type { Actor } from '@crm/contracts';
import { autoAssignConversation, createContact, getInboxSettings, inviteUser, signupTenant } from '../src';

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)('Cửa hàng mới chia hội thoại xoay vòng cho sale đang trực (cần TEST_DATABASE_URL)', () => {
  let db: Db;
  let tenantId: string;
  let owner: Actor;
  const suffix = Date.now().toString(36);
  const run = <T>(fn: Parameters<typeof withTenant<T>>[2]) => withTenant(db, tenantId, fn);

  beforeAll(async () => {
    db = createDb({ connectionString: url, max: 2 });
    await migrate(db);
    const r = await withSystem(db, (tx) => signupTenant(tx, { name: `RR ${suffix}`, ownerEmail: `rr.${suffix}@rr.vn`, ownerName: 'Chủ' }));
    tenantId = r.tenant.id;
    owner = { type: 'user', id: r.owner!.id };
  });
  afterAll(async () => { await db?.destroy(); });

  it('mặc định xoay vòng, không cần chọn nhóm; chỉ chia cho sale đang trực, xoay lần lượt', async () => {
    const s = await run((tx) => getInboxSettings(tx, null));
    expect(s.assignment).toMatchObject({ mode: 'round_robin', teamId: null });
    const a = await run((tx) => inviteUser(tx, tenantId, { email: `a.${suffix}@rr.vn`, fullName: 'Sale A', role: 'sales' }, owner));
    const b = await run((tx) => inviteUser(tx, tenantId, { email: `b.${suffix}@rr.vn`, fullName: 'Sale B', role: 'sales' }, owner));
    const c = await run((tx) => inviteUser(tx, tenantId, { email: `c.${suffix}@rr.vn`, fullName: 'Sale vắng', role: 'sales' }, owner));
    await run((tx) => tx.updateTable('users').set({ status: 'active', presence: 'on_duty', last_seen_at: new Date() }).where('id', 'in', [a.id, b.id]).execute());
    await run((tx) => tx.updateTable('users').set({ status: 'active', presence: 'away', last_seen_at: new Date() }).where('id', '=', c.id).execute());
    const picks: (string | null)[] = [];
    for (let i = 0; i < 3; i++) {
      const k = await run((tx) => createContact(tx, tenantId, { fullName: `Khách ${i} ${suffix}` } as never, { type: 'system', id: 'inbox' }));
      const id = newId();
      await run((tx) => tx.insertInto('conversations').values({ tenant_id: tenantId, id, contact_id: k.id, channel: 'zalo', channel_account_id: null, assignee_id: null, last_human_reply_at: null, last_message_at: new Date() }).execute());
      picks.push(await run((tx) => autoAssignConversation(tx, tenantId, id, { type: 'system', id: 'inbox' })));
    }
    expect(picks.every((p) => p === a.id || p === b.id)).toBe(true);
    expect(picks[0]).not.toBe(picks[1]);
    expect(picks[2]).toBe(picks[0]);
  });
});
