import { createEvent, Topics, type Actor } from '@crm/contracts';
import { newId, sql, type Tx } from '@crm/db';
import { enqueue } from '@crm/kafka';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { audit } from './audit';
import { createOrder, CreateOrderInput } from './orders';
import { addTimeline, contactSearch, createContact } from './contacts';
import { DomainError, invalid, notFound } from './errors';
import { assertStageFields, checkCustomFilter, customRedactor, customWhere, CustomFilter, resolveCustom, trustedWrite } from './custom-fields';
import { json } from './json';
import { paginate, type ListQuery, type Page } from './list';
import { normalizeVnPhone } from './phone';
import { createDeal } from './deals';
import { contactScope, type DataAccess } from './scope';
import { addBusinessMinutes, businessHours, notifyUsers, usersWithRole } from './workflow-engine';

// ---------- M3 bước 1: lead (LP-01 đến LP-06) ----------

const OPEN = ['new', 'working', 'qualified'] as const;
export const LEAD_STATUS = ['new', 'working', 'qualified', 'disqualified', 'converted'] as const;
const ACTIVE_USER = ['locked', 'left', 'expired'];
const NOT_HUMAN = ['agent', 'workflow'];

// ---------- Cấu hình bán hàng theo cửa hàng (Q1, Q3, Q4) ----------

const WebForm = z.object({
  id: z.string().min(6).max(40),
  name: z.string().trim().min(2).max(80),
  /** Nguồn ghi vào lead, ví dụ "website", "landing_tet" */
  source: z.string().trim().min(1).max(30).default('web_form'),
  token: z.string().min(16).max(80),
  active: z.boolean().default(true),
});
export const SalesSettings = z.object({
  /** Q1: bật tắt theo cửa hàng; sau này gắn bộ mặc định theo ngành nghề */
  features: z.object({
    deals: z.boolean().default(true),
    quickOrder: z.boolean().default(true),
    webForms: z.boolean().default(true),
  }).prefault({}),
  /** Q4: luồng liên hệ đầu linh hoạt */
  firstContact: z.object({
    enabled: z.boolean().default(true),
    minutes: z.number().int().min(1).max(10_080).default(15),
    businessHoursOnly: z.boolean().default(true),
    remindOwner: z.boolean().default(true),
    remindLeader: z.boolean().default(true),
    remindManagers: z.boolean().default(false),
    reassign: z.boolean().default(true),
    /** Tính từ lúc giao; mặc định gấp đôi hạn liên hệ đầu */
    reassignAfterMinutes: z.number().int().min(1).max(20_160).default(30),
  }).prefault({}),
  /** Q3: chấm điểm theo quy tắc, cửa hàng sửa trọng số */
  scoring: z.object({
    hot: z.number().int().min(1).max(100).default(70),
    warm: z.number().int().min(0).max(99).default(40),
    sources: z.record(z.string(), z.number().int().min(0).max(50)).default({
      referral: 25, web_form: 20, phone: 20, zalo: 15, messenger: 15, instagram: 15, whatsapp: 15, telegram: 15, webchat: 15, store: 15, manual: 10, email: 10, api: 10, import: 5, workflow: 5,
    }),
    phone: z.number().int().min(0).max(50).default(15),
    email: z.number().int().min(0).max(50).default(5),
    need: z.number().int().min(0).max(50).default(15),
    valueHighVnd: z.number().int().min(0).default(10_000_000),
    valueHigh: z.number().int().min(0).max(50).default(20),
    valueMidVnd: z.number().int().min(0).default(2_000_000),
    valueMid: z.number().int().min(0).max(50).default(10),
    repeatEach: z.number().int().min(0).max(50).default(10),
    repeatMax: z.number().int().min(0).max(50).default(20),
    engaged: z.number().int().min(0).max(50).default(15),
  }).prefault({}),
  /** Cơ hội: chiết khấu tối đa (%) nhân viên được nhập; người có quyền cài đặt không bị giới hạn (L01) */
  deals: z.object({
    maxDiscountPct: z.number().min(0).max(100).default(20),
  }).prefault({}),
  /** Q2: lead không phù hợp đóng trong N ngày thì mở lại thay vì tạo mới */
  reopenWithinDays: z.number().int().min(0).max(365).default(30),
  forms: z.array(WebForm).max(20).default([]),
}).refine((s) => s.scoring.warm < s.scoring.hot, { message: 'Mức "Ấm" phải thấp hơn mức "Nóng"', path: ['scoring', 'warm'] });
export type SalesSettings = z.infer<typeof SalesSettings>;

export async function getSalesSettings(tx: Tx): Promise<SalesSettings> {
  const t = await tx.selectFrom('tenants').select('sales_settings').executeTakeFirst();
  const r = SalesSettings.safeParse(t?.sales_settings ?? {});
  return r.success ? r.data : SalesSettings.parse({});
}

/** Sửa cấu hình (gửi phần muốn đổi). Form web giữ khóa cũ; form mới được tạo khóa. */
export const SalesSettingsPatch = z.object({
  // Chỉ phần muốn đổi; sau khi gộp với cấu hình hiện tại sẽ kiểm tra lại toàn bộ bằng SalesSettings
  features: z.record(z.string(), z.boolean()).optional(),
  firstContact: z.record(z.string(), z.union([z.boolean(), z.number()])).optional(),
  scoring: z.record(z.string(), z.union([z.number(), z.record(z.string(), z.number())])).optional(),
  deals: z.record(z.string(), z.number()).optional(),
  reopenWithinDays: z.number().int().min(0).max(365).optional(),
  forms: z.array(z.object({ id: z.string().max(40).optional(), name: z.string().trim().min(2).max(80), source: z.string().trim().min(1).max(30).default('web_form'), active: z.boolean().default(true) })).max(20).optional(),
});
export async function updateSalesSettings(tx: Tx, tenantId: string, patch: z.infer<typeof SalesSettingsPatch>, actor: Actor) {
  const cur = await getSalesSettings(tx);
  const forms = patch.forms?.map((f) => {
    const old = f.id ? cur.forms.find((x) => x.id === f.id) : undefined;
    return { id: old?.id ?? `f_${randomBytes(6).toString('hex')}`, name: f.name, source: f.source, active: f.active, token: old?.token ?? randomBytes(18).toString('base64url') };
  });
  const next = SalesSettings.parse({
    ...cur,
    features: { ...cur.features, ...patch.features },
    firstContact: { ...cur.firstContact, ...patch.firstContact },
    scoring: { ...cur.scoring, ...patch.scoring },
    deals: { ...cur.deals, ...patch.deals },
    reopenWithinDays: patch.reopenWithinDays ?? cur.reopenWithinDays,
    forms: forms ?? cur.forms,
  });
  await tx.updateTable('tenants').set({ sales_settings: json(next), updated_at: new Date() }).where('id', '=', tenantId).execute();
  await audit(tx, tenantId, actor, 'sales.settings_update', 'tenants', tenantId, { ...cur, forms: cur.forms.map((f) => f.name) }, { ...next, forms: next.forms.map((f) => f.name) });
  return next;
}

