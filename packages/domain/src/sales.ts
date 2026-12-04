import { inScopedContacts, type DataAccess } from './scope';
import { createEvent, Topics, type Actor } from '@crm/contracts';
import { newId, type Tx } from '@crm/db';
import { enqueue } from '@crm/kafka';
import { z } from 'zod';
import { addTimeline } from './contacts';
import { invalid, notFound } from './errors';

/** Điểm do agent A2 đề xuất (Q3): chỉ cộng hoặc trừ tối đa 20 trên điểm quy tắc. */
export async function scoreLead(tx: Tx, leadId: string, delta: number, reason: string) {
  if (delta < -20 || delta > 20) throw invalid('Điểm AI chỉ cộng hoặc trừ tối đa 20');
  await tx.updateTable('leads').set({ ai_score_delta: delta, score_reason: reason }).where('id', '=', leadId).execute();
}

export const CreateDealInput = z.object({ title: z.string().min(1), contactId: z.string().uuid(), pipelineId: z.string().uuid(), amountVnd: z.number().int().nonnegative().default(0) });

export async function createDeal(tx: Tx, tenantId: string, input: z.infer<typeof CreateDealInput>, actor: Actor, opts: { ownerId?: string | null } = {}) {
  const first = await tx.selectFrom('pipeline_stages').select('id').where('pipeline_id', '=', input.pipelineId).orderBy('position').executeTakeFirst();
  if (!first) throw notFound('pipeline');
  const deal = await tx.insertInto('deals').values({
    tenant_id: tenantId, id: newId(), title: input.title, contact_id: input.contactId, pipeline_id: input.pipelineId,
    stage_id: first.id, amount_vnd: String(input.amountVnd), owner_id: opts.ownerId !== undefined ? opts.ownerId : actor.type === 'user' ? actor.id : null, lost_reason: null,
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
