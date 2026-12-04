import { Body, Controller, ForbiddenException, Get, Inject, Param, Post, Query } from '@nestjs/common';
import type { Principal } from '@crm/auth';
import { ChannelKind } from '@crm/contracts';
import { contactInScope, conversationMessages, listConversations, notFound, recordInbound, requestReply, sendDraft } from '@crm/domain';
import { accessOf, actorOf, Auth, CONFIG, RequirePermission, type AppConfig } from '@crm/nest-common';
import { DB } from '@crm/nest-common';
import type { Db } from '@crm/db';
import { z } from 'zod';
import { TenantController } from './base.js';

@Controller()
export class ConversationsController extends TenantController {
  constructor(@Inject(DB) db: Db, @Inject(CONFIG) private readonly cfg: AppConfig) { super(db); }

  @Get('conversations') @RequirePermission('conversation:read')
  list(@Auth() p: Principal, @Query('status') status?: string) {
    return this.tx(p, (tx) => listConversations(tx, { status }, accessOf(p)));
  }

  @Get('conversations/:id/messages') @RequirePermission('conversation:read')
  messages(@Auth() p: Principal, @Param('id') id: string) {
    return this.tx(p, async (tx) => {
      const c = await tx.selectFrom('conversations').select('contact_id').where('id', '=', id).executeTakeFirst();
      if (!c || !(await contactInScope(tx, c.contact_id, accessOf(p)))) throw notFound('hội thoại');
      return conversationMessages(tx, id);
    });
  }

  /** Nhân viên trả lời: agent sẽ nhường hội thoại này trong 30 phút. */
  @Post('conversations/:id/reply') @RequirePermission('conversation:reply')
  reply(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    const { text } = z.object({ text: z.string().min(1).max(2000) }).parse(body);
    return this.tx(p, (tx) => requestReply(tx, p.tenantId, id, text, actorOf(p)));
  }

  @Post('conversations/:id/status') @RequirePermission('conversation:reply')
  status(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    const { status } = z.object({ status: z.enum(['open', 'pending', 'closed']) }).parse(body);
    return this.tx(p, (tx) => tx.updateTable('conversations').set({ status, assignee_id: p.userId }).where('id', '=', id).execute()).then(() => ({ ok: true }));
  }

  /** Duyệt bản nháp của agent (có thể sửa) rồi gửi. */
  @Post('messages/:id/send-draft') @RequirePermission('conversation:reply')
  sendDraft(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    const { text } = z.object({ text: z.string().min(1).max(2000).optional() }).parse(body ?? {});
    return this.tx(p, (tx) => sendDraft(tx, p.tenantId, id, actorOf(p), text));
  }

  /** Chỉ dev/demo: giả lập khách nhắn tin qua kênh để thử agent mà không cần Zalo OA thật. */
  @Post('dev/simulate-inbound') @RequirePermission('conversation:reply')
  simulate(@Auth() p: Principal, @Body() body: unknown) {
    if (this.cfg.APP_ENV === 'production') throw new ForbiddenException();
    const b = z.object({ channel: ChannelKind.default('zalo'), externalUserId: z.string().default('demo-khach-1'), displayName: z.string().optional(), text: z.string().min(1) }).parse(body);
    return this.tx(p, (tx) => recordInbound(tx, p.tenantId, { channel: b.channel, externalUserId: b.externalUserId, externalMessageId: `sim-${Date.now()}`, text: b.text, displayName: b.displayName }));
  }
}
