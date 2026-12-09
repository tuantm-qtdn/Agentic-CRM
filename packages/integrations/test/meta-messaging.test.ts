import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { test } from 'vitest';
import { MessengerMessaging, metaAdapterForWebhook, verifyMetaSignature } from '../src/adapters/messaging';
import { InstagramMessaging, WhatsAppMessaging } from '../src/adapters/messaging-more';
import type { AdapterContext } from '../src/types';

const ctx: AdapterContext = {
  tenantId: 'tenant',
  settings: { phoneNumberId: '100', wabaId: '200' },
  secrets: { appSecret: 'app-secret', verifyToken: 'verify-token', accessToken: 'system-token' },
};
const eventTime = 1_800_000_000_000;
const request = (body: unknown) => ({ headers: {}, body });

test('định tuyến webhook theo object và xác minh chữ ký trên body gốc', () => {
  const rawBody = '{ "object": "instagram" }';
  const signature = createHmac('sha256', ctx.secrets.appSecret!).update(rawBody).digest('hex');
  const req = { body: JSON.parse(rawBody), rawBody, headers: { 'x-hub-signature-256': `sha256=${signature}` } };
  assert.equal(metaAdapterForWebhook(req.body), 'instagram');
  assert.equal(metaAdapterForWebhook({ object: 'page' }), 'facebook');
  assert.equal(metaAdapterForWebhook({ object: 'whatsapp_business_account' }), 'whatsapp');
  assert.equal(metaAdapterForWebhook({ object: 'user' }), undefined);
  assert.equal(verifyMetaSignature(ctx, req), true);
  assert.equal(verifyMetaSignature(ctx, { ...req, rawBody: JSON.stringify(req.body) }), false);
});

test('Messenger dùng ID tài khoản nhận, không nhận echo hoặc payload Instagram', () => {
  const adapter = new MessengerMessaging();
  const message = { sender: { id: 'customer' }, recipient: { id: 'page-1' }, timestamp: eventTime, message: { mid: 'mid.1', text: 'Chào shop' } };
  const entry = [{ id: 'page-1', messaging: [message, { ...message, message: { ...message.message, is_echo: true } }] }];
  assert.deepEqual(adapter.parseWebhook(request({ object: 'page', entry })).map((item) => item.accountExternalId), ['page-1']);
  assert.deepEqual(adapter.parseWebhook(request({ object: 'instagram', entry })), []);
});

test('Instagram lấy tài khoản nhận từ entry và gửi bằng token Page liên kết', async () => {
  const adapter = new InstagramMessaging();
  const entry = [{ id: 'ig-account', messaging: [{
    sender: { id: 'igsid' }, recipient: { id: 'facebook-page' }, timestamp: eventTime, message: { mid: 'ig-mid', text: 'Chào shop' },
  }, { sender: { id: 'igsid' }, timestamp: eventTime, read: { mid: 'outbound-mid' } }] }];
  const req = request({ object: 'instagram', entry });
  assert.equal(adapter.parseWebhook(req)[0]?.accountExternalId, 'ig-account');
  assert.equal(adapter.parseSeen(req)[0]?.accountExternalId, 'ig-account');
  const changes = request({ object: 'instagram', entry: [{ id: 'ig-account', changes: [
    { field: 'messages', value: entry[0]?.messaging[0] }, { field: 'messaging_seen', value: entry[0]?.messaging[1] },
  ] }] });
  assert.deepEqual(adapter.parseWebhook(changes), adapter.parseWebhook(req));
  assert.deepEqual(adapter.parseSeen(changes), adapter.parseSeen(req));
  const sent = await adapter.send({
    ...ctx, secrets: { pageId: '123456', pageAccessToken: 'page-token' },
    fetch: async (url, init) => {
      assert.match(String(url), /\/123456\/messages$/);
      assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer page-token');
      assert.equal(JSON.parse(String(init?.body)).recipient.id, 'igsid');
      return Response.json({ message_id: 'outbound-mid' });
    },
  }, { to: 'igsid', text: 'Em có thể hỗ trợ gì?' });
  assert.equal(sent.externalMessageId, 'outbound-mid');
});

test('WhatsApp kiểm tra số thuộc WABA trước khi đăng ký callback và gửi qua đúng số', async () => {
  const adapter = new WhatsAppMessaging();
  const webhookUrl = 'https://crm.example/webhooks/messaging/meta/tenant';
  const calls: string[] = [];
  const connection: AdapterContext = { ...ctx, fetch: async (url, init) => {
    const path = new URL(String(url)).pathname;
    calls.push(path);
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer system-token');
    if (path.endsWith('/phone_numbers')) return Response.json({ data: [{ id: '100', display_phone_number: '+84 123' }] });
    if (path.endsWith('/subscribed_apps')) {
      assert.deepEqual(JSON.parse(String(init?.body)), { override_callback_uri: webhookUrl, verify_token: 'verify-token' });
      return Response.json({ success: true });
    }
    assert.deepEqual(JSON.parse(String(init?.body)), {
      messaging_product: 'whatsapp', recipient_type: 'individual', to: '84900000001', type: 'text', text: { body: 'Em chào anh', preview_url: false },
    });
    return Response.json({ messages: [{ id: 'wamid.reply' }] });
  } };
  await assert.rejects(adapter.connect({ ...connection, settings: { ...ctx.settings, phoneNumberId: '999' } }, { webhookUrl }), /không thuộc/);
  assert.equal(calls.length, 1);
  const [account] = await adapter.connect(connection, { webhookUrl });
  assert.equal(account?.externalId, '100');
  const sent = await adapter.send({ ...connection, secrets: { ...ctx.secrets, ...account?.secrets } }, { to: '84900000001', text: 'Em chào anh' });
  assert.equal(sent.externalMessageId, 'wamid.reply');
  assert.deepEqual(calls.map((path) => path.replace(/^\/v\d+\.\d+/, '')), [
    '/200/phone_numbers', '/200/phone_numbers', '/200/subscribed_apps', '/100/messages',
  ]);
});

test('WhatsApp giữ ID số nhận cho tin ảnh và trạng thái đã đọc', () => {
  const adapter = new WhatsAppMessaging();
  const timestamp = String(eventTime / 1000);
  const value = {
    metadata: { phone_number_id: '100' },
    contacts: [{ wa_id: '84900000001', profile: { name: 'Khách' } }],
    messages: [{ from: '84900000001', id: 'wamid.in', timestamp, type: 'image', image: { id: 'media-id', caption: 'Ảnh', mime_type: 'image/jpeg' } }],
    statuses: [{ id: 'wamid.reply', status: 'read', timestamp, recipient_id: '84900000001' }],
  };
  const req = request({ object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages', value }] }] });
  const [message] = adapter.parseWebhook(req);
  assert.equal(message?.accountExternalId, '100');
  assert.equal(message?.phone, '+84900000001');
  assert.equal(message?.attachments?.[0]?.mediaId, 'media-id');
  assert.deepEqual(adapter.parseSeen(req)[0]?.externalMessageIds, ['wamid.reply']);
});