// ---------- Chấm điểm (LP-04, Q3) ----------

/** Tên nguồn hiển thị trong lý do chấm điểm. */
export const SOURCE_LABEL: Record<string, string> = {
  manual: 'nhập tay', referral: 'giới thiệu', web_form: 'form web', phone: 'điện thoại', zalo: 'Zalo', messenger: 'Messenger', instagram: 'Instagram', whatsapp: 'WhatsApp', telegram: 'Telegram', webchat: 'chat web',
  store: 'tại cửa hàng', email: 'email', import: 'nhập file', api: 'API', workflow: 'tự động hóa',
};
export type ScorePart = { label: string; points: number };
export type Temperature = 'hot' | 'warm' | 'cold';
export const temperatureOf = (score: number | null, s: SalesSettings['scoring']): Temperature => score == null ? 'cold' : score >= s.hot ? 'hot' : score >= s.warm ? 'warm' : 'cold';

/** Điểm theo quy tắc từ dữ liệu trong DB (không tin client), cộng điểm agent A2 (tối đa ±20). */
export async function computeLeadScore(tx: Tx, leadId: string, s: SalesSettings['scoring']) {
  const l = await tx.selectFrom('leads as l').innerJoin('contacts as c', 'c.id', 'l.contact_id')
    .select(['l.source', 'l.need', 'l.estimated_value_vnd', 'l.inquiry_count', 'l.ai_score_delta', 'l.ai_score_reason', 'c.phone', 'c.email', 'c.id as contact_id'])
    .where('l.id', '=', leadId).executeTakeFirstOrThrow();
  const parts: ScorePart[] = [];
  const add = (label: string, points: number) => { if (points) parts.push({ label, points }); };
  add(`Nguồn ${SOURCE_LABEL[l.source] ?? l.source}`, s.sources[l.source] ?? 5);
  if (l.phone) add('Có số điện thoại', s.phone);
  if (l.email) add('Có email', s.email);
  if (l.need && l.need.trim().length >= 5) add('Đã nêu nhu cầu', s.need);
  const value = Number(l.estimated_value_vnd ?? 0);
  if (value >= s.valueHighVnd && s.valueHighVnd > 0) add('Giá trị dự kiến cao', s.valueHigh);
  else if (value >= s.valueMidVnd && s.valueMidVnd > 0) add('Giá trị dự kiến vừa', s.valueMid);
  if (l.inquiry_count > 1) add(`Hỏi ${l.inquiry_count} lần`, Math.min(s.repeatMax, (l.inquiry_count - 1) * s.repeatEach));
  const recent = await tx.selectFrom('messages as m').innerJoin('conversations as cv', 'cv.id', 'm.conversation_id').select('m.id')
    .where('cv.contact_id', '=', l.contact_id).where('m.direction', '=', 'in').where('m.created_at', '>', new Date(Date.now() - 7 * 86_400_000)).limit(1).executeTakeFirst();
  if (recent) add('Khách nhắn trong 7 ngày qua', s.engaged);
  if (l.ai_score_delta) add(l.ai_score_reason ? `AI: ${l.ai_score_reason}` : 'Nhận xét của AI', Math.max(-20, Math.min(20, l.ai_score_delta)));
  const score = Math.max(0, Math.min(100, parts.reduce((a, p) => a + p.points, 0)));
  const reason = [...parts].sort((a, b) => b.points - a.points).slice(0, 3).map((p) => p.label).join(', ');
  return { score, parts, reason };
}
export async function rescore(tx: Tx, leadId: string, s: SalesSettings) {
  const r = await computeLeadScore(tx, leadId, s.scoring);
  await tx.updateTable('leads').set({ score: r.score, score_reason: r.reason, score_breakdown: json(r.parts) }).where('id', '=', leadId).execute();
  return r;
}

// ---------- Giao lead (LP-05, Q4) ----------

const humans = (tx: Tx) => tx.selectFrom('users').select('id').where('status', 'not in', ACTIVE_USER).where('role', 'not in', NOT_HUMAN);

async function isActiveHuman(tx: Tx, id: string | null | undefined) {
  return !!id && !!(await humans(tx).where('id', '=', id).executeTakeFirst());
}

type Rule = { id: string; mode: 'round_robin' | 'least_loaded' | 'user'; team_id: string | null; user_id: string | null; last_user_id: string | null };
/** Chọn người theo một quy tắc; bỏ qua người trong `exclude` (người vừa bị giao lại). */
async function pickByRule(tx: Tx, rule: Rule, exclude: string[]): Promise<string | null> {
  if (rule.mode === 'user') return rule.user_id && !exclude.includes(rule.user_id) && (await isActiveHuman(tx, rule.user_id)) ? rule.user_id : null;
  if (!rule.team_id) return null;
  const members = (await humans(tx).where('team_id', '=', rule.team_id).orderBy('id').execute()).map((m) => m.id).filter((id) => !exclude.includes(id));
  if (!members.length) return null;
  let pick: string;
  if (rule.mode === 'least_loaded') {
    const loads = await tx.selectFrom('leads').select(['owner_id', (eb) => eb.fn.countAll<string>().as('n')])
      .where('status', 'in', [...OPEN]).where('owner_id', 'in', members).groupBy('owner_id').execute();
    const n = new Map(loads.map((x) => [x.owner_id, Number(x.n)]));
    pick = [...members].sort((a, b) => (n.get(a) ?? 0) - (n.get(b) ?? 0))[0]!;
  } else {
    const i = members.indexOf(rule.last_user_id ?? '');
    pick = members[(i + 1) % members.length]!;
  }
  await tx.updateTable('lead_assignment_rules').set({ last_user_id: pick }).where('id', '=', rule.id).execute();
  return pick;
}

/** Quy tắc đầu tiên khớp (nguồn, chi nhánh, điểm tối thiểu) cho ra người nhận. */
async function pickOwner(tx: Tx, lead: { source: string; branch_id: string | null; score: number | null }, exclude: string[]) {
  const rules = await tx.selectFrom('lead_assignment_rules').selectAll().where('active', '=', true).orderBy('position').orderBy('created_at').forUpdate().execute();
  for (const r of rules) {
    if (r.sources.length && !r.sources.includes(lead.source)) continue;
    if (r.branch_id && r.branch_id !== lead.branch_id) continue;
    if (r.min_score != null && (lead.score ?? 0) < r.min_score) continue;
    const uid = await pickByRule(tx, r, exclude);
    if (uid) return { userId: uid, ruleId: r.id };
  }
  return null;
}

async function firstContactDue(tx: Tx, s: SalesSettings, from = new Date()) {
  if (!s.firstContact.enabled) return null;
  return s.firstContact.businessHoursOnly ? addBusinessMinutes(from, s.firstContact.minutes, await businessHours(tx)) : new Date(from.getTime() + s.firstContact.minutes * 60_000);
}

