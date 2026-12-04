import { contactScope, inScopedContacts, type DataAccess } from './scope';
import { paginate, type ListQuery, type Page } from './list';
import { createEvent, Topics, type Actor } from '@crm/contracts';
import { newId, type Tx } from '@crm/db';
import { enqueue } from '@crm/kafka';
import { z } from 'zod';
import { addTimeline, contactSearch } from './contacts';
import { invalid, notFound } from './errors';

export const CreateLeadInput = z.object({ contactId: z.string().uuid(), source: z.string().min(1), ownerId: z.string().uuid().optional() });

export async function createLead(tx: Tx, tenantId: string, input: z.infer<typeof CreateLeadInput>, actor: Actor) {
  const lead = await tx.insertInto('leads').values({
    tenant_id: tenantId, id: newId(), contact_id: input.contactId, source: input.source, owner_id: input.ownerId ?? null, score: null, score_reason: null,
  }).returningAll().executeTakeFirstOrThrow();
  await addTimeline(tx, tenantId, input.contactId, 'lead.created', `Lead mới từ ${input.source}`, actor, lead.id);
  await enqueue(tx, Topics.LeadCreated, createEvent({ type: Topics.LeadCreated, tenantId, actor, data: { leadId: lead.id, contactId: input.contactId, source: input.source } }));
  return lead;
}

export async function scoreLead(tx: Tx, leadId: string, score: number, reason: string) {
  if (score < 0 || score > 100) throw invalid('Điểm lead phải từ 0 đến 100');
  await tx.updateTable('leads').set({ score, score_reason: reason }).where('id', '=', leadId).execute();
}

export const CreateDealInput = z.object({ title: z.string().min(1), contactId: z.string().uuid(), pipelineId: z.string().uuid(), amountVnd: z.number().int().nonnegative().default(0) });

export async function createDeal(tx: Tx, tenantId: string, input: z.infer<typeof CreateDealInput>, actor: Actor) {
  const first = await tx.selectFrom('pipeline_stages').select('id').where('pipeline_id', '=', input.pipelineId).orderBy('position').executeTakeFirst();
  if (!first) throw notFound('pipeline');
  const deal = await tx.insertInto('deals').values({
    tenant_id: tenantId, id: newId(), title: input.title, contact_id: input.contactId, pipeline_id: input.pipelineId,
    stage_id: first.id, amount_vnd: String(input.amountVnd), owner_id: actor.type === 'user' ? actor.id : null, lost_reason: null,
  }).returningAll().executeTakeFirstOrThrow();
  await addTimeline(tx, tenantId, input.contactId, 'deal.created', `Tạo cơ hội "${input.title}"`, actor, deal.id);
  return deal;
}

export async function moveDealStage(tx: Tx, tenantId: string, dealId: string, stageId: string, actor: Actor, lostReason?: string) {
  const deal = await tx.selectFrom('deals').selectAll().where('id', '=', dealId).executeTakeFirst();
  if (!deal) throw notFound('cơ hội');
  const stage = await tx.selectFrom('pipeline_stages').selectAll().where('id', '=', stageId).where('pipeline_id', '=', deal.pipeline_id).executeTakeFirst();
  if (!stage) throw invalid('Giai đoạn không thuộc pipeline của cơ hội');
  if (stage.is_lost && !lostReason) throw invalid('Cần lý do thua');
  await tx.updateTable('deals').set({ stage_id: stageId, lost_reason: lostReason ?? null, updated_at: new Date() }).where('id', '=', dealId).execute();
  await addTimeline(tx, tenantId, deal.contact_id, 'deal.stage_changed', `Cơ hội "${deal.title}" chuyển sang ${stage.name}`, actor, dealId);
  await enqueue(tx, Topics.DealStageChanged, createEvent({ type: Topics.DealStageChanged, tenantId, actor, data: { dealId, from: deal.stage_id, to: stageId } }));
}

export async function pipelineBoard(tx: Tx, pipelineId: string, access?: DataAccess) {
  const stages = await tx.selectFrom('pipeline_stages').selectAll().where('pipeline_id', '=', pipelineId).orderBy('position').execute();
  const deals = await tx.selectFrom('deals').selectAll().where('pipeline_id', '=', pipelineId).where(inScopedContacts(access, 'deals.contact_id')).orderBy('updated_at', 'desc').execute();
  return stages.map((s) => ({ ...s, deals: deals.filter((d) => d.stage_id === s.id) }));
}

export const LeadFilter = z.object({ status: z.string().max(30).optional(), source: z.string().max(60).optional() });

/** Danh sách lead phân trang phía server, theo phạm vi dữ liệu của người xem. */
export async function listLeads(tx: Tx, query: ListQuery, filter: z.infer<typeof LeadFilter>, access?: DataAccess): Promise<Page<Record<string, unknown>>> {
  let qb = tx.selectFrom('leads').innerJoin('contacts', 'contacts.id', 'leads.contact_id').where(contactScope(access))
    .select(['leads.id', 'leads.source', 'leads.status', 'leads.score', 'leads.score_reason', 'leads.created_at', 'contacts.full_name', 'contacts.id as contact_id']);
  if (filter.status) qb = qb.where('leads.status', '=', filter.status);
  if (filter.source) qb = qb.where('leads.source', '=', filter.source);
  if (query.q) qb = qb.where(contactSearch(query.q));
  return paginate(qb, query, { created_at: 'leads.created_at', score: 'leads.score', full_name: 'contacts.full_name' }, { defaultSort: 'created_at:desc', tiebreak: 'leads.id' });
}
