import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createDb, migrate, seedDemo, withTenant, DEMO_TENANT_ID, type Db } from '@crm/db';
import type { Actor } from '@crm/contracts';
import { createContact, recordInbound, saveConnectedAccount, sendWindow } from '../src';

const url = process.env.TEST_DATABASE_URL;
const T = DEMO_TENANT_ID;
const owner: Actor = { type: 'user', id: '00000000-0000-0000-0000-0000000000a1' };
const H = 3600_000;

describe('M4 bước 4: cửa sổ gửi Instagram, WhatsApp, Telegram', () => {
  const now = new Date('2026-12-05T00:00:00Z');
  const ago = (h: number) => new Date(now.getTime() - h * H);
  it('Instagram như Messenger; WhatsApp 24 giờ không có HUMAN_AGENT; Telegram không giới hạn', () => {
    expect(sendWindow({ channel: 'instagram', lastInboundAt: ago(30), byHuman: true, now })).toMatchObject({ open: true, humanAgent: true });
    expect(sendWindow({ channel: 'instagram', lastInboundAt: ago(30), byHuman: false, now }).open).toBe(false);
    expect(sendWindow({ channel: 'whatsapp', lastInboundAt: ago(23), byHuman: false, now }).open).toBe(true);
    expect(sendWindow({ channel: 'whatsapp', lastInboundAt: ago(25), byHuman: true, now }).open).toBe(false);
    // Cấu hình HUMAN_AGENT không mở được WhatsApp quá 24 giờ
    expect(sendWindow({ channel: 'whatsapp', lastInboundAt: ago(25), byHuman: true, settings: { humanWindowHours: 168, aiEnabled: true, askPhone: true }, now }).open).toBe(false);
    expect(sendWindow({ channel: 'telegram', lastInboundAt: ago(5000), byHuman: false, now }).open).toBe(true);
  });
});

describe.skipIf(!url)('M4 bước 4: khách nhắn qua kênh mới (cần TEST_DATABASE_URL)', () => {
  let db: Db;
  beforeAll(async () => { db = createDb({ connectionString: url, max: 3 }); await migrate(db); await seedDemo(db); });
  afterAll(async () => { await db?.destroy(); });

  it('WhatsApp: khách đã có SĐT trong CRM thì tin về đúng hồ sơ đó, không tạo trùng', async () => {
    const tag = randomUUID().slice(0, 8);
    const digits = String(Date.now()).slice(-8);
    const phone = `09${digits}`;
    await withTenant(db, T, async (tx) => {
      const acc = await saveConnectedAccount(tx, T, { channel: 'whatsapp', adapter: 'whatsapp', externalId: `pn-${tag}`, name: 'WA shop', seal: () => 'x' }, owner);
      const c = await createContact(tx, T, { fullName: `Chị Hoa ${tag}`, phone }, owner);
      const r = await recordInbound(tx, T, {
        channel: 'whatsapp', externalUserId: `849${digits}`, externalMessageId: `wamid.${tag}`, text: 'Chào shop', accountExternalId: `pn-${tag}`, phone: `+849${digits}`, displayName: 'Hoa',
      });
      expect(r.contactId).toBe(c.id);
      const conv = await tx.selectFrom('conversations').select(['channel', 'channel_account_id']).where('id', '=', r.conversationId).executeTakeFirstOrThrow();
      expect(conv).toEqual({ channel: 'whatsapp', channel_account_id: acc.id });
      // Tin sau đi theo định danh WhatsApp đã gắn
      const r2 = await recordInbound(tx, T, { channel: 'whatsapp', externalUserId: `849${digits}`, externalMessageId: `wamid.${tag}.2`, text: 'Còn hàng không', accountExternalId: `pn-${tag}` });
      expect(r2.contactId).toBe(c.id);
    });
  });

  it('WhatsApp: khách mới thì tạo hồ sơ có SĐT; Telegram, Instagram tạo khách theo mã kênh', async () => {
    const tag = randomUUID().slice(0, 8);
    const digits = String(Date.now() + 7).slice(-8);
    await withTenant(db, T, async (tx) => {
      const r = await recordInbound(tx, T, { channel: 'whatsapp', externalUserId: `848${digits}`, externalMessageId: `wamid.n${tag}`, text: 'Hi', phone: `+848${digits}`, displayName: 'Nam' });
      const c = await tx.selectFrom('contacts').select(['phone', 'source', 'full_name']).where('id', '=', r.contactId).executeTakeFirstOrThrow();
      expect(c).toEqual({ phone: `08${digits}`, source: 'whatsapp', full_name: 'Nam' });
      const tg = await recordInbound(tx, T, { channel: 'telegram', externalUserId: `tg${tag}`, externalMessageId: `tg-${tag}`, text: 'Shop ơi', displayName: 'Minh' });
      const ig = await recordInbound(tx, T, { channel: 'instagram', externalUserId: `ig${tag}`, externalMessageId: `ig-${tag}`, text: 'Giá?' });
      const kinds = await tx.selectFrom('contact_identities').select('kind').where('contact_id', 'in', [tg.contactId, ig.contactId]).execute();
      expect(kinds.map((k) => k.kind).sort()).toEqual(['instagram', 'telegram']);
    });
  });
});
