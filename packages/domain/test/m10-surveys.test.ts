import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, migrate, seedDemo, withSystem, withTenant, type Db, type Tx } from '@crm/db';
import type { Actor } from '@crm/contracts';
import {
  answerSurvey, contactSurveys, createContact, CreateContactInput, createWorkflow, listSurveys, executeTimer, npsOf, publicSurvey, publishWorkflow,
  recordConsent, recordStepFailure, runManually, sendSurvey, signupTenant, surveyReport, updateSurvey, WorkflowDefinition, type PublicLinks, type TimerRow,
} from '../src';

const url = process.env.TEST_DATABASE_URL;
const DAY = new Date('2026-12-05T03:00:00Z'); // 10h giờ VN
const LINKS: PublicLinks = { apiBase: 'https://api.test/api/v1', webBase: 'https://app.test', secret: 'bi-mat' };

describe('M10: tính NPS', () => {
  it('NPS = %ủng hộ − %không hài lòng; tỷ lệ trả lời theo số lời mời', () => {
    expect(npsOf([10, 9, 8, 7, 6, 0], 12)).toMatchObject({ responses: 6, promoters: 2, passives: 2, detractors: 2, nps: 0, responseRate: 50 });
    expect(npsOf([10, 10, 9, 3], 4).nps).toBe(50);
    expect(npsOf([], 5)).toMatchObject({ nps: null, responseRate: 0 });
    expect(npsOf([], 0).responseRate).toBeNull();
  });
});

