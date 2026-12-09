import type { ColumnType, Generated } from 'kysely';

type Ts = ColumnType<Date, Date | string | undefined, Date | string>;
/** Thời điểm tùy chọn, không bắt buộc khi insert. */
type TsOpt = ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;
type Json = ColumnType<unknown, unknown, unknown>;
type Id = Generated<string>;

interface TenantScoped { tenant_id: string; id: Id }

export interface TenantsTable {
  id: Id; slug: string; name: string; plan: Generated<string>; cell: Generated<string>; status: Generated<string>; created_at: Generated<Date>;
  external_ref: Generated<string | null>; industry: Generated<string>; phone: Generated<string | null>; address: Generated<string | null>;
  timezone: Generated<string>; business_hours: Generated<Json>; trial_ends_at: TsOpt; updated_at: Generated<Date>;
  auto_merge_duplicates: Generated<boolean>;
  workflow_max_active: Generated<number | null>; pipeline_max: Generated<number | null>; workflow_max_runs_month: Generated<number | null>;
  sales_settings: Generated<Json>; work_settings?: Generated<Json>;
  /** M8: đơn giá token, hạn mức AI (migration 031) */
  ai_settings: Generated<Json>;
  /** M11: SLA ticket theo ưu tiên (migration 034) */
  ticket_settings: Generated<Json | null>;
  /** M12a: cài đặt hoá đơn điện tử (migration 036) */
  invoice_settings: Generated<Json | null>;
  commerce_settings: Generated<Json>;
}
/** Tài khoản toàn cục (migration 007): một email, có thể là thành viên của nhiều cửa hàng. */
export interface AccountsTable { id: Id; email: string; full_name: string; oidc_subject: Generated<string | null>; created_at: Generated<Date>; last_login_at: TsOpt }
export interface ServiceKeysTable { id: Id; name: string; key_hash: string; scopes: Generated<string[]>; created_at: Generated<Date>; last_used_at: TsOpt; revoked_at: TsOpt }
export interface TeamsTable extends TenantScoped { branch_id: string; name: string; leader_id: string | null; created_at: Generated<Date> }
export interface HandoversTable extends TenantScoped { from_user: string; to_user: string; counts: Generated<Json>; created_by: string; created_at: Generated<Date> }
export interface BranchesTable extends TenantScoped { name: string; created_at: Generated<Date> }
export interface UsersTable extends TenantScoped {
  email: string; full_name: string; role: string; branch_id: string | null; external_id: string | null; active: Generated<boolean>; phone: Generated<string | null>; status: Generated<string>; invited_at: TsOpt; last_login_at: TsOpt; ui_prefs: Generated<Json>; grid_prefs: Generated<Json>; created_at: Generated<Date>;
  account_id: Generated<string | null>; team_id: Generated<string | null>; invited_by: Generated<string | null>; invite_expires_at: TsOpt;
  left_at: TsOpt; handover_to: Generated<string | null>;
  notification_prefs?: Generated<Json>; ical_token?: string | null; morning_digest_on?: ColumnType<string | null, string | null | undefined, string | null>;
  /** M15: máy nhánh tổng đài */
  extension?: string | null;
  /** M12c: Đang trực / Tạm vắng; tín hiệu web gần nhất */
  presence: Generated<string>; last_seen_at: TsOpt;
}
export interface RolesTable { tenant_id: string; key: string; name: string; description: string | null; permissions: string[]; data_scope: Generated<string>; is_system: Generated<boolean>; updated_at: Generated<Date> }
export interface CompaniesTable extends TenantScoped {
  name: string; tax_code: string | null; custom: Generated<Json>; created_at: Generated<Date>;
  phone: Generated<string | null>; email: Generated<string | null>; address: Generated<string | null>; industry: Generated<string | null>;
  owner_id: Generated<string | null>; branch_id: Generated<string | null>; updated_at: Generated<Date>; deleted_at: TsOpt;
}
export interface ContactsTable extends TenantScoped {
  full_name: string; phone: string | null; email: string | null; company_id: string | null; owner_id: string | null;
  branch_id: string | null; tags: Generated<string[]>; custom: Generated<Json>; summary: string | null;
  created_at: Generated<Date>; updated_at: Generated<Date>; deleted_at: Ts | null;
  /** Tên không dấu, chữ thường (cột sinh tự động, migration 005) để tìm kiếm. */
  name_plain: Generated<string>;
  /** M2 (migration 008) */
  source: Generated<string | null>; address: Generated<string | null>; birthday: ColumnType<string | null, string | null | undefined, string | null>;
  gender: Generated<string | null>; merged_into: Generated<string | null>; anonymized_at: TsOpt; last_interaction_at: TsOpt;
}
export interface ContactIdentitiesTable extends TenantScoped { contact_id: string; kind: string; value: string; created_at: Generated<Date> }
export interface TimelineEventsTable extends TenantScoped { contact_id: string; kind: string; ref_id: string | null; summary: string; actor_type: Generated<string>; actor_id: string | null; occurred_at: Generated<Date> }
export interface LeadsTable extends TenantScoped {
  /** Trường tùy chỉnh (migration 042) */
  custom: Generated<Json>;
  contact_id: string; source: string; status: Generated<string>; score: number | null; score_reason: string | null; owner_id: string | null; created_at: Generated<Date>;
  need: Generated<string | null>; estimated_value_vnd: Generated<string | null>; branch_id: Generated<string | null>; score_breakdown: Generated<Json>; ai_score_delta: Generated<number>; ai_score_reason: Generated<string | null>; ai_scored_at: TsOpt;
  inquiry_count: Generated<number>; last_inquiry_at: Generated<Date>; assigned_at: TsOpt; assignment_rule_id: Generated<string | null>;
  first_contact_due_at: TsOpt; first_contacted_at: TsOpt; sla_reminded_at: TsOpt; sla_reassigned_at: TsOpt;
  disqualify_reason_id: Generated<string | null>; disqualify_note: Generated<string | null>; converted_deal_id: Generated<string | null>; converted_order_id: Generated<string | null>;
  closed_at: TsOpt; updated_at: Generated<Date>;
}
export interface SalesReasonsTable extends TenantScoped { kind: 'lead_disqualified' | 'deal_lost' | 'order_cancelled'; label: string; needs_note: Generated<boolean>; position: Generated<number>; active: Generated<boolean>; created_at: Generated<Date> }
export interface LeadAssignmentRulesTable extends TenantScoped {
  name: string; position: Generated<number>; active: Generated<boolean>; sources: Generated<string[]>; branch_id: Generated<string | null>; min_score: Generated<number | null>;
  mode: 'round_robin' | 'least_loaded' | 'user'; team_id: Generated<string | null>; user_id: Generated<string | null>; last_user_id: Generated<string | null>; created_at: Generated<Date>; updated_at: Generated<Date>;
}
export interface PipelinesTable extends TenantScoped { name: string; position: Generated<number>; active: Generated<boolean>; created_at: Generated<Date> }
export interface PipelineStagesTable extends TenantScoped { pipeline_id: string; name: string; position: number; is_won: Generated<boolean>; is_lost: Generated<boolean>; probability: Generated<number>; rot_days: Generated<number | null> }
export interface DealsTable extends TenantScoped {
  /** Trường tùy chỉnh (migration 042) */
  custom: Generated<Json>;
  title: string; contact_id: string; pipeline_id: string; stage_id: string; amount_vnd: Generated<string>; owner_id: string | null; lost_reason: string | null; created_at: Generated<Date>; updated_at: Generated<Date>;
  status: Generated<'open' | 'won' | 'lost'>; expected_close_date: Generated<string | null>; probability: Generated<number | null>; lost_reason_id: Generated<string | null>; lost_note: Generated<string | null>;
  note: Generated<string | null>; lead_id: Generated<string | null>; branch_id: Generated<string | null>; order_id: Generated<string | null>; closed_at: TsOpt; stage_changed_at: Generated<Date>;
}
export interface DealItemsTable extends TenantScoped { deal_id: string; product_id: string; quantity: number; unit_price_vnd: string | number; discount_pct: Generated<string | number>; created_at: Generated<Date> }
export interface DealStageHistoryTable extends TenantScoped { deal_id: string; pipeline_id: string; from_stage_id: string | null; to_stage_id: string; seconds_in_from: number | string | null; actor_type: string; actor_id: string | null; changed_at: Generated<Date> }
export interface ProductsTable extends TenantScoped {
  /** Trường tùy chỉnh (migration 042) */
  custom: Generated<Json>;
  sku: string; name: string; price_vnd: string | number; stock: Generated<number>; active: Generated<boolean>;
  category_id?: string | null; unit: Generated<string>; cost_vnd?: string | number | null; vat_rate: Generated<number>; image_url?: string | null; description?: string | null;
  track_stock: Generated<boolean>; created_at: Generated<Date>; updated_at: Generated<Date>; name_plain: Generated<string>;
  /** BĐS 2 (migration 043): căn thuộc dự án, block, tầng; trạng thái căn đặt tay (trống = tự động) */
  project_id: Generated<string | null>; block_id: Generated<string | null>; floor: Generated<string | null>; unit_status: Generated<string | null>;
}
/** BĐS 2 (migration 043): dự án bất động sản */
export interface ReProjectsTable extends TenantScoped {
  code: string; name: string; developer: string | null; location: string | null; property_type: Generated<string>; legal_status: string | null; progress: string | null;
  handover_date: ColumnType<string | null, string | null | undefined, string | null>; broker_fee_pct: ColumnType<string | null, number | string | null | undefined, number | string | null>;
  sales_policy: string | null; description: string | null; status: Generated<string>; custom: Generated<Json>; created_by: string | null; created_at: Generated<Date>; updated_at: Generated<Date>;
  /** BĐS 4: cấu hình giao dịch riêng của dự án (null = mặc định cửa hàng) */
  txn_config: Generated<Json | null>;
}
export interface ReBlocksTable extends TenantScoped { project_id: string; name: string; kind: Generated<string>; floors: number | null; position: Generated<number>; note: string | null; created_at: Generated<Date> }
export interface RePriceVersionsTable extends TenantScoped { project_id: string; name: string; note: string | null; changed: Generated<number>; skipped: Generated<number>; created_by: string | null; created_at: Generated<Date> }
export interface RePriceItemsTable { tenant_id: string; version_id: string; product_id: string; old_price_vnd: string | number | null; new_price_vnd: string | number; applied: Generated<boolean>; skip_reason: string | null }
/** BĐS 3 (migration 046): phương án thanh toán, chiết khấu, phiếu tính giá */
type Num = ColumnType<string, number | string, number | string>;
type NumOpt = ColumnType<string | null, number | string | null | undefined, number | string | null>;
type DateOnly = ColumnType<string, string, string>;
export interface RePaymentPlansTable extends TenantScoped {
  project_id: string; name: string; kind: Generated<string>; installments: Generated<Json>; loan: Generated<Json | null>; note: Generated<string | null>;
  active: Generated<boolean>; position: Generated<number>; created_at: Generated<Date>; updated_at: Generated<Date>;
}
export interface ReDiscountsTable extends TenantScoped {
  project_id: string; name: string; kind: string; value: Num; stackable: Generated<boolean>; conditions: Generated<Json>; needs_approval: Generated<boolean>;
  active: Generated<boolean>; position: Generated<number>; created_at: Generated<Date>; updated_at: Generated<Date>;
}
export interface RePriceSheetsTable extends TenantScoped {
  code: string; project_id: string; product_id: string; contact_id: string | null; plan_id: string | null; discount_ids: Generated<string[]>;
  extra_discount_vnd: Generated<string | number>; extra_reason: string | null; units_count: Generated<number>; returning_customer: Generated<boolean>; deposit_date: DateOnly;
  loan_pct: NumOpt; loan_rate_pct: NumOpt; loan_months: number | null;
  price_vnd: string | number; discount_vnd: string | number; net_vnd: string | number; discount_pct: Num; snapshot: Json;
  status: Generated<string>; approval_level: string | null; approval_reason: string | null; decided_by: Generated<string | null>; decided_at: TsOpt; decision_note: Generated<string | null>;
  sent_at: TsOpt; valid_until: ColumnType<string | null, string | null | undefined, string | null>; created_by: string | null; created_at: Generated<Date>;
}
/** BĐS 4: giao dịch căn (migration 047) */
export interface ReTransactionsTable extends TenantScoped {
  code: string; project_id: string; product_id: string; contact_id: string; deal_id: string | null; owner_id: string | null; price_sheet_id: string | null; hold_id: string | null;
  co_owners: Generated<Json>; price_vnd: Generated<string | number>; discount_vnd: Generated<string | number>; total_vnd: Generated<string | number>;
  booking_vnd: Generated<string | number>; deposit_vnd: Generated<string | number>; paid_vnd: Generated<string | number>;
  milestones: Json; milestone: string; milestone_at: Generated<Date>; status: Generated<string>; stock_state: Generated<string>; stock_branch_id: string | null;
  booking_until: ColumnType<string | null, string | null | undefined, string | null>;
  cancel_request: Generated<Json | null>; cancel_outcome: Generated<string | null>; cancel_reason: Generated<string | null>; cancelled_at: TsOpt; completed_at: TsOpt;
  custom: Generated<Json>; note: string | null; created_by: string | null; created_at: Generated<Date>; updated_at: Generated<Date>;
}
export interface ReTxnEventsTable extends TenantScoped {
  txn_id: string; kind: string; from_value: string | null; to_value: string | null; note: string | null; data: Generated<Json>; actor_type: Generated<string>; actor_id: string | null; created_at: Generated<Date>;
}
export interface ReTxnDocumentsTable extends TenantScoped { txn_id: string; milestone: string; doc_key: string; attachment_id: string; note: string | null; uploaded_by: string | null; created_at: Generated<Date> }
export interface ReTxnPaymentsTable extends TenantScoped {
  txn_id: string; kind: string; purpose: Generated<string>; amount_vnd: string | number; method: Generated<string>; paid_at: DateOnly; reference: string | null; note: string | null;
  recorded_by: string | null; created_at: Generated<Date>;
}
export interface ReUnitQueueTable extends TenantScoped {
  product_id: string; contact_id: string; requested_by: string | null; position: Generated<number>; status: Generated<string>; offered_at: TsOpt; offer_expires_at: TsOpt;
  note: string | null; end_reason: Generated<string | null>; created_at: Generated<Date>; ended_at: TsOpt;
}
export interface ReContractTemplatesTable extends TenantScoped {
  name: string; project_id: string | null; milestone: string | null; attachment_id: string; variables: Generated<Json>; active: Generated<boolean>;
  created_by: string | null; created_at: Generated<Date>; updated_at: Generated<Date>;
}
export interface ProductCategoriesTable extends TenantScoped { name: string; position: Generated<number>; active: Generated<boolean>; created_at: Generated<Date> }
export interface StockLevelsTable { tenant_id: string; product_id: string; branch_id: string; on_hand: Generated<number>; reserved: Generated<number>; updated_at: Generated<Date> }
export interface StockMovementsTable extends TenantScoped {
  product_id: string; branch_id: string; kind: 'opening' | 'receive' | 'adjust' | 'reserve' | 'release' | 'ship' | 'return';
  on_hand_delta: Generated<number>; reserved_delta: Generated<number>; on_hand_after: number; unit_cost_vnd?: string | number | null; reason?: string | null; order_id?: string | null;
  actor_type: Generated<string>; actor_id?: string | null; created_at: Generated<Date>;
}
export interface OrdersTable extends TenantScoped {
  /** Trường tùy chỉnh (migration 042) */
  custom: Generated<Json>;
  code: string; contact_id: string; branch_id?: string | null; status: Generated<string>; total_vnd: Generated<string | number>; created_by_type: Generated<string>; created_at: Generated<Date>;
  payment_status: Generated<string>; paid_vnd: Generated<string | number>; subtotal_vnd: Generated<string | number>; discount_vnd: Generated<string | number>;
  shipping_fee_vnd: Generated<string | number>; vat_vnd: Generated<string | number>; prices_include_vat: Generated<boolean>;
  recipient_name?: string | null; recipient_phone?: string | null; ship_address?: string | null; note?: string | null; cod: Generated<boolean>;
  owner_id?: string | null; source: Generated<string>; deal_id?: string | null; lead_id?: string | null; quote_id?: string | null;
  cancel_reason_id?: string | null; cancel_note?: string | null; confirmed_at: TsOpt; shipped_at: TsOpt; completed_at: TsOpt; cancelled_at: TsOpt; updated_at: Generated<Date>;
}
export interface OrderItemsTable extends TenantScoped {
  order_id: string; product_id: string; product_name?: string | null; sku?: string | null; unit?: string | null; quantity: number; unit_price_vnd: string | number;
  discount_pct: Generated<string | number>; discount_vnd: Generated<string | number>; vat_rate: Generated<number>; vat_vnd: Generated<string | number>;
  line_total_vnd: Generated<string | number>; track_stock: Generated<boolean>; position: Generated<number>;
}
export interface OrderStatusHistoryTable extends TenantScoped { order_id: string; from_status: string | null; to_status: string; note?: string | null; actor_type: Generated<string>; actor_id?: string | null; changed_at: Generated<Date> }
export interface QuotesTable extends TenantScoped {
  code: string; version: Generated<number>; contact_id: string; company_id?: string | null; deal_id?: string | null; owner_id?: string | null; branch_id?: string | null;
  status: Generated<string>; valid_until: ColumnType<string, string, string>; subtotal_vnd: Generated<string | number>; discount_vnd: Generated<string | number>;
  shipping_fee_vnd: Generated<string | number>; vat_vnd: Generated<string | number>; total_vnd: Generated<string | number>; prices_include_vat: Generated<boolean>;
  terms?: string | null; note?: string | null; sent_at: TsOpt; accepted_at: TsOpt; rejected_at: TsOpt; reject_note?: string | null; order_id?: string | null;
  created_by_type: Generated<string>; created_at: Generated<Date>; updated_at: Generated<Date>;
}
export interface QuoteItemsTable extends TenantScoped { quote_id: string; product_id: string; product_name: string; sku: string; unit: string; quantity: number; unit_price_vnd: string | number; discount_pct: Generated<string | number>; discount_vnd: Generated<string | number>; vat_rate: Generated<number>; vat_vnd: Generated<string | number>; line_total_vnd: Generated<string | number>; track_stock: Generated<boolean>; position: Generated<number> }
export interface PaymentsTable extends TenantScoped {
  order_id: string; provider: string; provider_txn_id: string | null; amount_vnd: string | number; status: Generated<string>; pay_url: string | null; created_at: Generated<Date>;
  kind: Generated<string>; method: Generated<string>; note?: string | null; recorded_by?: string | null; paid_at: Generated<Date>; bank_txn_id?: string | null;
}
export interface PaymentRequestsTable extends TenantScoped {
  order_id: string; provider: string; bill_id?: string | null; amount_vnd: string | number; qr_payload?: string | null; pay_url?: string | null; status: Generated<string>;
  expires_at?: Date | null; created_by_type: Generated<string>; created_at: Generated<Date>;
}
export interface BankTransactionsTable extends TenantScoped {
  provider: string; txn_code: string; amount_vnd: string | number; content?: string | null; account_number?: string | null; bank?: string | null; bill_id?: string | null;
  received_at: Generated<Date>; status: Generated<string>; order_id?: string | null; payment_id?: string | null; note?: string | null; resolved_by?: string | null; resolved_at?: Date | null;
  raw: Generated<Json>; created_at: Generated<Date>;
}
export interface TasksTable extends TenantScoped {
  /** Trường tùy chỉnh (migration 042) */
  custom: Generated<Json>;
  title: string; contact_id: string | null; assignee_id: string | null; due_at: Ts | null; status: Generated<string>; created_by_type: Generated<string>; created_at: Generated<Date>;
  kind?: string | null; ref_type?: string | null; ref_id?: string | null;
  type_id?: string | null; description?: string | null; priority?: Generated<string>; team_id?: string | null; branch_id?: string | null; source?: Generated<string>;
  dedup_key?: string | null; outcome?: string | null; outcome_note?: string | null; cancel_reason?: string | null; checklist?: Generated<Json>; created_by?: string | null;
  started_at?: TsOpt; completed_at?: TsOpt; completed_by?: string | null; recurrence_id?: string | null; reminded_at?: TsOpt; escalated_at?: TsOpt; updated_at?: Generated<Date>;
}
export interface TaskTypesTable extends TenantScoped {
  code: string; name: string; color: Generated<string>; is_appointment: Generated<boolean>; default_minutes: number | null; outcomes: Generated<Json>; checklist: Generated<Json>;
  remind_before: Generated<Json>; escalate_after_minutes: number | null; position: Generated<number>; active: Generated<boolean>; created_at: Generated<Date>; updated_at: Generated<Date>;
}
export interface TaskRecurrencesTable extends TenantScoped {
  rule: string; every_n: Generated<number>; template: Json; ends_at: TsOpt; active: Generated<boolean>; occurrences: Generated<number>; created_by: string | null; created_at: Generated<Date>;
}
export interface AppointmentsTable extends TenantScoped {
  /** Trường tùy chỉnh (migration 042) */
  custom: Generated<Json>;
  type_id: string | null; contact_id: string; staff_id: string | null; branch_id: string | null; title: string; starts_at: Ts; ends_at: Ts; status: Generated<string>;
  note: string | null; source: Generated<string>; ref_type: string | null; ref_id: string | null; outcome: string | null; cancel_reason: string | null;
  checked_in_at: TsOpt; completed_at: TsOpt; staff_reminded_at: TsOpt; customer_reminders: Generated<Json>; created_by: string | null; created_at: Generated<Date>; updated_at: Generated<Date>;
}
export interface CallsTable extends TenantScoped {
  direction: string; status: Generated<string>; adapter: string; customer_phone: string;
  external_id?: string | null; extension?: string | null; user_id?: string | null; contact_id?: string | null;
  started_at: Generated<Date>; answered_at?: TsOpt; ended_at?: TsOpt; duration_sec?: number | null; recording_url?: string | null; outcome?: string | null; note?: string | null; error?: string | null;
  callback_task_id?: string | null; created_at: Generated<Date>; updated_at: Generated<Date>;
}
export interface SmsTemplatesTable extends TenantScoped {
  code: string; name: string; body: string; purpose: Generated<string>; unicode: Generated<boolean>; provider_template_id?: string | null; active: Generated<boolean>;
  created_at: Generated<Date>; updated_at: Generated<Date>;
}
export interface SmsMessagesTable extends TenantScoped {
  contact_id?: string | null; to_phone: string; template_id?: string | null; text: string; purpose: string; segments: Generated<number>; status: Generated<string>;
  provider?: string | null; external_id?: string | null; error?: string | null; ref_type?: string | null; ref_id?: string | null; source: Generated<string>;
  created_by?: string | null; created_at: Generated<Date>; sent_at?: TsOpt; delivered_at?: TsOpt;
}
export interface EmailTemplatesTable extends TenantScoped {
  code: string; name: string; subject: string; body: string; purpose: Generated<string>; active: Generated<boolean>; created_at: Generated<Date>; updated_at: Generated<Date>;
}
export interface EmailMessagesTable extends TenantScoped {
  contact_id?: string | null; to_email: string; template_id?: string | null; subject: string; html: string; text?: string | null; purpose: string; status: Generated<string>;
  provider?: string | null; external_id?: string | null; error?: string | null; track_token: string; links: Generated<Json>; open_count: Generated<number>; click_count: Generated<number>;
  opened_at?: TsOpt; clicked_at?: TsOpt; ref_type?: string | null; ref_id?: string | null; source: Generated<string>; created_by?: string | null;
  created_at: Generated<Date>; sent_at?: TsOpt; delivered_at?: TsOpt;
}
/** M10 chiến dịch marketing (migration 032). */
export interface CampaignsTable extends TenantScoped {
  name: string; channel: string; segment_id?: string | null; filter: Generated<Json>; template_id: string; template_b_id?: string | null; split_b: Generated<number>;
  params: Generated<Json>; status: Generated<string>; send_at?: TsOpt; track_base?: string | null; total: Generated<number>; excluded: Generated<Json>;
  created_by?: string | null; created_at: Generated<Date>; updated_at: Generated<Date>; started_at?: TsOpt; finished_at?: TsOpt;
}
export interface CampaignRecipientsTable extends TenantScoped {
  campaign_id: string; contact_id: string; variant: Generated<string>; status: Generated<string>; message_id?: string | null; unsubscribe_url?: string | null;
  error?: string | null; processed_at?: TsOpt;
}
/** M10 khảo sát NPS (migration 033). */
export interface SurveysTable extends TenantScoped {
  name: string; question: string; follow_up: Generated<string>; thank_you: Generated<string>; invite_text: string; detractor_task: Generated<boolean>; active: Generated<boolean>;
  created_by?: string | null; created_at: Generated<Date>; updated_at: Generated<Date>;
}
export interface SurveyResponsesTable extends TenantScoped {
  survey_id: string; contact_id: string; token: string; channel: string; message_id?: string | null; ref_type?: string | null; ref_id?: string | null;
  score?: number | null; comment?: string | null; sent_at: Generated<Date>; answered_at?: TsOpt;
}
/** M11 Ticket CSKH (migration 034) */
export interface TicketsTable extends TenantScoped {
  /** Trường tùy chỉnh (migration 042) */
  custom: Generated<Json>;
  code: string; subject: string; description?: string | null; kind: Generated<string>; category?: string | null; priority: Generated<string>; status: Generated<string>;
  channel: Generated<string>; contact_id: string; order_id?: string | null; conversation_id?: string | null; assignee_id?: string | null; team_id?: string | null;
  first_response_due?: TsOpt; resolve_due?: TsOpt; first_responded_at?: TsOpt; resolved_at?: TsOpt; closed_at?: TsOpt; sla_breached: Generated<string[]>;
  resolution?: string | null; resolution_kind?: string | null; refund_vnd?: ColumnType<string | null, number | null | undefined, number | null>; triage?: Json | null; tags: Generated<string[]>;
  created_by_type: Generated<string>; created_by?: string | null; created_at: Generated<Date>; updated_at: Generated<Date>;
}
export interface TicketEventsTable extends TenantScoped {
  ticket_id: string; kind: string; body?: string | null; data: Generated<Json>; actor_type: string; actor_id?: string | null; created_at: Generated<Date>;
}
/** M12b sàn TMĐT (migration 037) */
export interface MarketplaceShopsTable extends TenantScoped {
  platform: string; adapter: string; external_shop_id: string; name: string; branch_id: string | null; owner_id: string | null; push_stock: Generated<boolean>;
  status: Generated<string>; last_synced_at: TsOpt; last_error: string | null; error_count: Generated<number>; secret_enc: string | null; token_expires_at: TsOpt;
  created_at: Generated<Date>; updated_at: Generated<Date>;
}
export interface MarketplaceProductsTable extends TenantScoped {
  shop_id: string; external_item_id: string; external_sku: string | null; name: string; product_id: string | null; matched_by: string | null; updated_at: Generated<Date>;
}
export interface MarketplaceOrdersTable extends TenantScoped {
  shop_id: string; external_order_id: string; status: string; buyer: Generated<Json>; lines: Generated<Json>;
  total_vnd: ColumnType<string, number | undefined, number>; shipping_fee_vnd: ColumnType<string, number | undefined, number>;
  platform_fee_vnd: ColumnType<string | null, number | null | undefined, number | null>; subsidy_vnd: ColumnType<string | null, number | null | undefined, number | null>;
  ship_address: string | null; order_id: string | null; contact_id: string | null; needs_matching: Generated<boolean>; note: string | null; sync_error: Generated<string | null>; sync_failed_at: TsOpt; returned_at: TsOpt; placed_at: TsOpt;
  created_at: Generated<Date>; updated_at: Generated<Date>;
}
type Money = ColumnType<string, number | undefined, number>;
/** M12a hoá đơn điện tử (migration 036) */
export interface InvoicesTable extends TenantScoped {
  order_id: string; contact_id: string; branch_id: string | null; kind: Generated<string>; original_id: string | null; status: Generated<string>;
  buyer: Generated<Json>; lines: Generated<Json>; subtotal_vnd: Money; discount_vnd: Money; vat_vnd: Money; total_vnd: Money;
  reason: string | null; provider: string | null; template_code: string | null; series: string | null; invoice_no: string | null; lookup_code: string | null;
  tax_authority_code: string | null; pdf_url: string | null; error: string | null; attempts: Generated<number>; issued_at: TsOpt; issued_by: string | null;
  created_by_type: Generated<string>; created_by: string | null; created_at: Generated<Date>; updated_at: Generated<Date>;
}
export interface CustomerNotificationsTable extends TenantScoped {
  contact_id: string; channel: string; template: string; params: Generated<Json>; to_phone: string | null; status: Generated<string>; provider: string | null;
  external_id: string | null; error: string | null; ref_type: string | null; ref_id: string | null; dedup_key: string | null; created_at: Generated<Date>; sent_at: TsOpt;
}
export interface ChannelAccountsTable extends TenantScoped {
  managed_app_id?: string | null;
  channel: string; adapter: string; external_id: string; name: string; branch_id?: string | null; status: Generated<string>; settings: Generated<Json>;
  secret_enc?: string | null; token_expires_at: TsOpt; last_error?: string | null; avatar_url?: string | null; created_at: Generated<Date>; updated_at: Generated<Date>;
}
export interface ConversationsTable extends TenantScoped { contact_id: string; channel: string; channel_account_id: string | null; status: Generated<string>; assignee_id: string | null; last_human_reply_at: Ts | null; last_message_at: Ts | null; created_at: Generated<Date>; branch_id?: string | null; last_inbound_at?: Ts | null;
  mode: Generated<'ai' | 'human'>; team_id?: string | null; assigned_at?: Ts | null; response_due_at?: Ts | null; first_response_at?: Ts | null; sla_reminded_at?: Ts | null; sla_escalated_at?: Ts | null;
  closed_at?: Ts | null; closed_by?: string | null; handoff_reason?: string | null; summary?: string | null;
  waiting_since?: Ts | null; first_response_seconds?: number | null; response_count: Generated<number>; response_seconds_total: Generated<string | number>; sla_breaches: Generated<number>;
  handed_off_at?: Ts | null; summary_at?: Ts | null; out_of_hours_sent_at?: Ts | null;
}
export interface ConversationReadsTable { tenant_id: string; conversation_id: string; user_id: string; last_read_at: Generated<Date> }
export interface InboxLabelsTable extends TenantScoped { name: string; color: Generated<string>; position: Generated<number>; active: Generated<boolean>; created_at: Generated<Date> }
export interface ConversationLabelsTable { tenant_id: string; conversation_id: string; label_id: string; created_at: Generated<Date> }
export interface CannedResponsesTable extends TenantScoped {
  title: string; shortcut: string; body: string; scope: Generated<'shared' | 'personal'>; owner_id?: string | null; branch_id?: string | null; created_by?: string | null; created_at: Generated<Date>; updated_at: Generated<Date>;
}
export interface InboxSettingsTable extends TenantScoped { branch_id: string | null; settings: Generated<Json>; updated_at: Generated<Date> }
export interface MessagesTable extends TenantScoped {
  conversation_id: string; direction: 'in' | 'out'; sender_type: string; sender_id: string | null; text: string; external_id: string | null; status: Generated<string>; created_at: Generated<Date>;
  kind: Generated<string>; attachments: Generated<Json>; error?: string | null; sent_at?: Ts | null; seen_at?: Ts | null; reply_to_id?: string | null; attempts: Generated<number>; mentions: Generated<string[]>;
}
export interface ConsentsTable extends TenantScoped { contact_id: string; channel: string; purpose: string; granted: boolean; source: string; evidence: Generated<Json>; recorded_at: Generated<Date>; recorded_by?: string | null }
export interface DataSubjectRequestsTable extends TenantScoped {
  code: string; contact_id: string; kind: string; status: Generated<string>; received_via: string; verification: string; note: string | null;
  verified_at: Generated<Date>; due_at: Ts; created_by: string | null; handled_by: Generated<string | null>; completed_at: TsOpt; result: Generated<string | null>;
  overdue_notified_at: TsOpt; created_at: Generated<Date>;
}
// M18: workflow động
export interface WorkflowsTable extends TenantScoped {
  name: string; description: string | null; status: Generated<string>; trigger_kind: string; draft: Json; active_version: number | null;
  template_key: string | null; is_system: Generated<boolean>; owner_id: string | null; created_by: string | null; schedule_slot: Generated<string | null>; created_at: Generated<Date>; updated_at: Generated<Date>;
}
export interface WorkflowVersionsTable extends TenantScoped { workflow_id: string; version: number; definition: Json; published_by: string | null; published_at: Generated<Date> }
export interface WorkflowRunsTable extends TenantScoped {
  workflow_id: string; version: number; subject_type: string; subject_id: string | null; contact_id: string | null; status: Generated<string>;
  depth: Generated<number>; trigger_event_id: string | null; context: Generated<Json>; error: string | null;
  started_at: Generated<Date>; updated_at: Generated<Date>; finished_at: TsOpt;
}
export interface WorkflowStepRunsTable extends TenantScoped {
  run_id: string; node_id: string; node_type: string; status: string; attempt: Generated<number>; output: Json | null; error: string | null; started_at: Generated<Date>; finished_at: TsOpt;
}
export interface WorkflowTimersTable extends TenantScoped { run_id: string; node_id: string; kind: string; attempt: Generated<number>; due_at: Generated<Date>; locked_until: TsOpt; created_at: Generated<Date> }
export interface NotificationsTable extends TenantScoped { user_id: string; title: string; body: string | null; link: string | null; read_at: TsOpt; created_at: Generated<Date> }
export interface DataAccessLogsTable extends TenantScoped { user_id: string; contact_id: string | null; action: string; detail: Generated<Json>; at: Generated<Date> }
export interface CustomFieldDefsTable extends TenantScoped {
  entity: string; key: string; label: string; type: string; options: Generated<Json>;
  required: Generated<boolean>; position: Generated<number>; updated_at: Generated<Date>; sensitive: Generated<boolean>;
  /** BĐS 1 (migration 042) */
  group_name: Generated<string | null>; help_text: Generated<string | null>; default_value: Generated<Json | null>;
  min_value: Generated<string | number | null>; max_value: Generated<string | number | null>; max_length: Generated<number | null>;
  required_at: Generated<Json>; view_roles: Generated<string[]>; edit_roles: Generated<string[]>; hidden: Generated<boolean>;
  ref_entity: Generated<string | null>; formula: Generated<string | null>; source: Generated<string>;
}
export interface AttachmentsTable extends TenantScoped {
  entity: string; entity_id: string; file_name: string; content_type: string; size_bytes: number | string; sha256: string;
  storage: string; storage_key: string; uploaded_by: string; created_at: Generated<Date>; deleted_at: Ts | null;
}
export interface SegmentsTable extends TenantScoped { name: string; filter: Generated<Json>; shared: Generated<boolean>; created_by: string; created_at: Generated<Date>; updated_at: Generated<Date> }
export interface DuplicateCandidatesTable extends TenantScoped {
  contact_a: string; contact_b: string; reason: string; score: Generated<string | number>; status: Generated<string>;
  resolved_by: Generated<string | null>; resolved_at: TsOpt; created_at: Generated<Date>;
}
export interface ContactMergesTable extends TenantScoped { kept_id: string; merged_id: string; snapshot: Json; merged_by: string | null; merged_at: Generated<Date>; undo_until: Ts; undone_at: TsOpt }
export interface AttachmentBlobsTable { tenant_id: string; key: string; data: Buffer }
export interface AuditLogsTable extends TenantScoped { actor_type: string; actor_id: string; action: string; entity: string; entity_id: string | null; before: Json | null; after: Json | null; at: Generated<Date> }
export interface AgentConfigsTable extends TenantScoped {
  agent_key: string; autonomy: Generated<string>; persona: Generated<string>; settings: Generated<Json>;
  /** M8 (migration 031) */
  goal: Generated<string>; tool_rules: Generated<Json>; monthly_token_limit: Generated<string | null>; updated_at: Generated<Date>;
}
export interface KnowledgeDocsTable extends TenantScoped {
  title: string; content: string; created_at: Generated<Date>; is_template: Generated<boolean>;
  /** M8 (migration 031) */
  kind: Generated<string>; enabled: Generated<boolean>; file_name: Generated<string | null>; updated_at: Generated<Date>; updated_by: Generated<string | null>;
}
/** Dữ liệu mẫu (migration 021). */
export interface SampleBatchesTable extends TenantScoped { industry: string; counts: Generated<Json>; created_by: string | null; created_at: Generated<Date>; cleared_by: string | null; cleared_at: TsOpt }
export interface UnitHoldsTable {
  tenant_id: string; id: Generated<string>; product_id: string; contact_id: string; deal_id: string | null; held_by: string | null; expires_at: Date;
  status: Generated<'active' | 'released' | 'expired' | 'converted'>; note: string | null; extended: Generated<number>; order_id: Generated<string | null>;
  ended_at: Generated<Date | null>; ended_by: Generated<string | null>; end_reason: Generated<string | null>; created_at: Generated<Date>;
  txn_id: Generated<string | null>;
}
export interface SampleRecordsTable { tenant_id: string; batch_id: string; table_name: string; record_id: string }
/** Gói ngành đã áp (migration 020). */
export interface IndustryPackApplicationsTable extends TenantScoped { industry: string; version: number; added: Generated<Json>; applied_by: string | null; applied_at: Generated<Date> }
export interface AgentRunsTable extends TenantScoped { agent_key: string; trigger: string; status: Generated<string>; input: Generated<Json>; output: Json | null; tokens_in: Generated<number>; tokens_out: Generated<number>; provider: string | null; started_at: Generated<Date>; finished_at: Ts | null }
export interface AgentStepsTable extends TenantScoped { run_id: string; seq: number; kind: string; name: string | null; input: Json | null; output: Json | null; at: Generated<Date> }
export interface ApprovalRequestsTable extends TenantScoped {
  run_id: string; tool: string; args: Json; risk: string; status: Generated<string>; decided_by: string | null; decided_at: Ts | null; created_at: Generated<Date>;
  /** agent | workflow (M18) */
  source: Generated<string>; title: Generated<string | null>; assignee_user_id: Generated<string | null>; assignee_role: Generated<string | null>;
  due_at: TsOpt; node_id: Generated<string | null>; note: Generated<string | null>;
  /** M8 (migration 031) */
  agent_key: Generated<string | null>; summary: Generated<string | null>; edited_args: Generated<Json | null>; result: Generated<Json | null>;
}
export interface IntegrationConfigsTable extends TenantScoped { kind: string; adapter: string; enabled: Generated<boolean>; settings: Generated<Json>; secret_ref: string | null; secret_enc?: string | null; secret_hint?: string | null; updated_at: Generated<Date>; last_check?: Json | null }
export interface OutboxTable extends TenantScoped { topic: string; key: string; payload: Json; created_at: Generated<Date>; published_at: Ts | null }
/** M12c: nhật ký webhook (không chứa nội dung tin, SĐT) */
export interface WebhookLogsTable extends TenantScoped { kind: string; adapter: string; event: string | null; result: string; error: string | null; ref: string | null; received_at: Generated<Date> }
export interface ProcessedEventsTable { tenant_id: string; consumer: string; event_id: string; processed_at: Generated<Date> }

