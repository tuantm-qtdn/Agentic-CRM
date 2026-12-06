import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, migrate, seedDemo, withTenant, DEMO_TENANT_ID, type Db } from '@crm/db';
import { createEvent, Topics } from '@crm/contracts';
import { json, listAttachments, recordInbound, type MessageAttachment } from '@crm/domain';
import { createDefaultRegistry } from '@crm/integrations';
import { createLogger } from '@crm/observability';
import { fetchInboundMedia, handleInboundMedia } from '../src/inbound-media';

const url = process.env.TEST_DATABASE_URL;
const T = DEMO_TENANT_ID;

describe.skipIf(!url)('M12c: tải tệp WhatsApp, Telegram về kho tệp CRM (cần TEST_DATABASE_URL)', () => {
  let db: Db;
  beforeAll(async () => { db = createDb({ connectionString: url, max: 3 }); await migrate(db); await seedDemo(db); });
  afterAll(async () => { await db?.destroy(); });

  it('ảnh và PDF giả lập từ hai kênh vào kho tệp của khách; tệp lỗi thì báo lỗi, thử lại vẫn lỗi không làm hỏng tin', async () => {
    const deps = { db, integrations: createDefaultRegistry(), log: createLogger('test', 'silent') };
    const run = Date.now().toString(36);
    for (const channel of ['telegram', 'whatsapp'] as const) {
      const r = await withTenant(db, T, (tx) => recordInbound(tx, T, {
        channel, externalUserId: `media-${channel}-${run}`, externalMessageId: `media-${channel}-${run}`, text: 'ảnh mẫu',
        attachments: [{ type: 'image', mediaId: 'mock-anh-1' }, { type: 'file', name: 'bao-gia.pdf', mediaId: 'mock-pdf-1' }, { type: 'file', mediaId: 'mock-loi-1' }],
      }));
      const ev = createEvent({ type: Topics.MessageReceived, tenantId: T, data: { conversationId: r.conversationId, contactId: r.contactId, messageId: r.messageId, channel, text: 'ảnh mẫu' } });
      await handleInboundMedia(deps, ev);
      await handleInboundMedia(deps, ev); // sự kiện lặp: không lưu thêm
      const msg = await withTenant(db, T, (tx) => tx.selectFrom('messages').select('attachments').where('id', '=', r.messageId).executeTakeFirstOrThrow());
      const atts = msg.attachments as unknown as MessageAttachment[];
      expect(atts[0]).toMatchObject({ type: 'image', mime: 'image/png' });
      expect(atts[1]).toMatchObject({ name: 'bao-gia.pdf', mime: 'application/pdf' });
      expect(atts[0]!.attachmentId && atts[1]!.attachmentId).toBeTruthy();
      expect(atts[2]!.error).toMatch(/Không tải được tệp/);
      const files = await withTenant(db, T, (tx) => listAttachments(tx, 'contact', r.contactId));
      expect(files).toHaveLength(2);
      // Nút thử lại: chỉ tải tệp còn thiếu
      await withTenant(db, T, (tx) => tx.updateTable('messages').set({ attachments: json(atts.map(({ error: _e, ...a }) => a)) }).where('id', '=', r.messageId).execute());
      expect(await fetchInboundMedia(deps, T, r.messageId)).toBe(0);
      expect(await withTenant(db, T, (tx) => listAttachments(tx, 'contact', r.contactId))).toHaveLength(2);
    }
  });
});
