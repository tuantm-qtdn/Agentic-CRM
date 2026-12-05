import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createDb, migrate, seedDemo, withTenant, DEMO_TENANT_ID, type Db, type Tx } from '@crm/db';
import type { Actor } from '@crm/contracts';
import {
  applyEmailEvent, canContact, checkEmailDomain, contactEmails, createContact, createEmailTemplate, emailStats, getEmail, htmlToText, listEmails, listEmailTemplates,
  markEmailSent, queueEmail, recordConsent, recordEmailClick, recordEmailOpen, renderEmailText, textToHtml, trackEmail, type EmailLinks,
} from '../src';

const url = process.env.TEST_DATABASE_URL;
const T = DEMO_TENANT_ID;
const DAY = new Date('2026-12-05T03:00:00Z');
const NIGHT = new Date('2026-12-05T15:00:00Z');
const LINKS: EmailLinks = { trackBase: 'https://api.test/api/v1/public/email/T', unsubscribeUrl: (id) => `https://web.test/unsubscribe?t=tok-${id}` };

describe('M17: nội dung email', () => {
  it('thay tham số, escape giá trị trong HTML, báo thiếu tham số', () => {
    expect(renderEmailText('<p>Chào {name}</p>', { name: '<script>x</script>' }, true)).toBe('<p>Chào &lt;script&gt;x&lt;/script&gt;</p>');
    expect(renderEmailText('Đơn {code}', { code: 'A&B' }, false)).toBe('Đơn A&B');
    expect(() => renderEmailText('{a} {b}', {}, true)).toThrow(/a, b/);
  });
  it('tự soạn sang HTML có đoạn và link; HTML sang chữ thường', () => {
    expect(textToHtml('Chào <bạn>\nxem https://shop.vn/a\n\nCảm ơn')).toBe('<p>Chào &lt;bạn&gt;<br>xem <a href="https://shop.vn/a">https://shop.vn/a</a></p>\n<p>Cảm ơn</p>');
    expect(htmlToText('<p>Xem <a href="https://x.vn">đây</a></p><p>A &amp; B</p>')).toBe('Xem đây (https://x.vn)\n\nA & B');
  });
  it('gắn theo dõi: đổi link theo thứ tự, thêm ảnh mở và chân hủy đăng ký', () => {
    const r = trackEmail('<a href="https://a.vn/?x=1&amp;y=2">A</a> <a class="b" href="http://b.vn">B</a> <a href="mailto:x@y.vn">M</a>', { trackBase: 'https://t', token: 'tok', unsubscribeUrl: 'https://u', shop: 'Shop <A>' });
    expect(r.links).toEqual(['https://a.vn/?x=1&y=2', 'http://b.vn']);
    expect(r.html).toContain('href="https://t/c/tok/0"');
    expect(r.html).toContain('<a class="b" href="https://t/c/tok/1"');
    expect(r.html).toContain('href="mailto:x@y.vn"');
    expect(r.html).toContain('src="https://t/o/tok.gif"');
    expect(r.html).toContain('Email từ Shop &lt;A&gt;. <a href="https://u"');
  });
  it('kiểm tra SPF, DKIM, DMARC theo bản ghi DNS', async () => {
    const records: Record<string, string[][]> = {
      'shop.vn': [['v=spf1 include:_spf.mail.vn ', '~all'], ['google-site-verification=x']],
      'mail._domainkey.shop.vn': [['v=DKIM1; k=rsa; p=MIGf']],
      '_dmarc.shop.vn': [['v=DMARC1; p=quarantine; rua=mailto:d@shop.vn']],
    };
    const dns = { resolveTxt: async (h: string) => { if (!records[h]) throw new Error('ENOTFOUND'); return records[h]; } };
    const ok = await checkEmailDomain(dns, 'CSKH@Shop.vn', 'mail');
    expect(ok).toMatchObject({ domain: 'shop.vn', spf: { ok: true, record: 'v=spf1 include:_spf.mail.vn ~all' }, dkim: { ok: true }, dmarc: { ok: true, note: 'Có DMARC, chính sách quarantine' } });
    const bad = await checkEmailDomain(dns, 'khac.vn');
    expect([bad.spf.ok, bad.dkim.ok, bad.dmarc.ok]).toEqual([false, false, false]);
    await expect(checkEmailDomain(dns, 'không hợp lệ')).rejects.toThrow(/Tên miền/);
  });
});

