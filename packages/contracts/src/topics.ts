/**
 * Danh sách topic Kafka. Quy ước: <miền>.<thực thể>.<sự kiện>.v<phiên bản>.
 * Xem docs/ARCHITECTURE.md mục 7.2.
 */
export const Topics = {
  IngestWebhookRaw: 'ingest.webhook.raw.v1',
  MessageReceived: 'conversation.message.received.v1',
  MessageSendRequested: 'conversation.message.send.requested.v1',
  MessageSent: 'conversation.message.sent.v1',
  MessageFailed: 'conversation.message.failed.v1',
  /** Hội thoại được giao, chuyển, tiếp quản, trả lại AI, đóng, mở lại, gắn nhãn, ghi chú, quá hạn (data.change) */
  ConversationUpdated: 'conversation.thread.updated.v1',
  ContactChanged: 'crm.contact.changed.v1',
  ContactMerged: 'crm.contact.merged.v1',
  LeadCreated: 'sales.lead.created.v1',
  /** Lead đổi trạng thái hoặc người phụ trách (data.change = 'status' | 'assigned') */
  LeadUpdated: 'sales.lead.updated.v1',
  DealCreated: 'sales.deal.created.v1',
  DealStageChanged: 'sales.deal.stage_changed.v1',
  /** Cơ hội thắng, thua hoặc mở lại (data.status = 'won' | 'lost' | 'open') */
  DealClosed: 'sales.deal.closed.v1',
  OrderCreated: 'commerce.order.created.v1',
  /** Đơn đổi trạng thái (data.from, data.to) */
  OrderStatusChanged: 'commerce.order.status_changed.v1',
  /** Báo giá gửi, chấp nhận hoặc từ chối (data.status) */
  QuoteUpdated: 'commerce.quote.updated.v1',
  PaymentSucceeded: 'payment.txn.succeeded.v1',
  PaymentFailed: 'payment.txn.failed.v1',
  PaymentRefunded: 'payment.txn.refunded.v1',
  /** Tiền về tài khoản nhưng chưa khớp được đơn (cần nhân viên xử lý) */
  /** M12b: sàn báo đơn mới/đổi trạng thái (chỉ có mã đơn) để worker lấy chi tiết từ sàn */
  MarketplaceOrderChanged: 'commerce.marketplace.order_changed.v1',
  /** Mất kết nối sàn hoặc token hết hạn: báo chủ */
  MarketplaceSyncFailed: 'commerce.marketplace.sync_failed.v1',
  /** M12a: hoá đơn điện tử đã phát hành, lỗi, cần điều chỉnh (hoàn tiền, huỷ đơn sau khi đã có hoá đơn) */
  InvoiceIssued: 'invoice.document.issued.v1',
  InvoiceFailed: 'invoice.document.failed.v1',
  InvoiceAdjustmentRequested: 'invoice.document.adjustment_requested.v1',
  /** Cửa hàng chọn tự phát hành khi thu đủ: worker gọi nhà cung cấp hoá đơn */
  InvoiceIssueRequested: 'invoice.document.issue_requested.v1',
  BankTransactionUnmatched: 'payment.bank_txn.unmatched.v1',
  VoiceCallStarted: 'voice.call.started.v1',
  VoiceCallEnded: 'voice.call.ended.v1',
  VoiceCallMissed: 'voice.call.missed.v1',
  /** Khách hoặc nhân viên đã nhấc máy (popup cập nhật trạng thái) */
  VoiceCallAnswered: 'voice.call.answered.v1',
  SmsStatus: 'sms.message.status.v1',
  /** Tin SMS đã vào hàng gửi (worker gọi adapter SMS) */
  SmsSendRequested: 'sms.message.send_requested.v1',
  EmailEvent: 'email.message.event.v1',
  /** Email đã vào hàng gửi (worker gọi adapter email) */
  EmailSendRequested: 'email.message.send_requested.v1',
  AgentRunRequested: 'agent.run.requested.v1',
  AgentStepCompleted: 'agent.step.completed.v1',
  AgentApprovalRequested: 'agent.approval.requested.v1',
  SchedulerTick: 'scheduler.tick.v1',
  AuditEvent: 'audit.event.v1',
  UserInvited: 'iam.user.invited.v1',
  UserLeft: 'iam.user.left.v1',
  TenantCreated: 'iam.tenant.created.v1',
  IndustryPackApplied: 'iam.tenant.industry_pack_applied.v1',
  SampleDataLoaded: 'iam.tenant.sample_loaded.v1',
  SampleDataCleared: 'iam.tenant.sample_cleared.v1',
  UnitHoldChanged: 'commerce.unit_hold.changed.v1',
  /** BĐS 4: giao dịch căn đổi mốc, đổi căn, chuyển nhượng, huỷ (data.change) */
  ReTxnChanged: 'commerce.re_txn.changed.v1',
  TaskCreated: 'work.task.created.v1',
  TaskAssigned: 'work.task.assigned.v1',
  TaskCompleted: 'work.task.completed.v1',
  TaskCancelled: 'work.task.cancelled.v1',
  TicketCreated: 'support.ticket.created.v1',
  /** Ticket đổi trạng thái, người xử lý, ưu tiên (data.change = 'status' | 'assigned' | 'priority') */
  TicketUpdated: 'support.ticket.updated.v1',
  /** Ticket trễ hạn SLA (data.sla = 'first_response' | 'resolve') */
  TicketSlaBreached: 'support.ticket.sla_breached.v1',
  AppointmentBooked: 'work.appointment.booked.v1',
  AppointmentChanged: 'work.appointment.changed.v1',
  CustomerNotificationRequested: 'messaging.customer_notification.requested.v1',
  ComplianceErasureRequested: 'compliance.erasure.requested.v1',
  ConsentGranted: 'compliance.consent.granted.v1',
  ConsentWithdrawn: 'compliance.consent.withdrawn.v1',
  ContactAnonymized: 'compliance.contact.anonymized.v1',
  DsrCreated: 'compliance.dsr.created.v1',
  DsrOverdue: 'compliance.dsr.overdue.v1',
  DsrCompleted: 'compliance.dsr.completed.v1',
  WorkflowPublished: 'automation.workflow.published.v1',
  WorkflowRunStarted: 'automation.workflow.run_started.v1',
  WorkflowRunCompleted: 'automation.workflow.run_completed.v1',
  WorkflowRunFailed: 'automation.workflow.run_failed.v1',
} as const;

export type Topic = (typeof Topics)[keyof typeof Topics];

export const ALL_TOPICS: Topic[] = Object.values(Topics);

export const retryTopic = (topic: string, attempt: number): string => `${topic}.retry.${attempt}`;
export const dlqTopic = (topic: string): string => `${topic}.dlq`;