async function setOwner(tx: Tx, tenantId: string, leadId: string, ownerId: string | null, ruleId: string | null, s: SalesSettings, actor: Actor, why: string) {
  const lead = await tx.selectFrom('leads').selectAll().where('id', '=', leadId).executeTakeFirstOrThrow();
  const due = ownerId && lead.status === 'new' && !lead.first_contacted_at ? await firstContactDue(tx, s) : lead.first_contact_due_at;
  await tx.updateTable('leads').set({
    owner_id: ownerId, assignment_rule_id: ruleId, assigned_at: ownerId ? new Date() : null, first_contact_due_at: due ?? null, sla_reminded_at: null, updated_at: new Date(),
  }).where('id', '=', leadId).execute();
  if (!ownerId) return;
  // Khách chưa có người phụ trách thì nhận luôn người của lead (để sale thấy khách trong phạm vi của mình)
  await tx.updateTable('contacts').set({ owner_id: ownerId }).where('id', '=', lead.contact_id).where('owner_id', 'is', null).execute();
  const c = await tx.selectFrom('contacts').select('full_name').where('id', '=', lead.contact_id).executeTakeFirst();
  await notifyUsers(tx, tenantId, [ownerId], {
    title: `Bạn được giao lead ${c?.full_name ?? ''}`.trim(), body: due ? `${why}. Cần liên hệ trước ${fmtTime(due)}` : why, link: `/sales/leads?open=${leadId}`,
  });
  await addTimeline(tx, tenantId, lead.contact_id, 'lead.assigned', `Lead giao cho ${await userName(tx, ownerId)} (${why})`, actor, leadId);
  await enqueue(tx, Topics.LeadUpdated, createEvent({ type: Topics.LeadUpdated, tenantId, actor, data: { leadId, contactId: lead.contact_id, change: 'assigned', ownerId } }));
}

const fmtTime = (d: Date) => new Date(d.getTime() + 7 * 3_600_000).toISOString().slice(11, 16) + ' ngày ' + new Date(d.getTime() + 7 * 3_600_000).toISOString().slice(0, 10).split('-').reverse().join('/');
async function userName(tx: Tx, id: string) {
  return (await tx.selectFrom('users').select('full_name').where('id', '=', id).executeTakeFirst())?.full_name ?? 'nhân viên';
}

/** Tự giao: người được chỉ định → người phụ trách khách → quy tắc giao lead. */
async function autoAssign(tx: Tx, tenantId: string, leadId: string, s: SalesSettings, actor: Actor, preferred?: string | null) {
  const lead = await tx.selectFrom('leads as l').innerJoin('contacts as c', 'c.id', 'l.contact_id')
    .select(['l.source', 'l.branch_id', 'l.score', 'c.owner_id as contact_owner']).where('l.id', '=', leadId).executeTakeFirstOrThrow();
  if (preferred && await isActiveHuman(tx, preferred)) return setOwner(tx, tenantId, leadId, preferred, null, s, actor, 'chỉ định khi tạo');
  if (await isActiveHuman(tx, lead.contact_owner)) return setOwner(tx, tenantId, leadId, lead.contact_owner, null, s, actor, 'người đang phụ trách khách');
  const p = await pickOwner(tx, lead, []);
  if (p) return setOwner(tx, tenantId, leadId, p.userId, p.ruleId, s, actor, 'theo quy tắc giao lead');
  // Không quy tắc nào khớp: báo quản lý và chủ để giao tay
  const mgr = await usersWithRole(tx, 'manager');
  await notifyUsers(tx, tenantId, mgr.length ? mgr : await usersWithRole(tx, 'owner'), { title: 'Có lead mới chưa có người nhận', body: 'Chưa có quy tắc giao lead phù hợp', link: `/sales/leads?open=${leadId}` });
}

// ---------- Ghi nhận lead (LP-01, LP-02) ----------

export const CaptureLeadInput = z.object({
  contactId: z.string().uuid(),
  source: z.string().trim().min(1).max(30),
  need: z.string().trim().max(2000).optional(),
  estimatedValueVnd: z.number().int().nonnegative().max(1e15).optional(),
  ownerId: z.string().uuid().optional(),
  /** Trường tùy chỉnh của lead (ngân sách, khu vực, số phòng ngủ...) */
  custom: z.record(z.string(), z.unknown()).optional(),
});
/** Giữ tên cũ cho API và bước workflow. */
export const CreateLeadInput = CaptureLeadInput;

export type CaptureResult = { lead: Record<string, any>; merged: 'new' | 'open' | 'reopened' };

/**
 * Ghi nhận lời hỏi của khách thành lead (Q2): khách đang có lead mở thì gộp vào; lead "không phù hợp" đóng trong
 * N ngày thì mở lại; còn lại tạo lead mới, chấm điểm và tự giao.
 */