describe.skipIf(!url)('M17 email: gửi theo mẫu, đồng ý, theo dõi mở/click, sự kiện dịch vụ gửi (cần TEST_DATABASE_URL)', () => {
  let db: Db;
  const run = randomUUID().slice(0, 6);
  const u1 = randomUUID();
  const A: Actor = { type: 'user', id: u1 };
  const tx = <R>(fn: (t: Tx) => Promise<R>) => withTenant(db, T, fn);
  const mail = (k: string) => `${k}.${run}.${randomUUID().slice(0, 4)}@khach.test`;

  beforeAll(async () => {
    db = createDb({ connectionString: url, max: 3 });
    await migrate(db);
    await seedDemo(db);
    await tx((t) => t.insertInto('users').values({ tenant_id: T, id: u1, email: `${u1}@mail.test`, full_name: `Email ${run}`, role: 'sales', branch_id: null, external_id: null, status: 'active' }).execute());
  });
  afterAll(async () => { await db?.destroy(); });

  it('gửi theo mẫu: điền tên khách, gắn theo dõi và hủy đăng ký; mở, bấm link, đến hộp thư, bị trả lại', async () => {
    await tx(async (t) => {
      const tpl = (await listEmailTemplates(t, T)).find((x) => x.code === 'order_confirmed')!;
      expect(tpl.params).toEqual(['shop', 'order_code', 'name', 'total']);
      const to = mail('don');
      const c = await createContact(t, T, { fullName: `Hà <b>${run}</b>`, email: to.toUpperCase() }, A);
      const m = await queueEmail(t, T, { contactId: c.id, templateId: tpl.id, params: { order_code: 'DH7', total: '990.000đ' } }, A, LINKS, { now: DAY });
      expect(m).toMatchObject({ status: 'queued', to_email: to, purpose: 'transactional', template_name: 'Xác nhận đơn hàng' });
      expect(m.subject).toMatch(/: xác nhận đơn DH7$/);
      const full = await getEmail(t, m.id);
      expect(full.html).toContain(`Chào Hà &lt;b&gt;${run}&lt;/b&gt;`);
      expect(full.html).toContain(`https://web.test/unsubscribe?t=tok-${c.id}`);
      expect(full.text).toContain('Đơn DH7 của bạn đã được xác nhận');
      const row = await t.selectFrom('email_messages').select(['track_token']).where('id', '=', m.id).executeTakeFirstOrThrow();
      // Mở hai lần: đếm 2, dòng thời gian một lần
      expect(await recordEmailOpen(t, row.track_token)).toBe(true);
      await recordEmailOpen(t, row.track_token);
      expect(await recordEmailOpen(t, 'sai-ma-khong-ton-tai')).toBe(false);
      const opened = await t.selectFrom('timeline_events').select('kind').where('contact_id', '=', c.id).where('kind', '=', 'email.opened').execute();
      expect(opened).toHaveLength(1);
      // Mẫu không có link: thứ tự link nào cũng không chuyển hướng
      expect(await recordEmailClick(t, row.track_token, 0)).toBeNull();
      await markEmailSent(t, m.id, { provider: 'mock', externalId: `x-${m.id}` });
      expect(await applyEmailEvent(t, T, 'mock', { messageId: `x-${m.id}`, type: 'delivered', at: DAY.toISOString() })).toBe(true);
      expect(await applyEmailEvent(t, T, 'mock', { messageId: `x-${m.id}`, type: 'bounced', at: DAY.toISOString(), error: '550 hộp thư không tồn tại' })).toBe(true);
      const [e] = await contactEmails(t, c.id);
      expect(e).toMatchObject({ status: 'bounced', open_count: 2, error: '550 hộp thư không tồn tại' });
    });
  });

  it('tự soạn có link: bấm link chuyển về link gốc, tính là đã mở; email chưa có trong danh bạ vẫn gửi được tin giao dịch', async () => {
    await tx(async (t) => {
      const m = await queueEmail(t, T, { email: mail('la'), subject: 'Báo giá', text: 'Xem báo giá: https://shop.test/bg/1?a=1&b=2' }, A, LINKS, { now: DAY });
      expect(m).toMatchObject({ status: 'queued', contact_id: null });
      const full = await getEmail(t, m.id);
      expect(full.html).not.toContain('Hủy nhận email');
      const row = await t.selectFrom('email_messages').select(['track_token']).where('id', '=', m.id).executeTakeFirstOrThrow();
      expect(await recordEmailClick(t, row.track_token, 0)).toBe('https://shop.test/bg/1?a=1&b=2');
      expect(await recordEmailClick(t, row.track_token, 1)).toBeNull();
      const r = await t.selectFrom('email_messages').select(['click_count', 'opened_at', 'clicked_at']).where('id', '=', m.id).executeTakeFirstOrThrow();
      expect(r.click_count).toBe(1);
      expect(r.opened_at).not.toBeNull();
      await expect(queueEmail(t, T, { email: 'khong-phai-email', subject: 'x', text: 'y' }, A, LINKS)).rejects.toThrow(/Email không hợp lệ/);
    });
  });

  it('email chăm sóc cần đồng ý, đúng khung giờ; hủy đăng ký qua dịch vụ gửi rút đồng ý', async () => {
    const c = await tx(async (t) => {
      await createEmailTemplate(t, T, { code: `tri_an_${run}`, name: `Tri ân ${run}`, subject: 'Tri ân {name}', body: '<p>Cảm ơn {name}</p>', purpose: 'care' });
      const c = await createContact(t, T, { fullName: `Tri ân ${run}`, email: mail('ta') }, A);
      return c;
    });
    const tplId = await tx(async (t) => (await listEmailTemplates(t, T)).find((x) => x.code === `tri_an_${run}`)!.id);
    await tx(async (t) => {
      expect(await queueEmail(t, T, { contactId: c.id, templateId: tplId }, A, LINKS, { now: DAY })).toMatchObject({ status: 'skipped', error: 'Khách chưa đồng ý nhận email chăm sóc' });
      await recordConsent(t, T, { contactId: c.id, channel: 'email', purpose: 'care', granted: true, source: 'staff', actor: A });
    });
    const m = await tx(async (t) => {
      expect(await queueEmail(t, T, { contactId: c.id, templateId: tplId }, A, LINKS, { now: NIGHT })).toMatchObject({ status: 'skipped', error: expect.stringMatching(/8h đến 21h/) });
      const m = await queueEmail(t, T, { contactId: c.id, templateId: tplId }, A, LINKS, { now: DAY });
      expect(m).toMatchObject({ status: 'queued', subject: `Tri ân Tri ân ${run}` });
      await markEmailSent(t, m.id, { provider: 'mock', externalId: `u-${m.id}` });
      return m;
    });
    await tx(async (t) => {
      expect(await applyEmailEvent(t, T, 'mock', { messageId: `u-${m.id}`, type: 'unsubscribed', at: DAY.toISOString() })).toBe(true);
      expect(await canContact(t, c.id, 'email', 'care')).toBe(false);
      expect(await canContact(t, c.id, 'email', 'transactional')).toBe(true);
    });
  });

  it('lọc đã mở, tìm theo tiêu đề; phạm vi riêng không thấy email người khác; thống kê tỉ lệ', async () => {
    await tx(async (t) => {
      const other: Actor = { type: 'user', id: randomUUID() };
      await t.insertInto('users').values({ tenant_id: T, id: other.id, email: `${other.id}@mail.test`, full_name: 'Khác', role: 'sales', branch_id: null, external_id: null, status: 'active' }).execute();
      const c = await createContact(t, T, { fullName: `Lọc ${run}`, email: mail('loc') }, other);
      const m = await queueEmail(t, T, { contactId: c.id, subject: `Chủ đề ${run}`, text: 'Nội dung' }, other, LINKS, { now: DAY });
      await markEmailSent(t, m.id, { provider: 'mock', externalId: `s-${m.id}` });
      const tok = (await t.selectFrom('email_messages').select('track_token').where('id', '=', m.id).executeTakeFirstOrThrow()).track_token;
      await recordEmailOpen(t, tok);
      const opened = await listEmails(t, { page: 1, pageSize: 20, q: `Chủ đề ${run}` }, { opened: 'true' });
      expect(opened.items.map((x) => x.id)).toEqual([m.id]);
      expect((await listEmails(t, { page: 1, pageSize: 20, q: `Chủ đề ${run}` }, {}, { scope: 'own', userId: u1 })).items).toHaveLength(0);
      const st = await emailStats(t, new Date(Date.now() - 60_000), new Date(Date.now() + 60_000));
      expect(st.sent).toBeGreaterThanOrEqual(1);
      expect(st.opened).toBeGreaterThanOrEqual(1);
      expect(st.openRate).toBeGreaterThan(0);
    });
  });
});