export interface Database {
  tenants: TenantsTable;
  industry_pack_applications: IndustryPackApplicationsTable;
  sample_batches: SampleBatchesTable;
  sample_records: SampleRecordsTable;
  unit_holds: UnitHoldsTable;
  re_projects: ReProjectsTable;
  re_blocks: ReBlocksTable;
  re_price_versions: RePriceVersionsTable;
  re_price_items: RePriceItemsTable;
  re_payment_plans: RePaymentPlansTable;
  re_discounts: ReDiscountsTable;
  re_price_sheets: RePriceSheetsTable;
  re_transactions: ReTransactionsTable;
  re_txn_events: ReTxnEventsTable;
  re_txn_documents: ReTxnDocumentsTable;
  re_txn_payments: ReTxnPaymentsTable;
  re_unit_queue: ReUnitQueueTable;
  re_contract_templates: ReContractTemplatesTable;
  accounts: AccountsTable;
  service_keys: ServiceKeysTable;
  branches: BranchesTable;
  teams: TeamsTable;
  handovers: HandoversTable;
  users: UsersTable;
  roles: RolesTable;
  companies: CompaniesTable;
  contacts: ContactsTable;
  contact_identities: ContactIdentitiesTable;
  segments: SegmentsTable;
  duplicate_candidates: DuplicateCandidatesTable;
  contact_merges: ContactMergesTable;
  timeline_events: TimelineEventsTable;
  leads: LeadsTable;
  sales_reasons: SalesReasonsTable;
  lead_assignment_rules: LeadAssignmentRulesTable;
  pipelines: PipelinesTable;
  pipeline_stages: PipelineStagesTable;
  deals: DealsTable;
  deal_items: DealItemsTable;
  deal_stage_history: DealStageHistoryTable;
  products: ProductsTable;
  product_categories: ProductCategoriesTable;
  stock_levels: StockLevelsTable;
  stock_movements: StockMovementsTable;
  orders: OrdersTable;
  order_status_history: OrderStatusHistoryTable;
  quotes: QuotesTable;
  quote_items: QuoteItemsTable;
  order_items: OrderItemsTable;
  payments: PaymentsTable;
  conversation_reads: ConversationReadsTable;
  inbox_labels: InboxLabelsTable;
  conversation_labels: ConversationLabelsTable;
  canned_responses: CannedResponsesTable;
  inbox_settings: InboxSettingsTable;
  payment_requests: PaymentRequestsTable;
  bank_transactions: BankTransactionsTable;
  tasks: TasksTable;
  task_types: TaskTypesTable;
  task_recurrences: TaskRecurrencesTable;
  appointments: AppointmentsTable;
  customer_notifications: CustomerNotificationsTable;
  calls: CallsTable;
  sms_templates: SmsTemplatesTable;
  sms_messages: SmsMessagesTable;
  email_templates: EmailTemplatesTable;
  email_messages: EmailMessagesTable;
  campaigns: CampaignsTable;
  campaign_recipients: CampaignRecipientsTable;
  surveys: SurveysTable;
  survey_responses: SurveyResponsesTable;
  tickets: TicketsTable;
  ticket_events: TicketEventsTable;
  marketplace_shops: MarketplaceShopsTable;
  marketplace_products: MarketplaceProductsTable;
  marketplace_orders: MarketplaceOrdersTable;
  invoices: InvoicesTable;
  channel_accounts: ChannelAccountsTable;
  meta_platform_routes: { adapter: string; external_id: string; app_id: string; owner_tenant_id: string };
  zalo_platform_routes: { oa_id: string; app_id: string; owner_tenant_id: string };
  conversations: ConversationsTable;
  messages: MessagesTable;
  consents: ConsentsTable;
  data_subject_requests: DataSubjectRequestsTable;
  data_access_logs: DataAccessLogsTable;
  workflows: WorkflowsTable;
  workflow_versions: WorkflowVersionsTable;
  workflow_runs: WorkflowRunsTable;
  workflow_step_runs: WorkflowStepRunsTable;
  workflow_timers: WorkflowTimersTable;
  notifications: NotificationsTable;
  audit_logs: AuditLogsTable;
  custom_field_defs: CustomFieldDefsTable;
  attachments: AttachmentsTable;
  attachment_blobs: AttachmentBlobsTable;
  agent_configs: AgentConfigsTable;
  knowledge_docs: KnowledgeDocsTable;
  agent_runs: AgentRunsTable;
  agent_steps: AgentStepsTable;
  approval_requests: ApprovalRequestsTable;
  integration_configs: IntegrationConfigsTable;
  webhook_logs: WebhookLogsTable;
  outbox: OutboxTable;
  processed_events: ProcessedEventsTable;
}