export async function captureLead(tx: Tx, tenantId: string, input: z.infer<typeof CaptureLeadInput>, actor: Actor, opts: { branchId?: string | null; access?: DataAccess } = {}): Promise<CaptureResult> {
  // Khóa hồ sơ khách để hai lời hỏi cùng lúc không tạo hai lead
  const contact = await tx.selectFrom('contacts').select(['id', 'full_name', 'branch_id']).where('id', '=', input.contactId).where('deleted_at', 'is', null).forUpdate().executeTakeFirst();
  if (!contact) throw notFound('khách hàng');
  const s = await getSalesSettings(tx);
  const now = new Date();

  const open = await tx.selectFrom('leads').selectAll().where('contact_id', '=', contact.id).where('status', 'in', [...OPEN]).orderBy('created_at', 'desc').executeTakeFirst();
  // Khách hỏi lại: chỉ điền thêm trường đang trống, không ghi đè thông tin sale đã nhập
  const merge = async (cur: unknown) => {
    if (!input.custom) return undefined;
    const c = (cur ?? {}) as Record<string, unknown>;
    const add = Object.fromEntries(Object.entries(input.custom).filter(([k]) => c[k] === undefined || c[k] === null || c[k] === ''));
    return json(await resolveCustom(tx, 'lead', add, c, { access: opts.access, trusted: trustedWrite(actor, opts.access) }));
  };
  if (open) {
    const custom = await merge(open.custom);
    const lead = await tx.updateTable('leads').set({
      ...(custom ? { custom } : {}),
      inquiry_count: open.inquiry_count + 1, last_inquiry_at: now, updated_at: now,
      need: mergeNeed(open.need, input.need), estimated_value_vnd: input.estimatedValueVnd != null ? String(input.estimatedValueVnd) : open.estimated_value_vnd,
    }).where('id', '=', open.id).returningAll().executeTakeFirstOrThrow();
    await rescore(tx, open.id, s);
    await addTimeline(tx, tenantId, contact.id, 'lead.inquiry', `Khách hỏi lại qua ${input.source} (lần ${lead.inquiry_count})`, actor, open.id);
    if (open.owner_id) await notifyUsers(tx, tenantId, [open.owner_id], { title: `${contact.full_name} vừa hỏi lại`, body: input.need ?? `Qua ${input.source}`, link: `/sales/leads?open=${open.id}` });
    return { lead: await leadRow(tx, open.id), merged: 'open' };
  }

  const since = new Date(now.getTime() - s.reopenWithinDays * 86_400_000);
  const recent = s.reopenWithinDays > 0 ? await tx.selectFrom('leads').selectAll().where('contact_id', '=', contact.id).where('status', '=', 'disqualified')
    .where('closed_at', '>=', since).orderBy('closed_at', 'desc').executeTakeFirst() : undefined;
  if (recent) {
    const custom = await merge(recent.custom);
    await tx.updateTable('leads').set({
      ...(custom ? { custom } : {}),
      status: 'new', closed_at: null, disqualify_reason_id: null, disqualify_note: null, first_contacted_at: null, sla_reassigned_at: null,
      inquiry_count: recent.inquiry_count + 1, last_inquiry_at: now, need: mergeNeed(recent.need, input.need), updated_at: now,
    }).where('id', '=', recent.id).execute();
    await rescore(tx, recent.id, s);
    await addTimeline(tx, tenantId, contact.id, 'lead.reopened', `Mở lại lead: khách hỏi lại qua ${input.source}`, actor, recent.id);
    await autoAssign(tx, tenantId, recent.id, s, actor, input.ownerId ?? recent.owner_id);
    await enqueue(tx, Topics.LeadUpdated, createEvent({ type: Topics.LeadUpdated, tenantId, actor, data: { leadId: recent.id, contactId: contact.id, change: 'status', status: 'new' } }));
    return { lead: await leadRow(tx, recent.id), merged: 'reopened' };
  }

  const id = newId();
  const custom = await resolveCustom(tx, 'lead', input.custom, {}, { creating: true, checkRequired: !!opts.access && actor.type === 'user', access: opts.access, trusted: trustedWrite(actor, opts.access) });
  await tx.insertInto('leads').values({
    tenant_id: tenantId, id, contact_id: contact.id, source: input.source, owner_id: null, score: null, score_reason: null, custom: json(custom),
    need: input.need || null, estimated_value_vnd: input.estimatedValueVnd != null ? String(input.estimatedValueVnd) : null,
    branch_id: opts.branchId ?? contact.branch_id ?? null, last_inquiry_at: now,
  }).execute();
  await rescore(tx, id, s);
  await addTimeline(tx, tenantId, contact.id, 'lead.created', `Lead mới từ ${input.source}`, actor, id);
  await autoAssign(tx, tenantId, id, s, actor, input.ownerId);
  await enqueue(tx, Topics.LeadCreated, createEvent({ type: Topics.LeadCreated, tenantId, actor, data: { leadId: id, contactId: contact.id, source: input.source } }));
  if (actor.type === 'user') await audit(tx, tenantId, actor, 'lead.create', 'leads', id, null, { contactId: contact.id, source: input.source });
  return { lead: await leadRow(tx, id), merged: 'new' };
}

/** Tạo lead (API cũ, bước workflow): trả về bản ghi lead. */
export async function createLead(tx: Tx, tenantId: string, input: z.infer<typeof CaptureLeadInput>, actor: Actor, access?: DataAccess) {
  return (await captureLead(tx, tenantId, input, actor, { access })).lead;
}

function mergeNeed(old: string | null, add?: string) {
  if (!add) return old;
  if (!old) return add;
  if (old.includes(add)) return old;
  return `${old}\n${add}`.slice(-2000);
}
const leadRow = (tx: Tx, id: string) => tx.selectFrom('leads').selectAll().where('id', '=', id).executeTakeFirstOrThrow();

// ---------- Phạm vi dữ liệu (L02) ----------

/** Sale thấy lead mình phụ trách hoặc lead của khách trong phạm vi của mình. */
export function leadScope(a: DataAccess | undefined) {
  return (eb: any) => {
    if (!a || a.scope === 'all') return eb.lit(true);
    const own = a.scope === 'branch' && a.branchId ? eb('leads.branch_id', '=', a.branchId)
      : a.scope === 'team' && a.teamId ? eb('leads.owner_id', 'in', eb.selectFrom('users').select('users.id').where('users.team_id', '=', a.teamId))
        : eb('leads.owner_id', '=', a.userId);
    return eb.or([own, contactScope(a)(eb)]);
  };
}
async function scopedLead(tx: Tx, id: string, access?: DataAccess, lock = false) {
  let q = tx.selectFrom('leads').innerJoin('contacts', 'contacts.id', 'leads.contact_id').selectAll('leads').where('leads.id', '=', id).where(leadScope(access));
  if (lock) q = q.forUpdate();
  const l = await q.executeTakeFirst();
  if (!l) throw notFound('lead');
  return l;
}

// ---------- Danh sách, chi tiết ----------

export const LeadFilter = z.object({
  status: z.enum([...LEAD_STATUS, 'open']).optional(),
  source: z.string().max(60).optional(),
  /** me = của tôi, none = chưa giao, hoặc id người */
  owner: z.string().max(40).optional(),
  temperature: z.enum(['hot', 'warm', 'cold']).optional(),
  overdue: z.enum(['true']).optional(),
  /** Lọc theo trường tùy chỉnh (JSON), ví dụ {"khu_vuc":["Thủ Đức"],"ngan_sach":{"max":4}} */
  cf: CustomFilter,
});
export async function listLeads(tx: Tx, query: ListQuery, f: z.infer<typeof LeadFilter>, access?: DataAccess): Promise<Page<Record<string, unknown>>> {
  const s = await getSalesSettings(tx);
  let qb = tx.selectFrom('leads').innerJoin('contacts', 'contacts.id', 'leads.contact_id').leftJoin('users as o', 'o.id', 'leads.owner_id').where(leadScope(access))
    .select(['leads.id', 'leads.source', 'leads.status', 'leads.score', 'leads.score_reason', 'leads.need', 'leads.estimated_value_vnd', 'leads.inquiry_count', 'leads.last_inquiry_at',
      'leads.first_contact_due_at', 'leads.first_contacted_at', 'leads.owner_id', 'o.full_name as owner_name', 'leads.created_at', 'leads.updated_at',
      'contacts.full_name', 'contacts.phone', 'contacts.id as contact_id', 'leads.custom']);
  if (f.status === 'open') qb = qb.where('leads.status', 'in', [...OPEN]);
  else if (f.status) qb = qb.where('leads.status', '=', f.status);
  if (f.source) qb = qb.where('leads.source', '=', f.source);
  if (f.owner === 'none') qb = qb.where('leads.owner_id', 'is', null);
  else if (f.owner === 'me' && access) qb = qb.where('leads.owner_id', '=', access.userId);
  else if (f.owner && /^[0-9a-f-]{36}$/i.test(f.owner)) qb = qb.where('leads.owner_id', '=', f.owner);
  if (f.temperature === 'hot') qb = qb.where('leads.score', '>=', s.scoring.hot);
  if (f.temperature === 'warm') qb = qb.where('leads.score', '>=', s.scoring.warm).where('leads.score', '<', s.scoring.hot);
  if (f.temperature === 'cold') qb = qb.where((eb) => eb.or([eb('leads.score', '<', s.scoring.warm), eb('leads.score', 'is', null)]));
  if (f.overdue) qb = qb.where('leads.status', '=', 'new').where('leads.first_contacted_at', 'is', null).where('leads.first_contact_due_at', '<', new Date());
  if (f.cf) qb = qb.where(customWhere('leads', await checkCustomFilter(tx, 'lead', f.cf, access)));
  if (query.q) qb = qb.where(contactSearch(query.q));
  const redact = await customRedactor(tx, 'lead', access);
  const page = await paginate(qb, query, {
    created_at: 'leads.created_at', score: 'leads.score', full_name: 'contacts.full_name', last_inquiry_at: 'leads.last_inquiry_at', first_contact_due_at: 'leads.first_contact_due_at',
  }, { defaultSort: 'created_at:desc', tiebreak: 'leads.id' });
  return { ...page, items: page.items.map((r: any) => ({ ...redact(r), temperature: temperatureOf(r.score, s.scoring) })) };
}

