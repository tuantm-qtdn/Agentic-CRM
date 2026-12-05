import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createDb, migrate, seedDemo, withTenant, DEMO_TENANT_ID, type Db, type Tx } from '@crm/db';
import type { Actor } from '@crm/contracts';
import {
  abWinner, campaignAudience, campaignRecipients, cancelCampaign, createCampaign, createContact, createSmsTemplate, getCampaign, inCampaignWindow, launchCampaign,
  listSmsTemplates, recordConsent, runCampaigns, saveSegment, updateCampaign, withdrawMarketing,
} from '../src';

const url = process.env.TEST_DATABASE_URL;
const T = DEMO_TENANT_ID;
const DAY = new Date('2026-12-05T03:00:00Z'); // 10h giờ VN
const NIGHT = new Date('2026-12-05T15:00:00Z'); // 22h giờ VN
const phone = () => `09${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;

describe('M10: khung giờ, bên thắng A/B', () => {
  it('chỉ gửi 8h–21h giờ Việt Nam', () => {
    expect(inCampaignWindow(DAY)).toBe(true);
    expect(inCampaignWindow(NIGHT)).toBe(false);
  });
  it('A/B cần đủ tin và chênh ≥ 2 điểm %', () => {
    const v = (variant: string, sent: number, clicked: number, opened: number) => ({ variant, recipients: sent, pending: 0, queued: 0, skipped: 0, failed: 0, sent, delivered: 0, opened, clicked });
    expect(abWinner('email', [v('A', 10, 1, 2), v('B', 10, 5, 6)])?.variant).toBeNull();
    expect(abWinner('email', [v('A', 100, 3, 20), v('B', 100, 8, 22)])?.variant).toBe('B');
    expect(abWinner('email', [v('A', 100, 3, 30), v('B', 100, 3, 20)])).toMatchObject({ variant: 'A', metric: 'opened' });
    expect(abWinner('email', [v('A', 100, 3, 20)])).toBeNull();
  });
});

describe.skipIf(!url)('M10 chiến dịch SMS: người nhận, A/B, gửi theo lô, hủy (cần TEST_DATABASE_URL)', () => {
  let db: Db;
  const run = randomUUID().slice(0, 6);
  const u1 = randomUUID();
  const A: Actor = { type: 'user', id: u1 };
  const tx = <R>(fn: (t: Tx) => Promise<R>) => withTenant(db, T, fn);
  const tag = `cd${run}`;
  let segId: string;
  let tplA: string, tplB: string, tplTx: string;
  const ids: string[] = [];

  beforeAll(async () => {
    db = createDb({ connectionString: url, max: 3 });
    await migrate(db);
    await seedDemo(db);
    await tx((t) => t.insertInto('users').values({ tenant_id: T, id: u1, email: `${u1}@m10.test`, full_name: `MKT ${run}`, role: 'manager', branch_id: null, external_id: null, status: 'active' }).execute());
    // 30 khách đồng ý quảng cáo qua SMS, 1 khách chưa đồng ý, 1 khách không có SĐT
    for (let i = 0; i < 32; i++) {
      const c = await tx((t) => createContact(t, T, { fullName: `Khách ${tag} ${i}`, ...(i === 31 ? {} : { phone: phone() }), tags: [tag] }, A));
      ids.push(c.id);
      if (i < 30) await tx((t) => recordConsent(t, T, { contactId: c.id, channel: 'sms', purpose: 'marketing', granted: true, source: 'staff', evidence: { note: 'đồng ý tại quầy' }, recordedBy: u1, actor: A }));
    }
    segId = (await tx((t) => saveSegment(t, T, null, { name: `Seg ${tag}`, filter: { tags: [tag] }, shared: true }, A, true))).id;
    tplA = (await tx((t) => createSmsTemplate(t, T, { code: `km_a_${run}`, name: `KM A ${run}`, body: '{shop}: {name} oi, giam {pct} cuoi tuan', purpose: 'marketing' }))).id;
    tplB = (await tx((t) => createSmsTemplate(t, T, { code: `km_b_${run}`, name: `KM B ${run}`, body: '{shop} tang ban ma {pct}', purpose: 'marketing' }))).id;
    tplTx = (await tx((t) => listSmsTemplates(t, T))).find((x) => x.purpose === 'transactional')!.id;
  });
  afterAll(async () => { await db?.destroy(); });

  it('đếm người nhận, chặn mẫu giao dịch và thiếu tham số; chia A/B; gửi theo lô trong giờ; khách vừa từ chối thì bỏ qua', async () => {
    const aud = await tx((t) => campaignAudience(t, { channel: 'sms', segmentId: segId, templateId: tplA }));
    expect(aud).toMatchObject({ segment: 32, reachable: 31, eligible: 30, purpose: 'marketing' });

    await expect(tx((t) => createCampaign(t, T, { name: 'x', channel: 'sms', segmentId: segId, templateId: tplTx }, A))).rejects.toThrow(/tin giao dịch/);
    await expect(tx((t) => createCampaign(t, T, { name: 'x', channel: 'sms', segmentId: segId, templateId: tplA }, A))).rejects.toThrow(/pct/);
    const c = await tx((t) => createCampaign(t, T, { name: `CD ${run}`, channel: 'sms', segmentId: segId, templateId: tplA, params: { pct: '10%' } }, A));
    await tx((t) => updateCampaign(t, T, c.id, { name: `CD ${run}`, channel: 'sms', segmentId: segId, templateId: tplA, templateBId: tplB, splitB: 50, params: { pct: '10%' } }, A));

    const launched = await tx((t) => launchCampaign(t, T, c.id, {}, A, undefined, DAY));
    expect(launched.status).toBe('scheduled');
    expect(launched.total).toBe(30);
    expect(launched.excluded).toEqual({ noAddress: 1, noConsent: 1 });
    expect(launched.variants?.map((v) => [v.variant, v.recipients])).toEqual([['A', 15], ['B', 15]]);
    await expect(tx((t) => updateCampaign(t, T, c.id, { name: 'y', channel: 'sms', templateId: tplA, params: { pct: '1' } }, A))).rejects.toThrow(/nháp/);

    // Một khách rút đồng ý sau khi chốt danh sách: lúc gửi vẫn bị bỏ qua
    const r0 = (await tx((t) => campaignRecipients(t, c.id)))[0]!;
    await tx((t) => withdrawMarketing(t, T, r0.contact_id, 'sms', 'staff', A));

    expect((await tx((t) => runCampaigns(t, T, NIGHT))).waiting).toBe(true);
    const b1 = await tx((t) => runCampaigns(t, T, DAY, 20));
    expect(b1.sent).toBeGreaterThanOrEqual(19);
    expect((await tx((t) => getCampaign(t, c.id))).status).toBe('sending');
    await tx((t) => runCampaigns(t, T, DAY, 20));
    const done = await tx((t) => getCampaign(t, c.id));
    expect(done.status).toBe('done');
    expect(done.stats.pending).toBe(0);
    expect(done.stats.queued).toBe(29);
    expect(done.stats.skipped).toBe(1);
    const sms = await tx((t) => t.selectFrom('sms_messages').select(['text', 'ref_type']).where('ref_id', '=', c.id).execute());
    expect(sms).toHaveLength(30);
    expect(sms.some((m) => /giam 10% cuoi tuan/.test(m.text))).toBe(true);
    expect(sms.some((m) => /tang ban ma 10%/.test(m.text))).toBe(true);
  });

  it('hủy chiến dịch đã lên lịch: người nhận chưa gửi thì bỏ qua', async () => {
    const c = await tx((t) => createCampaign(t, T, { name: `Hẹn ${run}`, channel: 'sms', segmentId: segId, templateId: tplA, params: { pct: '5%' } }, A));
    await tx((t) => launchCampaign(t, T, c.id, { sendAt: new Date(DAY.getTime() + 86400_000).toISOString() }, A, undefined, DAY));
    expect((await tx((t) => runCampaigns(t, T, DAY))).sent).toBe(0);
    const x = await tx((t) => cancelCampaign(t, T, c.id, A));
    expect(x.status).toBe('cancelled');
    expect(x.stats.skipped).toBe(x.stats.recipients);
  });
});
