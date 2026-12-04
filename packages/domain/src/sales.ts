import type { Tx } from '@crm/db';
import { invalid } from './errors';

/** Điểm do agent A2 đề xuất (Q3): chỉ cộng hoặc trừ tối đa 20 trên điểm quy tắc. */
export async function scoreLead(tx: Tx, leadId: string, delta: number, reason: string) {
  if (delta < -20 || delta > 20) throw invalid('Điểm AI chỉ cộng hoặc trừ tối đa 20');
  await tx.updateTable('leads').set({ ai_score_delta: delta, score_reason: reason }).where('id', '=', leadId).execute();
}