export async function getLead(tx: Tx, id: string, access?: DataAccess) {
  const l = await scopedLead(tx, id, access);
  const s = await getSalesSettings(tx);
  const [contact, owner, reason, rule, history] = await Promise.all([
    tx.selectFrom('contacts').select(['id', 'full_name', 'phone', 'email', 'owner_id', 'tags']).where('id', '=', l.contact_id).executeTakeFirst(),
    l.owner_id ? tx.selectFrom('users').select(['id', 'full_name']).where('id', '=', l.owner_id).executeTakeFirst() : undefined,
    l.disqualify_reason_id ? tx.selectFrom('sales_reasons').select(['id', 'label']).where('id', '=', l.disqualify_reason_id).executeTakeFirst() : undefined,
    l.assignment_rule_id ? tx.selectFrom('lead_assignment_rules').select(['id', 'name']).where('id', '=', l.assignment_rule_id).executeTakeFirst() : undefined,
    tx.selectFrom('timeline_events').select(['id', 'kind', 'summary', 'actor_type', 'occurred_at']).where('contact_id', '=', l.contact_id).where('ref_id', '=', id).orderBy('occurred_at', 'desc').limit(50).execute(),
  ]);
  return {
    ...(await customRedactor(tx, 'lead', access))(l), temperature: temperatureOf(l.score, s.scoring), contact, owner: owner ?? null, disqualify_reason: reason ?? null, rule: rule ?? null, history,
    features: s.features,
  };
}

// ---------- Thao tác trên lead (LP-03, LP-06) ----------

export const UpdateLeadInput = z.object({
  need: z.string().trim().max(2000).nullish(),
  estimatedValueVnd: z.number().int().nonnegative().max(1e15).nullish(),
  source: z.string().trim().min(1).max(30).optional(),
  custom: z.record(z.string(), z.unknown()).optional(),
});
export async function updateLead(tx: Tx, tenantId: string, id: string, input: z.infer<typeof UpdateLeadInput>, actor: Actor, access?: DataAccess) {
  const l = await scopedLead(tx, id, access, true);
  const set: Record<string, unknown> = { updated_at: new Date() };
  if (input.need !== undefined) set.need = input.need || null;
  if (input.estimatedValueVnd !== undefined) set.estimated_value_vnd = input.estimatedValueVnd == null ? null : String(input.estimatedValueVnd);
  if (input.source) set.source = input.source;
  if (input.custom !== undefined) set.custom = json(await resolveCustom(tx, 'lead', input.custom, (l.custom ?? {}) as Record<string, unknown>, { access, recordId: id, trusted: trustedWrite(actor, access) }));
  await tx.updateTable('leads').set(set).where('id', '=', id).execute();
  await rescore(tx, id, await getSalesSettings(tx));
  await audit(tx, tenantId, actor, 'lead.update', 'leads', id, { need: l.need, estimated_value_vnd: l.estimated_value_vnd, source: l.source, custom: l.custom }, set);
  return getLead(tx, id, access);
}

/** Ghi nhận đã liên hệ khách lần đầu: dừng đếm hạn, lead sang "Đang liên hệ". */
export async function markLeadContacted(tx: Tx, tenantId: string, id: string, note: string | undefined, actor: Actor, access?: DataAccess) {
  const l = await scopedLead(tx, id, access, true);
  if (!OPEN.includes(l.status as any)) throw invalid('Lead đã đóng');
  await tx.updateTable('leads').set({ first_contacted_at: l.first_contacted_at ?? new Date(), status: l.status === 'new' ? 'working' : l.status, updated_at: new Date() }).where('id', '=', id).execute();
  await addTimeline(tx, tenantId, l.contact_id, 'lead.contacted', note ? `Đã liên hệ: ${note}` : 'Đã liên hệ khách', actor, id);
  if (l.status === 'new') await enqueue(tx, Topics.LeadUpdated, createEvent({ type: Topics.LeadUpdated, tenantId, actor, data: { leadId: id, contactId: l.contact_id, change: 'status', status: 'working' } }));
  return getLead(tx, id, access);
}

export const LeadStatusInput = z.object({
  status: z.enum(['working', 'qualified', 'disqualified', 'new']),
  reasonId: z.string().uuid().optional(),
  note: z.string().trim().max(1000).optional(),
});
const STATUS_LABEL: Record<string, string> = { new: 'Mới', working: 'Đang liên hệ', qualified: 'Đủ điều kiện', disqualified: 'Không phù hợp', converted: 'Đã chuyển' };

/** Đổi trạng thái (LP-03). Không phù hợp: bắt chọn lý do (L03). "new" từ không phù hợp = mở lại. */
export async function setLeadStatus(tx: Tx, tenantId: string, id: string, input: z.infer<typeof LeadStatusInput>, actor: Actor, access?: DataAccess) {
  const l = await scopedLead(tx, id, access, true);
  if (l.status === 'converted') throw invalid('Lead đã chuyển thành cơ hội hoặc đơn, không đổi trạng thái được');
  if (l.status === input.status) return getLead(tx, id, access);
  if (input.status === 'new' && l.status !== 'disqualified') throw invalid('Chỉ mở lại được lead đã đánh dấu không phù hợp');
  if (l.status === 'disqualified' && input.status !== 'new') throw invalid('Lead đã đóng, hãy mở lại trước');
  if (actor.type !== 'system') await assertStageFields(tx, 'lead', l.custom, input.status);
  const set: Record<string, unknown> = { status: input.status, updated_at: new Date() };
  if (input.status === 'disqualified') {
    if (!input.reasonId) throw invalid('Chọn lý do lead không phù hợp');
    const r = await tx.selectFrom('sales_reasons').selectAll().where('id', '=', input.reasonId).where('kind', '=', 'lead_disqualified').where('active', '=', true).executeTakeFirst();
    if (!r) throw invalid('Lý do không hợp lệ');
    if (r.needs_note && !input.note) throw invalid(`Lý do "${r.label}" cần ghi chú thêm`);
    Object.assign(set, { disqualify_reason_id: r.id, disqualify_note: input.note ?? null, closed_at: new Date() });
  }
  if (input.status === 'working' || input.status === 'qualified') set.first_contacted_at = l.first_contacted_at ?? new Date();
  if (input.status === 'new') {
    const s = await getSalesSettings(tx);
    Object.assign(set, { closed_at: null, disqualify_reason_id: null, disqualify_note: null, first_contacted_at: null, sla_reassigned_at: null, sla_reminded_at: null, first_contact_due_at: l.owner_id ? await firstContactDue(tx, s) : null });
  }
  await tx.updateTable('leads').set(set).where('id', '=', id).execute();
  await addTimeline(tx, tenantId, l.contact_id, 'lead.status', `Lead: ${STATUS_LABEL[l.status]} → ${STATUS_LABEL[input.status]}${input.note ? ` (${input.note})` : ''}`, actor, id);
  await audit(tx, tenantId, actor, 'lead.status', 'leads', id, { status: l.status }, { status: input.status, reasonId: input.reasonId ?? null, note: input.note ?? null });
  await enqueue(tx, Topics.LeadUpdated, createEvent({ type: Topics.LeadUpdated, tenantId, actor, data: { leadId: id, contactId: l.contact_id, change: 'status', status: input.status } }));
  return getLead(tx, id, access);
}

