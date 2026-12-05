import { Body, Controller, ForbiddenException, Get, Inject, Param, Post, Query } from '@nestjs/common';
import type { Principal } from '@crm/auth';
import { ChannelKind } from '@crm/contracts';
import { contactInScope, conversationMessages, conversationWindow, getAttachment, invalid, listConversations, notFound, recordInbound, requestReply, resendMessage, sendDraft, type MessageAttachment } from '@crm/domain';
import { accessOf, actorOf, Auth, CONFIG, RequirePermission, type AppConfig } from '@crm/nest-common';
import { DB } from '@crm/nest-common';
import type { Db } from '@crm/db';
import { z } from 'zod';
import { TenantController } from './base.js';
import { publicFileUrl } from '../file-links.js';
import type { Tx } from '@crm/db';

@Controller()
export class ConversationsController extends TenantController {
  constructor(@Inject(DB) db: Db, @Inject(CONFIG) private readonly cfg: AppConfig) { super(db); }

  @Get('conversations') @RequirePermission('conversation:read')
  list(@Auth() p: Principal, @Query('status') status?: string) {
    return this.tx(p, (tx) => listConversations(tx, { status }, accessOf(p)));
  }

  private async scoped(tx: Tx, p: Principal, id: string) {
    const c = await tx.selectFrom('conversations').selectAll().where('id', '=', id).executeTakeFirst();
    if (!c || !(await contactInScope(tx, c.contact_id, accessOf(p)))) throw notFound('hội thoại');
    return c;
  }

  @Get('conversations/:id') @RequirePermission('conversation:read')
  detail(@Auth() p: Principal, @Param('id') id: string) {
    return this.tx(p, async (tx) => {
      const c = await this.scoped(tx, p, id);
      const acc = c.channel_account_id ? await tx.selectFrom('channel_accounts').select(['id', 'name', 'status', 'last_error']).where('id', '=', c.channel_account_id).executeTakeFirst() : null;
      return { ...c, account: acc ?? null, window: await conversationWindow(tx, c, true) };
    });
  }

  @Get('conversations/:id/messages') @RequirePermission('conversation:read')
  messages(@Auth() p: Principal, @Param('id') id: string) {
    return this.tx(p, async (tx) => {
      await this.scoped(tx, p, id);
      return conversationMessages(tx, id);
    });
  }

  /** Nhân viên trả lời (chữ và/hoặc tệp đã tải lên hội thoại): agent sẽ nhường hội thoại này trong 30 phút. */
  @Post('conversations/:id/reply') @RequirePermission('conversation:reply')
  reply(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    const b = z.object({ text: z.string().max(4000).default(''), attachmentIds: z.array(z.string().uuid()).max(10).default([]) }).parse(body);
    return this.tx(p, async (tx) => {
      await this.scoped(tx, p, id);
      const attachments: MessageAttachment[] = [];
      for (const aid of b.attachmentIds) {
        const a = await getAttachment(tx, aid);
        if (a.entity !== 'conversation' || a.entity_id !== id) throw invalid('Tệp không thuộc hội thoại này');
        attachments.push({
          type: a.content_type.startsWith('image/') ? 'image' : 'file', attachmentId: a.id, name: a.file_name, size: Number(a.size_bytes), mime: a.content_type,
          url: publicFileUrl(this.cfg, p.tenantId, a),
        });
      }
      return requestReply(tx, p.tenantId, id, b.text, actorOf(p), { attachments });
    });
  }

  /** Gửi lại tin lỗi (sau khi kết nối lại kênh). */
  @Post('messages/:id/resend') @RequirePermission('conversation:reply')
  resend(@Auth() p: Principal, @Param('id') id: string) {
    return this.tx(p, async (tx) => {
      const m = await tx.selectFrom('messages').select('conversation_id').where('id', '=', id).executeTakeFirst();
      if (!m) throw notFound('tin nhắn');
      await this.scoped(tx, p, m.conversation_id);
      return resendMessage(tx, p.tenantId, id, actorOf(p));
    });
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
    const b = z.object({ channel: ChannelKind.default('zalo'), externalUserId: z.string().default('demo-khach-1'), displayName: z.string().optional(), text: z.string().min(1), accountExternalId: z.string().optional() }).parse(body);
    return this.tx(p, (tx) => recordInbound(tx, p.tenantId, { channel: b.channel, externalUserId: b.externalUserId, externalMessageId: `sim-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, text: b.text, displayName: b.displayName, accountExternalId: b.accountExternalId }));
  }
}
