import { createHmac } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  buildVietQrPayload, canSendZaloConsultation, createDefaultRegistry, crc16ccitt, GenericHttpSms, GenericWebhookVoice,
  MessengerMessaging, openSecrets, sealSecrets, secretHint, tingeeSign, tingeeTimestamp, TingeePayment, vnpSign, VnpayPayment,
} from '../src';

const ctx = (settings: Record<string, unknown> = {}, secrets: Record<string, string> = {}) => ({ tenantId: 't', settings, secrets });

describe('VietQR', () => {
  it('CRC16-CCITT đúng với vector chuẩn', () => {
    expect(crc16ccitt('123456789')).toBe('29B1');
  });
  it('payload có mã tiền VND, quốc gia VN và CRC hợp lệ', () => {
    const p = buildVietQrPayload({ bankBin: '970436', accountNo: '0011001234567', amountVnd: 189000, addInfo: 'DH0001' });
    expect(p).toContain('5303704');
    expect(p).toContain('5802VN');
    expect(p).toContain('5406189000');
    expect(crc16ccitt(p.slice(0, -4))).toBe(p.slice(-4));
  });
});

describe('VNPay', () => {
  it('tạo URL có chữ ký và xác minh được webhook', async () => {
    const vnp = new VnpayPayment();
    const c = ctx({ payUrl: 'https://sandbox.vnpayment.vn/paymentv2/vpcpay.html', tmnCode: 'DEMO', returnUrl: 'https://crm.example.com/return' }, { hashSecret: 's3cret' });
    const { payUrl, billId } = await vnp.createPayment(c, { orderCode: 'DH0001', amountVnd: 189000, description: 'Thanh toan DH0001' });
    expect(payUrl).toContain('vnp_Amount=18900000');
    expect(new URL(payUrl).searchParams.get('vnp_TxnRef')).toBe(billId);
    const q: Record<string, string> = { vnp_TmnCode: 'DEMO', vnp_TxnRef: billId!, vnp_Amount: '18900000', vnp_ResponseCode: '00', vnp_TransactionStatus: '00', vnp_TransactionNo: '123' };
    q.vnp_SecureHash = vnpSign(q, 's3cret');
    expect(vnp.verifyWebhook(c, { headers: {}, body: q })).toMatchObject({ billId, amountVnd: 189000, success: true });
    expect(vnp.verifyWebhook(c, { headers: {}, body: { ...q, vnp_Amount: '1' } })).toBeNull();
    const failed = { ...q, vnp_TransactionStatus: '04' };
    expect(vnp.verifyWebhook(c, { headers: {}, body: { ...failed, vnp_SecureHash: vnpSign(failed, 's3cret') } })).toMatchObject({ success: false });
    const otherMerchant = { ...q, vnp_TmnCode: 'OTHER' };
    expect(vnp.verifyWebhook(c, { headers: {}, body: { ...otherMerchant, vnp_SecureHash: vnpSign(otherMerchant, 's3cret') } })).toBeNull();
  });
});

describe('Zalo cửa sổ gửi tin', () => {
  it('miễn phí trong 48 giờ, cho phép tới 7 ngày, chặn sau đó', () => {
    const now = new Date('2026-12-04T00:00:00Z');
    expect(canSendZaloConsultation(new Date('2026-12-03T00:00:00Z'), now)).toEqual({ allowed: true, free: true });
    expect(canSendZaloConsultation(new Date('2026-11-30T00:00:00Z'), now)).toEqual({ allowed: true, free: false });
    expect(canSendZaloConsultation(new Date('2026-11-20T00:00:00Z'), now).allowed).toBe(false);
  });
});

describe('Messenger webhook', () => {
  it('xác minh chữ ký và tách tin nhắn', () => {
    const m = new MessengerMessaging();
    const body = { entry: [{ messaging: [{ sender: { id: 'psid1' }, timestamp: 1764806400000, message: { mid: 'm1', text: 'Còn hàng không shop?' } }] }] };
    const rawBody = JSON.stringify(body);
    const sig = 'sha256=' + createHmac('sha256', 'app').update(rawBody).digest('hex');
    expect(m.verifyWebhook(ctx({}, { appSecret: 'app' }), { headers: { 'x-hub-signature-256': sig }, body, rawBody })).toBe(true);
    expect(m.verifyWebhook(ctx({}, { appSecret: 'sai' }), { headers: { 'x-hub-signature-256': sig }, body, rawBody })).toBe(false);
    expect(m.parseWebhook({ headers: {}, body })[0]).toMatchObject({ externalUserId: 'psid1', text: 'Còn hàng không shop?' });
  });
});

