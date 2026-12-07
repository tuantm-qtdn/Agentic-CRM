import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { InstagramMessaging, TelegramMessaging, telegramWebhookSecret, WhatsAppMessaging, type AdapterContext } from '../src';

type Call = { url: string; init?: RequestInit };
function fakeFetch(responses: unknown[]) {
  const calls: Call[] = [];
  const f = (async (url: string, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    return new Response(JSON.stringify(responses.shift() ?? {}), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as unknown as typeof fetch;
  return { f, calls };
}
const metaSig = (secret: string, raw: string) => 'sha256=' + createHmac('sha256', secret).update(raw).digest('hex');
const sentBody = (c: Call) => JSON.parse(String(c.init?.body ?? '{}'));

describe('Instagram', () => {
  const ig = new InstagramMessaging();
  const ctx: AdapterContext = { tenantId: 't', settings: { appId: 'app1' }, secrets: { appSecret: 'sec', pageAccessToken: 'ptok' } };
  const body = { object: 'instagram', entry: [{ id: 'ig1', messaging: [
    { sender: { id: 'u1' }, recipient: { id: 'ig1' }, timestamp: 1733400000000, message: { mid: 'm1', text: 'còn size M không?' } },
    { sender: { id: 'ig1' }, recipient: { id: 'u1' }, timestamp: 1733400000000, message: { mid: 'm2', text: 'echo', is_echo: true } },
    { sender: { id: 'u1' }, recipient: { id: 'ig1' }, timestamp: 1733400000000, message: { mid: 'm3', attachments: [{ type: 'image', payload: { url: 'https://cdn/a.jpg' } }] } },
    { sender: { id: 'u1' }, recipient: { id: 'ig1' }, timestamp: 1733400001000, read: { mid: 'out1' } },
  ] }] };
  const raw = JSON.stringify(body);

  it('kiểm chữ ký Meta, đọc tin chữ và ảnh, bỏ tin echo; đã xem theo mã tin', () => {
    expect(ig.verifyWebhook(ctx, { headers: { 'x-hub-signature-256': metaSig('sec', raw) }, body, rawBody: raw })).toBe(true);
    expect(ig.verifyWebhook(ctx, { headers: { 'x-hub-signature-256': metaSig('khac', raw) }, body, rawBody: raw })).toBe(false);
    const msgs = ig.parseWebhook({ headers: {}, body });
    expect(msgs.map((m) => m.externalMessageId)).toEqual(['m1', 'm3']);
    expect(msgs[0]).toMatchObject({ externalUserId: 'u1', accountExternalId: 'ig1', text: 'còn size M không?', kind: 'text' });
    expect(msgs[1]!.attachments![0]).toMatchObject({ type: 'image', url: 'https://cdn/a.jpg' });
    expect(ig.parseSeen({ headers: {}, body })).toEqual([{ externalUserId: 'u1', accountExternalId: 'ig1', externalMessageIds: ['out1'], at: new Date(1733400001000).toISOString() }]);
    // Webhook của Messenger (object page) không bị đọc nhầm thành tin Instagram
    expect(ig.parseWebhook({ headers: {}, body: { ...body, object: 'page' } })).toEqual([]);
  });

  it('gửi qua Send API bằng token Fanpage, thẻ HUMAN_AGENT khi ngoài 24 giờ', async () => {
    const { f, calls } = fakeFetch([{ message_id: 'mid9' }]);
    const r = await ig.send({ ...ctx, fetch: f }, { to: 'u1', text: 'Dạ còn ạ', humanAgent: true });
    expect(r.externalMessageId).toBe('mid9');
    expect(calls[0]!.url).toMatch(/\/me\/messages$/);
    expect(new Headers(calls[0]!.init?.headers).get('authorization')).toBe('Bearer ptok');
    expect(sentBody(calls[0]!)).toMatchObject({ recipient: { id: 'u1' }, tag: 'HUMAN_AGENT', message: { text: 'Dạ còn ạ' } });
  });

  it('OAuth: chỉ lấy Fanpage có tài khoản Instagram chuyên nghiệp, đăng ký webhook cho trang', async () => {
    const { f, calls } = fakeFetch([
      { access_token: 'short' }, { access_token: 'long' },
      { data: [{ id: 'p1', name: 'Shop A', access_token: 'pt1', instagram_business_account: { id: 'ig1', username: 'shopa' } }, { id: 'p2', name: 'Không IG', access_token: 'pt2' }] },
      { success: true },
    ]);
    const accs = await ig.oauth.exchange({ ...ctx, fetch: f }, { code: 'c', redirectUri: 'https://crm/cb', codeVerifier: 'v', query: {} });
    expect(accs).toEqual([{ externalId: 'ig1', name: '@shopa', avatarUrl: undefined, secrets: { pageAccessToken: 'pt1', pageId: 'p1' } }]);
    expect(calls[2]!.url).toContain('instagram_business_account');
    expect(calls[3]!.url).toContain('/p1/subscribed_apps');
    expect(ig.oauth.authorizeUrl(ctx, { redirectUri: 'https://crm/cb', state: 's', codeChallenge: 'x' })).toContain('instagram_manage_messages');
  });
});

describe('WhatsApp', () => {
  const wa = new WhatsAppMessaging();
  const ctx: AdapterContext = { tenantId: 't', settings: { phoneNumberId: '100', wabaId: '200' }, secrets: { accessToken: 'tok', appSecret: 'sec', verifyToken: 'verify' } };
  const body = { object: 'whatsapp_business_account', entry: [{ id: 'w1', changes: [{ field: 'messages', value: {
    metadata: { phone_number_id: 'pn1' }, contacts: [{ wa_id: '84912345678', profile: { name: 'Lan' } }],
    messages: [
      { from: '84912345678', id: 'wamid.1', timestamp: '1733400000', type: 'text', text: { body: 'Chào shop' } },
      { from: '84912345678', id: 'wamid.2', timestamp: '1733400000', type: 'image', image: { caption: 'mẫu này', mime_type: 'image/jpeg' } },
      { from: '84912345678', id: 'wamid.3', timestamp: '1733400000', type: 'reaction' },
    ],
    statuses: [{ id: 'wamid.out', status: 'read', timestamp: '1733400005', recipient_id: '84912345678' }, { id: 'wamid.o2', status: 'delivered', recipient_id: '84912345678' }],
  } }] }] };
  const raw = JSON.stringify(body);

  it('kiểm chữ ký, đọc tin kèm tên và SĐT khách, bỏ reaction; đã xem từ statuses', () => {
    expect(wa.verifyWebhook(ctx, { headers: { 'x-hub-signature-256': metaSig('sec', raw) }, body, rawBody: raw })).toBe(true);
    const msgs = wa.parseWebhook({ headers: {}, body });
    expect(msgs).toHaveLength(2);
    expect(msgs[0]).toMatchObject({ externalUserId: '84912345678', accountExternalId: 'pn1', displayName: 'Lan', text: 'Chào shop', phone: '+84912345678', at: new Date(1733400000000).toISOString() });
    expect(msgs[1]).toMatchObject({ text: 'mẫu này', kind: 'image' });
    expect(wa.parseSeen({ headers: {}, body })).toEqual([{ externalUserId: '84912345678', accountExternalId: 'pn1', externalMessageIds: ['wamid.out'], at: new Date(1733400005000).toISOString() }]);
  });

  it('kết nối: đọc tên số, đăng ký ứng dụng cho WABA; gửi chữ và ảnh có chú thích', async () => {
    const { f, calls } = fakeFetch([{ data: [{ id: '100', display_phone_number: '+84 28 1234', verified_name: 'Shop A' }] }, { success: true }]);
    const webhookUrl = 'https://crm.example/webhooks/messaging/meta/t';
    const [acc] = await wa.connect({ ...ctx, fetch: f }, { webhookUrl });
    expect(acc).toEqual({ externalId: '100', name: 'Shop A · +84 28 1234', secrets: { phoneNumberId: '100' } });
    expect(calls[1]!.url).toContain('/200/subscribed_apps');
    expect(sentBody(calls[1]!)).toEqual({ override_callback_uri: webhookUrl, verify_token: 'verify' });
    expect((calls[0]!.init?.headers as Record<string, string>).authorization).toBe('Bearer tok');

    const s = fakeFetch([{ messages: [{ id: 'wamid.a' }] }, { messages: [{ id: 'wamid.b' }] }]);
    const r1 = await wa.send({ ...ctx, fetch: s.f }, { to: '84912345678', text: 'Dạ shop đây' });
    expect(r1.externalMessageId).toBe('wamid.a');
    expect(sentBody(s.calls[0]!)).toMatchObject({ messaging_product: 'whatsapp', to: '84912345678', type: 'text', text: { body: 'Dạ shop đây' } });
    const r2 = await wa.send({ ...ctx, fetch: s.f }, { to: '84912345678', text: 'Ảnh mẫu', attachments: [{ type: 'image', url: 'https://crm/f/a.jpg' }] });
    expect(r2.externalMessageId).toBe('wamid.b');
    expect(sentBody(s.calls[1]!)).toMatchObject({ type: 'image', image: { link: 'https://crm/f/a.jpg', caption: 'Ảnh mẫu' } });
    expect(s.calls).toHaveLength(2);
  });

  it('lỗi của Meta ném ra kèm mã lỗi', async () => {
    const { f } = fakeFetch([{ error: { message: 'Re-engagement message', code: 131047 } }]);
    await expect(wa.send({ ...ctx, fetch: f }, { to: '849', text: 'x' })).rejects.toThrow(/131047/);
  });
});

describe('Telegram', () => {
  const tg = new TelegramMessaging();
  const ctx: AdapterContext = { tenantId: 't', settings: {}, secrets: { botToken: '777:AAbbcc' } };
  const update = { update_id: 1, message: { message_id: 5, date: 1733400000, chat: { id: 42, type: 'private' }, from: { id: 42, first_name: 'Minh', last_name: 'Trần' }, text: 'Shop ơi' } };

  it('kiểm khóa bí mật webhook suy ra từ mã bot; chỉ nhận chat riêng', () => {
    const secret = telegramWebhookSecret('777:AAbbcc');
    expect(tg.verifyWebhook(ctx, { headers: { 'x-telegram-bot-api-secret-token': secret }, body: update })).toBe(true);
    expect(tg.verifyWebhook(ctx, { headers: { 'x-telegram-bot-api-secret-token': 'sai' }, body: update })).toBe(false);
    expect(tg.verifyWebhook(ctx, { headers: {}, body: update })).toBe(false);
    const [m] = tg.parseWebhook({ headers: {}, body: update }, ctx);
    expect(m).toMatchObject({ externalUserId: '42', accountExternalId: '777', externalMessageId: 'tg-777-42-5', text: 'Shop ơi', displayName: 'Minh Trần' });
    expect(tg.parseWebhook({ headers: {}, body: { message: { ...update.message, chat: { id: -1, type: 'group' } } } }, ctx)).toEqual([]);
    const [photo] = tg.parseWebhook({ headers: {}, body: { message: { ...update.message, text: undefined, caption: 'mẫu', photo: [{ file_id: 'f' }] } } }, ctx);
    expect(photo).toMatchObject({ kind: 'image', text: 'mẫu' });
  });

  it('kết nối: getMe rồi setWebhook kèm khóa bí mật; gửi tin', async () => {
    const { f, calls } = fakeFetch([{ ok: true, result: { id: 777, username: 'shopa_bot' } }, { ok: true, result: true }, { ok: true, result: { message_id: 9 } }]);
    const [acc] = await tg.connect({ ...ctx, fetch: f }, { webhookUrl: 'https://crm/webhooks/messaging/telegram/t' });
    expect(acc).toEqual({ externalId: '777', name: '@shopa_bot', secrets: {} });
    expect(calls[0]!.url).toBe('https://api.telegram.org/bot777:AAbbcc/getMe');
    expect(sentBody(calls[1]!)).toMatchObject({ url: 'https://crm/webhooks/messaging/telegram/t', secret_token: telegramWebhookSecret('777:AAbbcc') });
    const r = await tg.send({ ...ctx, fetch: f }, { to: '42', text: 'Dạ' });
    expect(r.externalMessageId).toBe('9');
    expect(sentBody(calls[2]!)).toEqual({ chat_id: '42', text: 'Dạ' });
  });

  it('mã bot sai: báo lỗi của Telegram', async () => {
    const { f } = fakeFetch([{ ok: false, error_code: 401, description: 'Unauthorized' }]);
    await expect(tg.connect({ ...ctx, fetch: f }, { webhookUrl: 'x' })).rejects.toThrow(/401: Unauthorized/);
  });
});

describe('M12c: tải tệp và kiểm tra kết nối', () => {
  const binFetch = (json: unknown[], bin: Buffer) => {
    const calls: Call[] = [];
    const f = (async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      const next = json.shift();
      return next === undefined ? new Response(new Uint8Array(bin), { status: 200 }) : new Response(JSON.stringify(next), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as unknown as typeof fetch;
    return { f, calls };
  };

  it('Telegram: giữ file_id khi nhận ảnh, tệp; getFile rồi tải tệp', async () => {
    const tg = new TelegramMessaging();
    const ctx: AdapterContext = { tenantId: 't', settings: {}, secrets: { botToken: '777:AAbbcc' } };
    const msg = { message_id: 6, date: 1733400000, chat: { id: 42, type: 'private' }, from: { id: 42, first_name: 'Minh' } };
    const [photo] = tg.parseWebhook({ headers: {}, body: { message: { ...msg, photo: [{ file_id: 'nho' }, { file_id: 'lon' }] } } }, ctx);
    expect(photo!.attachments).toEqual([{ type: 'image', mime: 'image/jpeg', mediaId: 'lon' }]);
    const [doc] = tg.parseWebhook({ headers: {}, body: { message: { ...msg, document: { file_id: 'd1', file_name: 'bao-gia.pdf', mime_type: 'application/pdf' } } } }, ctx);
    expect(doc!.attachments).toEqual([{ type: 'file', name: 'bao-gia.pdf', mime: 'application/pdf', mediaId: 'd1' }]);

    const { f, calls } = binFetch([{ ok: true, result: { file_path: 'documents/file_3.pdf' } }], Buffer.from('%PDF-1.4'));
    const file = await tg.downloadMedia({ ...ctx, fetch: f }, 'd1');
    expect(file.data.toString()).toBe('%PDF-1.4');
    expect(file.fileName).toBe('file_3.pdf');
    expect(calls[1]!.url).toBe('https://api.telegram.org/file/bot777:AAbbcc/documents/file_3.pdf');
  });

  it('WhatsApp: giữ mã media; lấy URL tạm rồi tải bằng token', async () => {
    const wa = new WhatsAppMessaging();
    const body = { object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages', value: {
      metadata: { phone_number_id: 'p1' }, messages: [{ from: '84901', id: 'w1', timestamp: '1733400000', type: 'image', image: { id: 'mid-1', mime_type: 'image/jpeg' } }],
    } }] }] };
    const [m] = wa.parseWebhook({ headers: {}, body });
    expect(m!.attachments).toEqual([{ type: 'image', name: undefined, mime: 'image/jpeg', mediaId: 'mid-1' }]);
    const ctx: AdapterContext = { tenantId: 't', settings: {}, secrets: { accessToken: 'tok' } };
    const { f, calls } = binFetch([{ url: 'https://lookaside.fb/x', mime_type: 'image/jpeg' }], Buffer.from([0xff, 0xd8]));
    const file = await wa.downloadMedia({ ...ctx, fetch: f }, 'mid-1');
    expect(file).toMatchObject({ mime: 'image/jpeg' });
    expect(calls[1]!.url).toBe('https://lookaside.fb/x');
    expect((calls[1]!.init?.headers as Record<string, string>).authorization).toBe('Bearer tok');
  });

  it('Kiểm tra Telegram: mã bot sai ra lỗi rõ ràng; đúng thì báo tên bot', async () => {
    const tg = new TelegramMessaging();
    const ctx: AdapterContext = { tenantId: 't', settings: {}, secrets: { botToken: '777:sai' } };
    await expect(tg.check({ ...ctx, fetch: fakeFetch([{ ok: false, error_code: 401, description: 'Unauthorized' }]).f })).rejects.toThrow('Mã bot Telegram sai hoặc đã bị thu hồi');
    await expect(tg.check({ ...ctx, secrets: {} })).rejects.toThrow('Chưa nhập mã bot');
    const ok = await tg.check({ ...ctx, fetch: fakeFetch([{ ok: true, result: { id: 777, username: 'shopa_bot' } }, { ok: true, result: { url: 'https://crm/x' } }]).f });
    expect(ok).toBe('Kết nối tốt: bot @shopa_bot');
  });
});
