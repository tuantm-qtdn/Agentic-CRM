export type Label = { id: string; name: string; color: string }
export type Conv = {
  /** R2: AI có thật sự trả lời không (agent bán hàng bật và kênh bật AI) */
  ai_active?: boolean
  id: string; channel: string; status: string; mode: 'ai' | 'human'; last_message_at: string; full_name: string; phone: string | null; contact_id: string
  account_name: string | null; assignee_id: string | null; assignee_name: string | null; response_due_at: string | null; unread: number; preview: string | null
  handoff_reason: string | null; labels: Label[]
}
export type Att = { type: string; url?: string; name?: string; size?: number; lat?: number; lng?: number; attachmentId?: string; mediaId?: string; error?: string }
export type Msg = {
  id: string; direction: 'in' | 'out'; sender_type: string; sender_name?: string | null; text: string; status: string; created_at: string
  kind?: string; attachments?: Att[]; error?: string | null
}
export type Detail = Conv & {
  summary: string | null; summary_at: string | null
  window: { open: boolean; until: string | null; humanAgent: boolean }
  account: { name: string; status: string; last_error: string | null } | null
  assignee: { id: string; full_name: string } | null
}
export type Person = { id: string; full_name: string; branch_id: string | null; team_id: string | null; role: string; onDuty?: boolean }
export type People = { users: Person[]; teams: { id: string; name: string; branch_id: string | null }[] }
export type Canned = { id: string; title: string; shortcut: string; body: string; scope: 'shared' | 'personal'; owner_id: string | null; branch_id: string | null }