describe('SMS HTTP chung', () => {
  it('gọi endpoint với Bearer token', async () => {
    let captured: { url: string; init: RequestInit } | undefined;
    const fakeFetch = (async (url: string, init: RequestInit) => {
      captured = { url, init };
      return new Response(JSON.stringify({ messageId: 'sms-1' }), { status: 200 });
    }) as unknown as typeof fetch;
    const r = await new GenericHttpSms().send({ ...ctx({ endpoint: 'https://sms.example/send' }, { apiKey: 'k' }), fetch: fakeFetch }, { to: '0901234567', text: 'Mã OTP 123456' });
    expect(r.messageId).toBe('sms-1');
    expect((captured!.init.headers as Record<string, string>).authorization).toBe('Bearer k');
  });
});

describe('Registry', () => {
  it('có đủ cổng tổng đài, SMS, email, thanh toán, nhắn tin', () => {
    const r = createDefaultRegistry();
    for (const k of ['voice', 'sms', 'email', 'payment', 'messaging'] as const) expect(r.list(k).length).toBeGreaterThan(0);
    expect(() => r.get('sms', 'khong-co')).toThrow();
  });
});

describe('Tingee', () => {
  const t = new TingeePayment();
  const c = ctx({ env: 'uat', vaAccountNumber: '9620000123', bankBin: '970418' }, { clientId: 'cli-1', secretToken: 'sec-xyz' });
  const body = { clientId: 'cli-1', transactionCode: 'FT001', amount: 150000, content: 'CK DH241205ABCDE', bank: 'BIDV', vaAccountNumber: '9620000123', transactionDate: '2026-12-05T10:00:00+07:00', additionalData: [{ billId: 'B-1' }] };
  const raw = JSON.stringify(body);

  it('thời điểm yêu cầu theo giờ Việt Nam, 17 chữ số', () => {
    expect(tingeeTimestamp(new Date('2026-12-04T17:30:01.234Z'))).toBe('20261205003001234');
  });

  it('webhook đúng chữ ký thì nhận, sai chữ ký hoặc sai client thì bỏ', () => {
    const ts = '20261205100000000';
    const ok = t.verifyWebhook(c, { headers: { 'x-signature': tingeeSign('sec-xyz', ts, raw), 'x-request-timestamp': ts }, body, rawBody: raw });
    expect(ok).toMatchObject({ providerTxnId: 'FT001', amountVnd: 150000, billId: 'B-1', content: 'CK DH241205ABCDE', success: true });
    expect(t.verifyWebhook(c, { headers: { 'x-signature': tingeeSign('sai', ts, raw), 'x-request-timestamp': ts }, body, rawBody: raw })).toBeNull();
    const other = { ...body, clientId: 'khac' };
    const raw2 = JSON.stringify(other);
    expect(t.verifyWebhook(c, { headers: { 'x-signature': tingeeSign('sec-xyz', ts, raw2), 'x-request-timestamp': ts }, body: other, rawBody: raw2 })).toBeNull();
  });

  it('bắt tay xác minh URL: encryptedToken = HMAC-SHA256(secretToken, plainToken)', () => {
    const r = t.handshake(c, { headers: { 'webhook-type': 'url-validation' }, body: { event: 'url-validation', plainToken: 'abc' } });
    expect(r).toEqual({ plainToken: 'abc', encryptedToken: createHmac('sha256', 'sec-xyz').update('abc').digest('hex') });
    expect(t.handshake(c, { headers: {}, body })).toBeNull();
  });

  it('tạo QR động: ký yêu cầu, gửi đúng VA và số tiền, trả billId', async () => {
    let sent: { url: string; headers: Record<string, string>; body: string } | undefined;
    const fetchMock = (async (url: string, init: RequestInit) => {
      sent = { url, headers: init.headers as Record<string, string>, body: init.body as string };
      return new Response(JSON.stringify({ code: '00', data: { qrCode: '000201TINGEE', billId: 'B-9' } }), { status: 200 });
    }) as unknown as typeof fetch;
    const out = await t.createPayment({ ...c, fetch: fetchMock }, { orderCode: 'DH241205ABCDE', amountVnd: 150000, description: 'Thanh toan DH241205ABCDE', expireMinutes: 60 });
    expect(out).toMatchObject({ qrPayload: '000201TINGEE', billId: 'B-9' });
    expect(sent!.url).toBe('https://uat-open-api.tingee.vn/v1/generate-dynamic-qr');
    expect(JSON.parse(sent!.body)).toMatchObject({ vaAccountNumber: '9620000123', bankBin: '970418', amount: 150000, expireInMinute: 60 });
    expect(sent!.headers['x-signature']).toBe(tingeeSign('sec-xyz', sent!.headers['x-request-timestamp']!, sent!.body));
  });
});

