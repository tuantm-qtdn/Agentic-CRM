import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { MessengerMessaging, pkceChallenge, ZaloOaMessaging, zaloSignature, type AdapterContext } from '../src';

type Call = { url: string; init?: RequestInit };
/** fetch giả: trả lần lượt các phản hồi, ghi lại lời gọi. */
function fakeFetch(responses: unknown[]) {
  const calls: Call[] = [];
  const f = (async (url: string, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    const body = responses.shift() ?? {};
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as unknown as typeof fetch;
  return { f, calls };
}

describe('Zalo OA', () => {
  const zalo = new ZaloOaMessaging();
  const ctx: AdapterContext = { tenantId: 't', settings: { appId: 'app1' }, secrets: { appSecret: 'as', oaSecretKey: 'oak', accessToken: 'tok' } };
  const body = { app_id: 'app1', event_name: 'user_send_image', timestamp: '1733400000000', sender: { id: 'u1' }, recipient: { id: 'oa9' },
    message: { msg_id: 'm1', text: 'ảnh nè', attachments: [{ type: 'image', payload: { url: 'https://zalo.cdn/a.jpg', thumbnail: 'https://zalo.cdn/t.jpg' } }] } };
  const raw = JSON.stringify(body);

  it('kiểm chữ ký webhook theo App ID + body + timestamp + OA secret key', () => {
    const sig = `mac=${zaloSignature('app1', raw, body.timestamp, 'oak')}`;
    expect(zalo.verifyWebhook(ctx, { headers: { 'x-zevent-signature': sig }, body, rawBody: raw })).toBe(true);
    expect(zalo.verifyWebhook(ctx, { headers: { 'x-zevent-signature': 'mac=deadbeef' }, body, rawBody: raw })).toBe(false);
    expect(zalo.verifyWebhook({ ...ctx, secrets: {} }, { headers: { 'x-zevent-signature': sig }, body, rawBody: raw })).toBe(false);
  });

  it('đọc tin ảnh: mã OA nhận, loại tin, tệp đính kèm', () => {
    const [m] = zalo.parseWebhook({ headers: {}, body });
    expect(m).toMatchObject({ externalUserId: 'u1', accountExternalId: 'oa9', externalMessageId: 'm1', text: 'ảnh nè', kind: 'image' });
    expect(m!.attachments![0]).toMatchObject({ type: 'image', url: 'https://zalo.cdn/a.jpg' });
    expect(zalo.parseWebhook({ headers: {}, body: { ...body, event_name: 'oa_send_text' } })).toEqual([]);
  });

  it('sự kiện khách đã xem theo danh sách mã tin', () => {
    const seen = zalo.parseSeen({ headers: {}, body: { event_name: 'user_seen_message', timestamp: '1733400000000', sender: { id: 'u1' }, recipient: { id: 'oa9' }, message: { msg_ids: ['a', 'b'] } } });
    expect(seen).toEqual([{ externalUserId: 'u1', accountExternalId: 'oa9', externalMessageIds: ['a', 'b'], at: new Date(1733400000000).toISOString() }]);
  });

  it('gửi ảnh bằng template media, lỗi của Zalo ném ra', async () => {
    const { f, calls } = fakeFetch([{ error: 0, data: { message_id: 'z1' } }, { error: -230, message: 'User has not interacted' }]);
    const r = await zalo.send({ ...ctx, fetch: f }, { to: 'u1', text: 'Mẫu đây ạ', attachments: [{ type: 'image', url: 'https://crm/x.jpg' }] });
    expect(r.externalMessageId).toBe('z1');
    const sent = JSON.parse(String(calls[0]!.init!.body));
    expect(sent.message.attachment.payload.elements[0].url).toBe('https://crm/x.jpg');
    expect((calls[0]!.init!.headers as Record<string, string>).access_token).toBe('tok');
    await expect(zalo.send({ ...ctx, fetch: f }, { to: 'u1', text: 'hi' })).rejects.toThrow(/-230/);
  });

  it('OAuth: URL ủy quyền có PKCE; đổi mã lấy token và đọc thông tin OA', async () => {
    const url = new URL(zalo.oauth.authorizeUrl(ctx, { redirectUri: 'https://api/cb', state: 'st', codeChallenge: pkceChallenge('v') }));
    expect(url.searchParams.get('app_id')).toBe('app1');
    expect(url.searchParams.get('code_challenge')).toBe(pkceChallenge('v'));
    const { f, calls } = fakeFetch([{ access_token: 'A', refresh_token: 'R', expires_in: '90000' }, { error: 0, data: { oa_id: 'oa9', name: 'Shop Hoa', avatar: 'https://a' } }]);
    const [acc] = await zalo.oauth.exchange({ ...ctx, fetch: f }, { code: 'c', redirectUri: 'https://api/cb', codeVerifier: 'v', query: {} });
    expect(acc).toMatchObject({ externalId: 'oa9', name: 'Shop Hoa', secrets: { accessToken: 'A', refreshToken: 'R' } });
    expect(new URLSearchParams(String(calls[0]!.init!.body)).get('code_verifier')).toBe('v');
    expect((calls[0]!.init!.headers as Record<string, string>).secret_key).toBe('as');
    const { f: f2 } = fakeFetch([{ error: -14014, error_description: 'Invalid refresh token' }]);
    await expect(zalo.oauth.refresh!({ ...ctx, fetch: f2 }, { refreshToken: 'old' })).rejects.toThrow(/Invalid refresh token/);
  });
});

describe('Facebook Messenger', () => {
  const fb = new MessengerMessaging();
  const ctx: AdapterContext = { tenantId: 't', settings: { appId: 'fbapp' }, secrets: { appSecret: 'sec', pageAccessToken: 'pt' } };

  it('kiểm chữ ký X-Hub-Signature-256 và đọc tin, bỏ tin echo', () => {
    const body = { object: 'page', entry: [{ id: 'page1', messaging: [
      { sender: { id: 'psid' }, recipient: { id: 'page1' }, timestamp: 1733400000000, message: { mid: 'mid1', text: 'chào shop' } },
      { sender: { id: 'page1' }, recipient: { id: 'psid' }, timestamp: 1733400000001, message: { mid: 'mid2', text: 'echo', is_echo: true } },
    ] }] };
    const raw = JSON.stringify(body);
    const sig = 'sha256=' + createHmac('sha256', 'sec').update(raw).digest('hex');
    expect(fb.verifyWebhook(ctx, { headers: { 'x-hub-signature-256': sig }, body, rawBody: raw })).toBe(true);
    expect(fb.verifyWebhook(ctx, { headers: { 'x-hub-signature-256': 'sha256=00' }, body, rawBody: raw })).toBe(false);
    const msgs = fb.parseWebhook({ headers: {}, body });
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toMatchObject({ externalUserId: 'psid', accountExternalId: 'page1', externalMessageId: 'mid1', kind: 'text' });
  });

  it('đã xem theo mốc watermark', () => {
    const seen = fb.parseSeen({ headers: {}, body: { object: 'page', entry: [{ id: 'page1', messaging: [{ sender: { id: 'psid' }, recipient: { id: 'page1' }, read: { watermark: 1733400000000 } }] }] } });
    expect(seen[0]).toMatchObject({ externalUserId: 'psid', externalMessageIds: [] });
  });

  it('ngoài 24 giờ nhân viên gửi bằng thẻ HUMAN_AGENT; tệp gửi thành tin riêng', async () => {
    const { f, calls } = fakeFetch([{ message_id: 'a1' }, { message_id: 'a2' }]);
    const r = await fb.send({ ...ctx, fetch: f }, { to: 'psid', text: 'Dạ', humanAgent: true, attachments: [{ type: 'file', url: 'https://crm/f.pdf', name: 'bao-gia.pdf' }] });
    expect(r.externalMessageId).toBe('a2');
    const first = JSON.parse(String(calls[0]!.init!.body));
    expect(first).toMatchObject({ messaging_type: 'MESSAGE_TAG', tag: 'HUMAN_AGENT', message: { attachment: { type: 'file' } } });
    expect(JSON.parse(String(calls[1]!.init!.body)).message).toEqual({ text: 'Dạ' });
  });

  it('OAuth: lấy token dài hạn, danh sách Fanpage và đăng ký webhook từng trang', async () => {
    const { f, calls } = fakeFetch([{ access_token: 's' }, { access_token: 'l' }, { data: [{ id: 'p1', name: 'Shop A', access_token: 'pa' }, { id: 'p2', name: 'Shop B', access_token: 'pb' }] }, { success: true }, { success: true }]);
    const accs = await fb.oauth.exchange({ ...ctx, fetch: f }, { code: 'c', redirectUri: 'https://api/cb', codeVerifier: '', query: {} });
    expect(accs.map((a) => [a.externalId, a.secrets.pageAccessToken])).toEqual([['p1', 'pa'], ['p2', 'pb']]);
    expect(calls.filter((c) => c.url.includes('/subscribed_apps'))).toHaveLength(2);
  });
});