export const AssignLeadInput = z.object({ ownerId: z.string().uuid().nullable() });
/** Giao lại bằng tay. */
export async function assignLead(tx: Tx, tenantId: string, id: string, input: z.infer<typeof AssignLeadInput>, actor: Actor, access?: DataAccess) {
  const l = await scopedLead(tx, id, access, true);
  if (!OPEN.includes(l.status as any)) throw invalid('Lead đã đóng');
  if (input.ownerId && !(await isActiveHuman(tx, input.ownerId))) throw invalid('Người nhận không còn hoạt động');
  if (input.ownerId === l.owner_id) return getLead(tx, id, access);
  await setOwner(tx, tenantId, id, input.ownerId, null, await getSalesSettings(tx), actor, 'giao tay');
  await audit(tx, tenantId, actor, 'lead.assign', 'leads', id, { owner_id: l.owner_id }, { owner_id: input.ownerId });
  return getLead(tx, id, access);
}

export const ConvertLeadInput = z.object({
  pipelineId: z.string().uuid().optional(),
  title: z.string().trim().min(1).max(200).optional(),
  amountVnd: z.number().int().nonnegative().max(1e15).optional(),
});
/** LP-06: chuyển lead thành cơ hội (khi cửa hàng bật bước cơ hội). */
export async function convertLeadToDeal(tx: Tx, tenantId: string, id: string, input: z.infer<typeof ConvertLeadInput>, actor: Actor, access?: DataAccess) {
  const s = await getSalesSettings(tx);
  if (!s.features.deals) throw invalid('Cửa hàng đang tắt bước cơ hội; hãy tạo đơn ngay từ lead');
  const l = await scopedLead(tx, id, access, true);
  if (!OPEN.includes(l.status as any)) throw invalid('Lead đã đóng');
  const pipelineId = input.pipelineId ?? (await tx.selectFrom('pipelines').select('id').where('active', '=', true).orderBy('position').orderBy('created_at').executeTakeFirst())?.id;
  if (!pipelineId) throw invalid('Cửa hàng chưa có pipeline');
  if (actor.type !== 'system') await assertStageFields(tx, 'lead', l.custom, 'converted');
  const contact = await tx.selectFrom('contacts').select('full_name').where('id', '=', l.contact_id).executeTakeFirstOrThrow();
  const deal = await createDeal(tx, tenantId, {
    title: input.title ?? `${contact.full_name}${l.need ? `: ${l.need.split('\n')[0]!.slice(0, 80)}` : ''}`,
    contactId: l.contact_id, pipelineId, amountVnd: input.amountVnd ?? Number(l.estimated_value_vnd ?? 0),
  }, actor, { ownerId: l.owner_id, leadId: l.id, branchId: l.branch_id, note: l.need, carryFrom: { entity: 'lead', custom: l.custom } });
  await closeAsConverted(tx, tenantId, l, { converted_deal_id: deal.id }, actor, `Chuyển lead thành cơ hội "${deal.title}"`);
  return { lead: await getLead(tx, id, access), deal };
}

/** Q1: tạo đơn ngay từ lead (shop bán lẻ chốt trong chat). Giá lấy từ danh mục. */
export async function quickOrderFromLead(tx: Tx, tenantId: string, id: string, input: { items: z.infer<typeof CreateOrderInput>['items'] }, actor: Actor, opts: { access?: DataAccess; branchId?: string | null } = {}) {
  const s = await getSalesSettings(tx);
  if (!s.features.quickOrder) throw invalid('Cửa hàng đang tắt tạo đơn ngay từ lead');
  const l = await scopedLead(tx, id, opts.access, true);
  if (!OPEN.includes(l.status as any)) throw invalid('Lead đã đóng');
  if (actor.type !== 'system') await assertStageFields(tx, 'lead', l.custom, 'converted');
  const order = await createOrder(tx, tenantId, { contactId: l.contact_id, items: input.items }, actor, { branchId: opts.branchId ?? l.branch_id, source: 'lead', leadId: l.id, access: opts.access, carryFrom: { entity: 'lead', custom: l.custom } });
  await closeAsConverted(tx, tenantId, l, { converted_order_id: order.id }, actor, `Tạo đơn ${order.code} từ lead`);
  return { lead: await getLead(tx, id, opts.access), order };
}

async function closeAsConverted(tx: Tx, tenantId: string, l: { id: string; contact_id: string; status: string; first_contacted_at: Date | null }, set: Record<string, unknown>, actor: Actor, summary: string) {
  const now = new Date();
  await tx.updateTable('leads').set({ ...set, status: 'converted', closed_at: now, first_contacted_at: l.first_contacted_at ?? now, updated_at: now }).where('id', '=', l.id).execute();
  await addTimeline(tx, tenantId, l.contact_id, 'lead.converted', summary, actor, l.id);
  await audit(tx, tenantId, actor, 'lead.convert', 'leads', l.id, { status: l.status }, { status: 'converted', ...set });
  await enqueue(tx, Topics.LeadUpdated, createEvent({ type: Topics.LeadUpdated, tenantId, actor, data: { leadId: l.id, contactId: l.contact_id, change: 'status', status: 'converted' } }));
}

// ---------- Hạn liên hệ đầu (Q4): nhắc rồi giao lại ----------

const SYSTEM: Actor = { type: 'system', id: 'lead-sla' } as Actor;