describe('Secret tích hợp', () => {
  const key = Buffer.alloc(32, 7).toString('base64');
  it('mã hóa rồi giải đúng; sai tenant/adapter (AAD) hoặc sai khóa thì không giải được', () => {
    const sealed = sealSecrets({ clientId: 'cli-1', secretToken: 'sec-xyz' }, 't1/payment/tingee', key);
    expect(sealed).not.toContain('sec-xyz');
    expect(openSecrets(sealed, 't1/payment/tingee', key)).toEqual({ clientId: 'cli-1', secretToken: 'sec-xyz' });
    expect(() => openSecrets(sealed, 't2/payment/tingee', key)).toThrow();
    expect(() => openSecrets(sealed, 't1/payment/tingee', Buffer.alloc(32, 8).toString('base64'))).toThrow();
    expect(secretHint({ clientId: 'cli-1', secretToken: 'sec-xyz' })).toBe('clientId: …li-1, secretToken: …-xyz');
  });
});

describe('M15: tổng đài SIP/webhook chung', () => {
  const v = new GenericWebhookVoice();
  const vctx = (secrets: Record<string, string> = {}) => ({ tenantId: 't', settings: { callUrl: 'https://pbx.test/call' }, secrets });
  it('bắt buộc mã xác thực webhook', () => {
    expect(v.verifyWebhook(vctx(), { headers: {}, body: {} })).toBe(false);
    expect(v.verifyWebhook(vctx(), { headers: { 'x-webhook-token': '' }, body: {} })).toBe(false);
    expect(v.verifyWebhook(vctx({ webhookToken: 'abc' }), { headers: { 'x-webhook-token': 'sai' }, body: {} })).toBe(false);
    expect(v.verifyWebhook(vctx({ webhookToken: 'abc' }), { headers: { 'x-webhook-token': 'abc' }, body: {} })).toBe(true);
  });
  it('nhận một hoặc nhiều sự kiện, bỏ sự kiện lạ', () => {
    const ev = v.parseWebhook({ headers: {}, body: [
      { type: 'started', callId: 1, from: '0901', to: '101', direction: 'inbound' },
      { type: 'ended', callId: '1', from: '0901', to: '101', durationSec: '42' },
      { type: 'hold', callId: '1' },
    ] });
    expect(ev).toHaveLength(2);
    expect(ev[0]).toMatchObject({ type: 'started', callId: '1', direction: 'inbound' });
    expect(ev[1]).toMatchObject({ type: 'ended', durationSec: 42, direction: undefined });
  });
  it('click-to-call gửi máy nhánh và số khách tới tổng đài', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ callId: 'pbx-9' }), { status: 200 }));
    const r = await v.clickToCall({ ...vctx({ apiKey: 'k' }), fetch: fetchMock as unknown as typeof fetch }, { extension: '101', to: '0901' });
    expect(r.callId).toBe('pbx-9');
    expect(JSON.parse((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body as string)).toEqual({ extension: '101', to: '0901' });
  });
});