describe.skipIf(!url)('M10 khảo sát NPS và bước hành trình (cần TEST_DATABASE_URL)', () => {
  let db: Db;
  const suffix = Date.now().toString(36);
  let tenantId: string;
  let owner: Actor;
  const tx = <R>(fn: (t: Tx) => Promise<R>) => withTenant(db, tenantId, fn);
  const newContact = async (name: string, consent: boolean) => {
    const c = await tx((t) => createContact(t, tenantId, CreateContactInput.parse({ fullName: name, phone: `09${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}` }), owner));
    if (consent) await tx((t) => recordConsent(t, tenantId, { contactId: c.id, channel: 'sms', purpose: 'care', granted: true, source: 'staff', actor: owner }));
    return c;
  };

  beforeAll(async () => {
    db = createDb({ connectionString: url, max: 3 });
    await migrate(db);
    await seedDemo(db);
    const r = await withSystem(db, (t) => signupTenant(t, { name: `Shop NPS ${suffix}`, ownerEmail: `chu.${suffix}@m10s.vn`, ownerName: 'Chủ NPS' }));
    tenantId = r.tenant.id;
    owner = { type: 'user', id: r.owner!.id };
  });
  afterAll(async () => { await db?.destroy(); });

  it('mời qua SMS cần đồng ý chăm sóc; 30 ngày mời một lần; khách chấm 0–6 thì có việc gọi lại, chấm lại không tạo trùng', async () => {
    const [s] = await tx((t) => listSurveys(t, tenantId)) as [Awaited<ReturnType<typeof listSurveys>>[number]];
    const ok = await newContact(`NPS có đồng ý ${suffix}`, true);
    const no = await newContact(`NPS chưa đồng ý ${suffix}`, false);

    const denied = await tx((t) => sendSurvey(t, tenantId, s.id, { contactId: no.id, channel: 'sms' }, owner, LINKS, { now: DAY }));
    expect(denied.skipped).toMatch(/chưa đồng ý/);
    expect(denied.responseId).toBeNull();

    const sent = await tx((t) => sendSurvey(t, tenantId, s.id, { contactId: ok.id, channel: 'sms' }, owner, LINKS, { now: DAY }));
    expect(sent.skipped).toBeNull();
    expect(sent.link).toMatch(new RegExp(`^https://app\\.test/survey\\?t=${tenantId}\\.[A-Za-z0-9_-]+$`));
    const token = sent.link!.split('.').pop()!;
    const sms = await tx((t) => t.selectFrom('sms_messages').select(['text', 'purpose', 'status']).where('contact_id', '=', ok.id).executeTakeFirstOrThrow());
    expect(sms).toMatchObject({ purpose: 'care', status: 'queued' });
    expect(sms.text).toContain(sent.link!);

    const again = await tx((t) => sendSurvey(t, tenantId, s.id, { contactId: ok.id, channel: 'sms' }, owner, LINKS, { now: new Date(DAY.getTime() + 86400_000) }));
    expect(again.skipped).toMatch(/30 ngày/);

    const pub = await tx((t) => publicSurvey(t, token));
    expect(pub).toMatchObject({ shop: `Shop NPS ${suffix}`, answered: false });
    expect(pub.question).toContain(`Shop NPS ${suffix}`);
    await expect(tx((t) => publicSurvey(t, 'sai-token-12345'))).rejects.toThrow();

    await tx((t) => answerSurvey(t, tenantId, token, { score: 4, comment: 'Giao hàng chậm' }, DAY));
    await tx((t) => answerSurvey(t, tenantId, token, { score: 3 }, DAY));
    const tasks = await tx((t) => t.selectFrom('tasks').select(['title', 'priority']).where('contact_id', '=', ok.id).execute());
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({ priority: 'high' });
    expect(tasks[0]!.title).toContain('(4/10)');
    expect((await tx((t) => publicSurvey(t, token))).answered).toBe(true);
    await expect(tx((t) => answerSurvey(t, tenantId, token, { score: 9 }, new Date(DAY.getTime() + 8 * 86400_000)))).rejects.toThrow(/đã đóng/);

    const rep = await tx((t) => surveyReport(t, s.id, { days: 30 }, new Date(DAY.getTime() + 86400_000)));
    expect(rep).toMatchObject({ sent: 1, responses: 1, detractors: 1, nps: -100 });
    expect(rep.comments[0]).toMatchObject({ score: 3 });
    expect(await tx((t) => contactSurveys(t, ok.id))).toHaveLength(1);

    // Tắt khảo sát thì không mời được nữa
    await tx((t) => updateSurvey(t, tenantId, s.id, { name: s.name, question: s.question, inviteText: s.invite_text, active: false }, owner));
    await expect(tx((t) => sendSurvey(t, tenantId, s.id, { contactId: no.id, channel: 'sms' }, owner, LINKS, { now: DAY }))).rejects.toThrow();
    await tx((t) => updateSurvey(t, tenantId, s.id, { name: s.name, question: s.question, inviteText: s.invite_text, active: true }, owner));
  });

  it('bước "Gửi khảo sát" trong hành trình: gửi được khi khách đồng ý (trong giờ), không đồng ý thì bước báo lỗi rõ', async () => {
    const [s] = await tx((t) => listSurveys(t, tenantId)) as [Awaited<ReturnType<typeof listSurveys>>[number]];
    const d = WorkflowDefinition.parse({
      nodes: [
        { id: 'trigger', type: 'trigger', config: { kind: 'manual' } },
        { id: 'nps', type: 'send_survey', config: { surveyId: s.id, channel: 'sms' } },
      ],
      edges: [{ id: 'e1', source: 'trigger', target: 'nps' }],
      settings: { cooldownMinutes: 5 },
    });
    const w = await tx((t) => createWorkflow(t, tenantId, { name: `Hành trình NPS ${suffix}`, definition: d }, owner));
    await tx((t) => publishWorkflow(t, tenantId, w.id, owner));
    const drain = async () => {
      for (let i = 0; i < 10; i++) {
        const timers = await withSystem(db, (t) => t.selectFrom('workflow_timers').select(['tenant_id', 'id', 'run_id', 'node_id', 'kind', 'attempt']).where('tenant_id', '=', tenantId).where('due_at', '<=', new Date()).execute());
        if (!timers.length) return;
        for (const tm of timers as TimerRow[]) {
          try { await tx((t) => executeTimer(t, tm)); } catch (e) { await tx((t) => recordStepFailure(t, tm, e)); }
        }
      }
    };
    const stepOf = (contactId: string) => tx((t) => t.selectFrom('workflow_step_runs as s').innerJoin('workflow_runs as r', 'r.id', 's.run_id')
      .select(['s.status', 's.error']).where('r.contact_id', '=', contactId).where('s.node_id', '=', 'nps').orderBy('s.started_at', 'desc').executeTakeFirst());

    const no = await newContact(`HT chưa đồng ý ${suffix}`, false);
    await tx((t) => runManually(t, tenantId, w.id, { contactId: no.id }, owner, 'owner'));
    await drain();
    const failed = await stepOf(no.id);
    expect(failed?.status).toBe('failed');
    expect(failed?.error).toMatch(/chưa đồng ý|chỉ gửi từ/);

    const ok = await newContact(`HT có đồng ý ${suffix}`, true);
    await tx((t) => runManually(t, tenantId, w.id, { contactId: ok.id }, owner, 'owner'));
    await drain();
    const step = await stepOf(ok.id);
    const h = (new Date().getUTCHours() + 7) % 24;
    if (h >= 8 && h < 21) {
      expect(step?.status).toBe('completed');
      expect(await tx((t) => contactSurveys(t, ok.id))).toHaveLength(1);
    } else {
      // Ngoài giờ gửi tin chăm sóc: bước báo lỗi rõ ràng
      expect(step?.error).toMatch(/chỉ gửi từ/);
    }
  });
});