/** Quét lead quá hạn liên hệ đầu của một cửa hàng (chạy trong withSystem/tenant tx của bộ lập lịch). */
export async function sweepLeadSla(tx: Tx, tenantId: string, now = new Date()) {
  const s = await getSalesSettings(tx);
  if (!s.firstContact.enabled) return { reminded: 0, reassigned: 0 };
  let reminded = 0, reassigned = 0;
  const overdue = await tx.selectFrom('leads as l').innerJoin('contacts as c', 'c.id', 'l.contact_id')
    .select(['l.id', 'l.owner_id', 'l.assigned_at', 'l.source', 'l.branch_id', 'l.score', 'l.sla_reminded_at', 'l.sla_reassigned_at', 'l.first_contact_due_at', 'c.full_name'])
    .where('l.tenant_id', '=', tenantId).where('l.status', '=', 'new').where('l.first_contacted_at', 'is', null)
    .where('l.owner_id', 'is not', null).where('l.first_contact_due_at', '<=', now).limit(500).forUpdate().execute();
  for (const l of overdue) {
    const reassignAt = l.assigned_at ? new Date(l.assigned_at.getTime() + s.firstContact.reassignAfterMinutes * 60_000) : null;
    // Giao lại một lần (L: tránh đá qua đá lại); người cũ bị loại khỏi lượt chọn
    if (s.firstContact.reassign && !l.sla_reassigned_at && reassignAt && reassignAt <= now) {
      const p = await pickOwner(tx, l, [l.owner_id!]);
      if (p) {
        await tx.updateTable('leads').set({ sla_reassigned_at: now }).where('id', '=', l.id).execute();
        await notifyUsers(tx, tenantId, [l.owner_id!], { title: `Lead ${l.full_name} đã giao cho người khác`, body: 'Quá hạn liên hệ đầu', link: `/sales/leads?open=${l.id}` });
        await setOwner(tx, tenantId, l.id, p.userId, p.ruleId, s, SYSTEM, 'quá hạn liên hệ, giao lại');
        reassigned++;
        continue;
      }
    }
    if (l.sla_reminded_at) continue;
    const to: string[] = [];
    if (s.firstContact.remindOwner) to.push(l.owner_id!);
    if (s.firstContact.remindLeader) {
      const leader = await tx.selectFrom('users as u').innerJoin('teams as t', 't.id', 'u.team_id').select('t.leader_id').where('u.id', '=', l.owner_id!).executeTakeFirst();
      if (leader?.leader_id) to.push(leader.leader_id);
    }
    if (s.firstContact.remindManagers) to.push(...await usersWithRole(tx, 'manager'));
    await notifyUsers(tx, tenantId, to, { title: `Lead ${l.full_name} quá hạn liên hệ đầu`, body: `Giao cho ${await userName(tx, l.owner_id!)}`, link: `/sales/leads?open=${l.id}` });
    await tx.updateTable('leads').set({ sla_reminded_at: now }).where('id', '=', l.id).execute();
    reminded++;
  }
  return { reminded, reassigned };
}

// ---------- Danh mục lý do (Q6) ----------

export const REASON_KINDS = ['lead_disqualified', 'deal_lost', 'order_cancelled'] as const;
export type ReasonKind = (typeof REASON_KINDS)[number];
export const ReasonInput = z.object({
  kind: z.enum(REASON_KINDS),
  label: z.string().trim().min(2).max(100),
  needsNote: z.boolean().default(false),
  active: z.boolean().default(true),
  position: z.number().int().min(0).max(1000).optional(),
});
export async function listReasons(tx: Tx, kind?: ReasonKind, includeInactive = false) {
  let q = tx.selectFrom('sales_reasons').select(['id', 'kind', 'label', 'needs_note', 'position', 'active']).orderBy('kind').orderBy('position').orderBy('created_at');
  if (kind) q = q.where('kind', '=', kind);
  if (!includeInactive) q = q.where('active', '=', true);
  return q.execute();
}
export async function saveReason(tx: Tx, tenantId: string, id: string | null, input: z.infer<typeof ReasonInput>, actor: Actor) {
  const values = { kind: input.kind, label: input.label, needs_note: input.needsNote, active: input.active };
  if (id) {
    const before = await tx.selectFrom('sales_reasons').selectAll().where('id', '=', id).executeTakeFirst();
    if (!before) throw notFound('lý do');
    const r = await tx.updateTable('sales_reasons').set({ ...values, ...(input.position != null ? { position: input.position } : {}) }).where('id', '=', id).returningAll().executeTakeFirstOrThrow();
    await audit(tx, tenantId, actor, 'sales.reason_update', 'sales_reasons', id, before, r);
    return r;
  }
  const max = await tx.selectFrom('sales_reasons').select((eb) => eb.fn.max('position').as('m')).where('kind', '=', input.kind).executeTakeFirst();
  const r = await tx.insertInto('sales_reasons').values({ tenant_id: tenantId, id: newId(), ...values, position: input.position ?? Number(max?.m ?? -1) + 1 }).returningAll().executeTakeFirstOrThrow();
  await audit(tx, tenantId, actor, 'sales.reason_create', 'sales_reasons', r.id, null, r);
  return r;
}

/** Lý do mặc định cho cửa hàng mới (Q6). */
export async function seedSalesReasons(tx: Tx, tenantId: string) {
  const rows: [string, string, boolean][] = [
    ['deal_lost', 'Giá cao', false], ['deal_lost', 'Hết hàng hoặc không có mẫu', false], ['deal_lost', 'Chọn đối thủ', false],
    ['deal_lost', 'Không liên lạc được', false], ['deal_lost', 'Chưa có nhu cầu', false], ['deal_lost', 'Khác', true],
    ['lead_disqualified', 'Không liên lạc được', false], ['lead_disqualified', 'Chưa có nhu cầu', false], ['lead_disqualified', 'Sai thông tin hoặc spam', false],
    ['lead_disqualified', 'Ngoài khu vực phục vụ', false], ['lead_disqualified', 'Khác', true],
    // Hủy đơn (M5, Q7)
    ['order_cancelled', 'Khách đổi ý', false], ['order_cancelled', 'Hết hàng', false], ['order_cancelled', 'Không liên lạc được', false],
    ['order_cancelled', 'Sai đơn', false], ['order_cancelled', 'Khách không nhận hàng', false], ['order_cancelled', 'Khác', true],
  ];
  const pos: Record<string, number> = {};
  await tx.insertInto('sales_reasons').values(rows.map(([kind, label, needs_note]) => ({
    tenant_id: tenantId, id: newId(), kind: kind as 'deal_lost', label, needs_note, position: (pos[kind] = (pos[kind] ?? -1) + 1),
  }))).execute();
}

// ---------- Quy tắc giao lead (LP-05) ----------

export const AssignmentRuleInput = z.object({
  name: z.string().trim().min(2).max(100),
  active: z.boolean().default(true),
  sources: z.array(z.string().trim().min(1).max(30)).max(20).default([]),
  branchId: z.string().uuid().nullish(),
  minScore: z.number().int().min(0).max(100).nullish(),
  mode: z.enum(['round_robin', 'least_loaded', 'user']),
  teamId: z.string().uuid().nullish(),
  userId: z.string().uuid().nullish(),
  position: z.number().int().min(0).max(1000).optional(),
}).refine((r) => r.mode === 'user' ? !!r.userId : !!r.teamId, { message: 'Chọn nhóm (xoay vòng, ít việc nhất) hoặc người nhận', path: ['teamId'] });

