import { Body, Controller, Get, HttpCode, Inject, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { decide, ticketTriagePrompt } from '@crm/agent-core';
import { hasPermission, type Principal } from '@crm/auth';
import type { AutonomyLevel } from '@crm/contracts';
import type { Db, Tx } from '@crm/db';
import {
  addTicketComment, assertAgentBudget, changeTicketStatus, contactInScope, refundTicket, TicketRefundInput, contactTickets, createTicket, finishRun, getTicket, getTicketSettings, invalid, knowledgeFor,
  ListQuery, listTickets, notFound, parseAiTriage, saveTicketTriage, startRun, TicketCommentInput, TicketFilter, TicketInput, ticketAiContext, ticketReport, TicketReportQuery,
  TicketSettings, TicketStatusInput, updateTicket, UpdateTicketInput, updateTicketSettings,
} from '@crm/domain';
import type { ChatGateway } from '@crm/llm';
import { accessOf, actorOf, ApiDoc, Auth, DB, RequirePermission } from '@crm/nest-common';
import { z } from 'zod';
import { TenantController } from './base.js';
import { listQueryWith } from './schemas.js';
import { LLM } from '../tokens.js';

const uuid = z.string().uuid();
export const SUPPORT_AGENT_KEY = 'support';

/** M11 Ticket CSKH: khiếu nại, đổi trả, hoàn tiền, bảo hành; SLA; A6 gợi ý phân loại và câu trả lời. */
@Controller()
export class TicketsController extends TenantController {
  constructor(@Inject(DB) db: Db, @Inject(LLM) private readonly llm: ChatGateway) { super(db); }

  @Get('tickets') @RequirePermission('ticket:read')
  @ApiDoc({ summary: 'Danh sách ticket (status=active|new|open|pending|resolved|closed|all; assignee=me|none|<id>; sla=breached|at_risk)', query: listQueryWith(TicketFilter.shape) })
  list(@Auth() p: Principal, @Query() query: Record<string, string>) {
    return this.tx(p, (tx) => listTickets(tx, ListQuery.parse(query), TicketFilter.parse(query), accessOf(p), p.userId));
  }

  @Post('tickets') @RequirePermission('ticket:write')
  @ApiDoc({ summary: 'Tạo ticket (loại, ưu tiên trống thì tự phân loại theo từ khóa; hạn SLA theo giờ làm việc)', body: TicketInput })
  create(@Auth() p: Principal, @Body() body: unknown) {
    return this.tx(p, (tx) => createTicket(tx, p.tenantId, body, actorOf(p), { access: accessOf(p) }));
  }

  @Get('tickets/report') @RequirePermission('report:read')
  @ApiDoc({ summary: 'Báo cáo CSKH: số ticket, tỷ lệ đạt SLA, thời gian phản hồi và xử lý, theo loại, nhóm lỗi, người xử lý', query: TicketReportQuery })
  report(@Auth() p: Principal, @Query() q: Record<string, string>) {
    return this.tx(p, (tx) => ticketReport(tx, q));
  }

  @Get('tickets/settings') @RequirePermission('ticket:read')
  @ApiDoc({ summary: 'Cài đặt SLA ticket theo ưu tiên (phút làm việc)' })
  settings(@Auth() p: Principal) {
    return this.tx(p, (tx) => getTicketSettings(tx));
  }

  @Put('tickets/settings') @RequirePermission('ticket:manage')
  @ApiDoc({ summary: 'Sửa cài đặt SLA ticket', body: TicketSettings })
  saveSettings(@Auth() p: Principal, @Body() body: unknown) {
    return this.tx(p, (tx) => updateTicketSettings(tx, p.tenantId, body, actorOf(p)));
  }

  @Get('tickets/:id') @RequirePermission('ticket:read')
  @ApiDoc({ summary: 'Chi tiết ticket: diễn biến, đơn gắn kèm, trạng thái SLA' })
  get(@Auth() p: Principal, @Param('id') id: string) {
    return this.tx(p, (tx) => getTicket(tx, uuid.parse(id), accessOf(p)));
  }

  @Patch('tickets/:id') @RequirePermission('ticket:write')
  @ApiDoc({ summary: 'Sửa ticket: loại, ưu tiên (tính lại hạn SLA), nhóm lỗi, người xử lý', body: UpdateTicketInput })
  update(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    return this.tx(p, (tx) => updateTicket(tx, p.tenantId, uuid.parse(id), body, actorOf(p), { access: accessOf(p) }));
  }

  @Post('tickets/:id/comments') @RequirePermission('ticket:write') @HttpCode(200)
  @ApiDoc({ summary: 'Ghi chú nội bộ hoặc trả lời khách (qua hội thoại gắn với ticket nếu có)', body: TicketCommentInput })
  comment(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    const b = TicketCommentInput.parse(body);
    if (!b.internal && !hasPermission(p, 'conversation:reply')) throw invalid('Anh/chị không có quyền trả lời khách');
    return this.tx(p, (tx) => addTicketComment(tx, p.tenantId, uuid.parse(id), b, actorOf(p), { access: accessOf(p) }));
  }

  @Post('tickets/:id/refund') @RequirePermission('payment:refund') @HttpCode(200)
  @ApiDoc({ summary: 'Hoàn tiền cho khách ngay trên ticket (kế toán, chủ cửa hàng); tiền hoàn cộng vào báo cáo ticket', body: TicketRefundInput })
  refund(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    return this.tx(p, (tx) => refundTicket(tx, p.tenantId, uuid.parse(id), body, actorOf(p), { access: accessOf(p) }));
  }

  @Post('tickets/:id/status') @RequirePermission('ticket:write') @HttpCode(200)
  @ApiDoc({ summary: 'Đổi trạng thái: xử lý xong (ghi cách xử lý, hoàn tiền nếu có quyền), đóng, mở lại', body: TicketStatusInput })
  status(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    return this.tx(p, (tx) => changeTicketStatus(tx, p.tenantId, uuid.parse(id), body, actorOf(p), { access: accessOf(p), canRefund: hasPermission(p, 'payment:refund') }));
  }

  @Get('contacts/:id/tickets') @RequirePermission('ticket:read')
  @ApiDoc({ summary: 'Ticket của một khách' })
  byContact(@Auth() p: Principal, @Param('id') id: string) {
    return this.tx(p, async (tx) => {
      if (!(await contactInScope(tx, uuid.parse(id), accessOf(p)))) throw notFound('khách hàng');
      return contactTickets(tx, id);
    });
  }

  /** A6: AI đọc ticket, gợi ý loại, ưu tiên, nhóm lỗi và câu trả lời. Không tự đổi ticket, không gửi khách. */
  @Post('tickets/:id/ai-triage') @RequirePermission('ticket:write') @HttpCode(200)
  @ApiDoc({ summary: 'AI (agent CSKH A6) gợi ý phân loại và câu trả lời cho ticket (agent phải bật)' })
  async aiTriage(@Auth() p: Principal, @Param('id') id: string) {
    const tid = uuid.parse(id);
    const prep = await this.tx(p, async (tx: Tx) => {
      const cfg = await tx.selectFrom('agent_configs').select(['autonomy', 'persona', 'goal']).where('agent_key', '=', SUPPORT_AGENT_KEY).executeTakeFirst();
      if (decide((cfg?.autonomy ?? 'off') as AutonomyLevel, 'read', true) !== 'execute') throw invalid('Agent CSKH đang tắt. Bật agent CSKH (A6) ở trang Agent AI rồi thử lại.');
      await assertAgentBudget(tx, SUPPORT_AGENT_KEY);
      const ctx = await ticketAiContext(tx, tid, accessOf(p));
      const tenant = await tx.selectFrom('tenants').select(['name', 'plan']).executeTakeFirstOrThrow();
      const knowledge = await knowledgeFor(tx, `${ctx.ticket.subject} ${ctx.ticket.description ?? ''}`);
      const run = await startRun(tx, p.tenantId, SUPPORT_AGENT_KEY, 'ticket.triage', { ticketId: tid, userId: p.userId });
      return { ctx, tenant, persona: cfg?.persona ?? '', goal: cfg?.goal ?? '', knowledge, runId: run.id };
    });
    let text = '', error: string | undefined, provider: string | undefined, usage = { inputTokens: 0, outputTokens: 0 };
    try {
      const res = await this.llm.chat({
        tenantId: p.tenantId, task: 'copilot', temperature: 0.2, maxTokens: 600, timeoutMs: 30_000,
        messages: [
          { role: 'system', content: ticketTriagePrompt({ shopName: prep.tenant.name, knowledge: prep.knowledge, persona: prep.persona, goal: prep.goal }) },
          { role: 'user', content: prep.ctx.text },
        ],
      }, prep.tenant.plan);
      text = res.message.content; provider = res.provider; usage = res.usage;
    } catch (e) { error = (e as Error).message; }
    const triage = text ? parseAiTriage(text) : null;
    return this.tx(p, async (tx) => {
      await finishRun(tx, p.tenantId, prep.runId, {
        status: triage ? 'completed' : 'failed', output: triage ? { triage } : { error: error ?? 'AI trả về sai định dạng', text }, tokensIn: usage.inputTokens, tokensOut: usage.outputTokens, provider,
        steps: [{ seq: 1, kind: 'llm', name: 'ticket.triage', input: {}, output: triage ? { triage } : { error: error ?? 'sai định dạng' } }],
      });
      if (!triage) throw invalid('Trợ lý AI đang bận, anh/chị thử lại sau.');
      await saveTicketTriage(tx, p.tenantId, tid, triage, { type: 'agent', id: SUPPORT_AGENT_KEY });
      return triage;
    });
  }
}