export async function listAssignmentRules(tx: Tx) {
  return tx.selectFrom('lead_assignment_rules as r').leftJoin('teams as t', 't.id', 'r.team_id').leftJoin('users as u', 'u.id', 'r.user_id').leftJoin('branches as b', 'b.id', 'r.branch_id')
    .select(['r.id', 'r.name', 'r.position', 'r.active', 'r.sources', 'r.branch_id', 'b.name as branch_name', 'r.min_score', 'r.mode', 'r.team_id', 't.name as team_name', 'r.user_id', 'u.full_name as user_name'])
    .orderBy('r.position').orderBy('r.created_at').execute();
}
export async function saveAssignmentRule(tx: Tx, tenantId: string, id: string | null, input: z.infer<typeof AssignmentRuleInput>, actor: Actor) {
  const values = {
    name: input.name, active: input.active, sources: input.sources, branch_id: input.branchId ?? null, min_score: input.minScore ?? null, mode: input.mode,
    team_id: input.mode === 'user' ? null : input.teamId ?? null, user_id: input.mode === 'user' ? input.userId ?? null : null, updated_at: new Date(),
  };
  if (id) {
    const before = await tx.selectFrom('lead_assignment_rules').selectAll().where('id', '=', id).executeTakeFirst();
    if (!before) throw notFound('quy tắc giao lead');
    const r = await tx.updateTable('lead_assignment_rules').set({ ...values, ...(input.position != null ? { position: input.position } : {}) }).where('id', '=', id).returningAll().executeTakeFirstOrThrow();
    await audit(tx, tenantId, actor, 'sales.rule_update', 'lead_assignment_rules', id, before, r);
    return r;
  }
  const max = await tx.selectFrom('lead_assignment_rules').select((eb) => eb.fn.max('position').as('m')).executeTakeFirst();
  const r = await tx.insertInto('lead_assignment_rules').values({ tenant_id: tenantId, id: newId(), ...values, position: input.position ?? Number(max?.m ?? -1) + 1 }).returningAll().executeTakeFirstOrThrow();
  await audit(tx, tenantId, actor, 'sales.rule_create', 'lead_assignment_rules', r.id, null, r);
  return r;
}
export async function deleteAssignmentRule(tx: Tx, tenantId: string, id: string, actor: Actor) {
  const before = await tx.selectFrom('lead_assignment_rules').selectAll().where('id', '=', id).executeTakeFirst();
  if (!before) throw notFound('quy tắc giao lead');
  await tx.deleteFrom('lead_assignment_rules').where('id', '=', id).execute();
  await audit(tx, tenantId, actor, 'sales.rule_delete', 'lead_assignment_rules', id, before, null);
  return { ok: true as const };
}

// ---------- Form web (LP-01) ----------

export const WebFormSubmission = z.object({
  fullName: z.string().trim().min(1, 'Nhập họ tên').max(200),
  phone: z.string().trim().max(30).optional(),
  email: z.string().trim().email('Email không hợp lệ').max(200).optional().or(z.literal('').transform(() => undefined)),
  need: z.string().trim().max(2000).optional(),
  /** Ô ẩn chống bot: người thật để trống */
  website: z.string().max(200).optional(),
}).refine((v) => !!normalizeVnPhone(v.phone) || !!v.email, { message: 'Nhập số điện thoại hoặc email', path: ['phone'] });

const safeEq = (a: string, b: string) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };

/** Khách điền form trên website cửa hàng: tìm khách theo SĐT/email, chưa có thì tạo, rồi ghi nhận lead. */
export async function submitWebForm(tx: Tx, tenantId: string, formId: string, token: string, input: z.infer<typeof WebFormSubmission>) {
  const s = await getSalesSettings(tx);
  const form = s.forms.find((f) => f.id === formId);
  if (!s.features.webForms || !form || !form.active || !token || !safeEq(form.token, token)) throw new DomainError('not_found', 'Form không tồn tại hoặc đã tắt');
  // Bot điền ô ẩn: trả như thành công để không lộ cách chặn
  if (input.website) return { ok: true as const };
  const actor = { type: 'system', id: `form:${form.id}` } as Actor;
  const phone = normalizeVnPhone(input.phone);
  const email = input.email?.toLowerCase();
  let contactId: string | undefined;
  for (const [kind, value] of [['phone', phone], ['email', email]] as const) {
    if (!value || contactId) continue;
    const f = await tx.selectFrom('contact_identities as i').innerJoin('contacts as c', 'c.id', 'i.contact_id').select('c.id')
      .where('i.kind', '=', kind).where('i.value', '=', value).where('c.deleted_at', 'is', null).executeTakeFirst();
    contactId = f?.id;
  }
  if (!contactId) contactId = (await createContact(tx, tenantId, { fullName: input.fullName, phone: phone ?? undefined, email, source: 'web_form' }, actor)).id;
  await captureLead(tx, tenantId, { contactId, source: form.source, need: input.need }, actor);
  return { ok: true as const };
}

// ---------- Đếm nhanh cho thanh trên trang Lead ----------

export async function leadCounts(tx: Tx, access?: DataAccess) {
  const r = await tx.selectFrom('leads').innerJoin('contacts', 'contacts.id', 'leads.contact_id').where(leadScope(access)).select([
    sql<string>`count(*) filter (where leads.status in ('new','working','qualified'))`.as('open'),
    sql<string>`count(*) filter (where leads.status = 'new' and leads.owner_id is null)`.as('unassigned'),
    sql<string>`count(*) filter (where leads.status = 'new' and leads.first_contacted_at is null and leads.first_contact_due_at < now())`.as('overdue'),
    sql<string>`count(*) filter (where leads.status = 'converted' and leads.closed_at > now() - interval '30 days')`.as('converted30d'),
  ]).executeTakeFirst();
  return { open: Number(r?.open ?? 0), unassigned: Number(r?.unassigned ?? 0), overdue: Number(r?.overdue ?? 0), converted30d: Number(r?.converted30d ?? 0) };
}

/** Danh sách chọn cho màn lead và cài đặt bán hàng: người nhận, nhóm, chi nhánh, pipeline, lý do. */
export async function salesPickers(tx: Tx) {
  const [users, teams, branches, pipelines, reasons] = await Promise.all([
    tx.selectFrom('users').select(['id', 'full_name', 'role', 'team_id']).where('status', 'not in', ACTIVE_USER).where('role', 'not in', NOT_HUMAN).orderBy('full_name').execute(),
    tx.selectFrom('teams').select(['id', 'name']).orderBy('name').execute(),
    tx.selectFrom('branches').select(['id', 'name']).orderBy('name').execute(),
    tx.selectFrom('pipelines').select(['id', 'name']).where('active', '=', true).orderBy('position').orderBy('created_at').execute(),
    listReasons(tx),
  ]);
  return { users, teams, branches, pipelines, reasons };
}
