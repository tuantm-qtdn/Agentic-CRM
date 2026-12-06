import { Body, Controller, Delete, ForbiddenException, Get, Inject, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { hasPermission, type Principal } from '@crm/auth';
import { ChannelKind } from '@crm/contracts';
import {
  json,
  heartbeat, isOnDuty, PresenceInput, setPresence,
  addNote, aiActiveByAccount, assignConversation, claimConversation, closeConversation, conversationMessages, conversationWindow, deleteCanned, deleteInboxSettings, getAttachment,
  inboxCounts, inboxScope, invalid, listCanned, listInbox, listInboxSettings, listLabels, markConversationRead, notFound, recordInbound, renderCanned, reopenConversation,
  requestReply, resendMessage, returnToAi, saveCanned, saveInboxSettings, saveLabel, sendDraft, setConversationLabels, takeOver, type MessageAttachment,
  AssignInput, CannedInput, InboxQuery, InboxSettings, LabelInput, NoteInput,
} from '@crm/domain';
import { accessOf, actorOf, ApiDoc, Auth, CONFIG, RequirePermission, type AppConfig } from '@crm/nest-common';
import { DB } from '@crm/nest-common';
import type { Db } from '@crm/db';
import { z } from 'zod';
import { TenantController } from './base.js';
import { fetchInboundMedia } from '@crm/workers';
import type { IntegrationRegistry } from '@crm/integrations';
import { createLogger } from '@crm/observability';
import { fileStores } from '../files.js';
import { INTEGRATIONS } from '../tokens.js';

const mediaStores = fileStores();
const mediaLog = createLogger('inbound-media');
import { publicFileUrl } from '../file-links.js';
import type { Tx } from '@crm/db';

@Controller()
export class ConversationsController extends TenantController {
  constructor(@Inject(DB) db: Db, @Inject(CONFIG) private readonly cfg: AppConfig, @Inject(INTEGRATIONS) private readonly reg: IntegrationRegistry) { super(db); }

  /** Danh sách hộp thư: tab Của tôi, Chưa giao, Tất cả; lọc kênh, trạng thái, người phụ trách, nhãn, chưa đọc, quá hạn; tìm tên, SĐT, nội dung. */
  @Get('conversations') @RequirePermission('conversation:read')
  @ApiDoc({ summary: 'Danh sách hội thoại có lọc, tìm, phân trang (before = last_message_at của dòng cuối)', query: InboxQuery })
  list(@Auth() p: Principal, @Query() query: Record<string, string>) {
    return this.tx(p, (tx) => listInbox(tx, query, p.userId, accessOf(p)));
  }

  @Get('inbox/counts') @RequirePermission('conversation:read')
  @ApiDoc({ summary: 'Số hội thoại của tôi có tin chưa đọc, chưa giao, quá hạn (badge menu)' })
  counts(@Auth() p: Principal) {
    return this.tx(p, (tx) => inboxCounts(tx, p.userId, accessOf(p)));
  }

  /** Hội thoại trong phạm vi hộp thư (I02) của người xem. */
  private async scoped(tx: Tx, p: Principal, id: string) {
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw notFound('hội thoại');
    const c = await tx.selectFrom('conversations').innerJoin('contacts', 'contacts.id', 'conversations.contact_id').selectAll('conversations')
      .where('conversations.id', '=', id).where(inboxScope(accessOf(p))).executeTakeFirst();
    if (!c) throw notFound('hội thoại');
    return c;
  }
  private manage(p: Principal) { return hasPermission(p, 'conversation:manage'); }

  @Get('conversations/:id') @RequirePermission('conversation:read')
  detail(@Auth() p: Principal, @Param('id') id: string) {
    return this.tx(p, async (tx) => {
      const c = await this.scoped(tx, p, id);
      const acc = c.channel_account_id ? await tx.selectFrom('channel_accounts').select(['id', 'name', 'status', 'last_error']).where('id', '=', c.channel_account_id).executeTakeFirst() : null;
      const labels = await tx.selectFrom('conversation_labels').innerJoin('inbox_labels', 'inbox_labels.id', 'conversation_labels.label_id')
        .select(['inbox_labels.id', 'inbox_labels.name', 'inbox_labels.color']).where('conversation_labels.conversation_id', '=', id).execute();
      const assignee = c.assignee_id ? await tx.selectFrom('users').select(['id', 'full_name']).where('id', '=', c.assignee_id).executeTakeFirst() : null;
      const aiOn = await aiActiveByAccount(tx, [c.channel_account_id]);
      return { ...c, ai_active: aiOn(c.channel_account_id), account: acc ?? null, assignee: assignee ?? null, labels, window: await conversationWindow(tx, c, true) };
    });
  }

  @Get('conversations/:id/messages') @RequirePermission('conversation:read')
  messages(@Auth() p: Principal, @Param('id') id: string, @Query('before') before?: string) {
    const b = before ? z.string().datetime().parse(before) : undefined;
    return this.tx(p, async (tx) => {
      await this.scoped(tx, p, id);
      return conversationMessages(tx, id, 100, b ? new Date(b) : undefined);
    });
  }

  @Post('conversations/:id/read') @RequirePermission('conversation:read')
  read(@Auth() p: Principal, @Param('id') id: string) {
    return this.tx(p, async (tx) => { await this.scoped(tx, p, id); return markConversationRead(tx, p.tenantId, id, p.userId); });
  }

  /** Giao/chuyển cho người khác cần quyền điều phối; người đang giữ hội thoại được chuyển cho đồng nghiệp. */
  @Post('conversations/:id/assign') @RequirePermission('conversation:reply')
  @ApiDoc({ summary: 'Giao, chuyển (kèm lý do) hoặc bỏ giao hội thoại', body: AssignInput })
  assign(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    return this.tx(p, async (tx) => {
      const c = await this.scoped(tx, p, id);
      if (!this.manage(p) && c.assignee_id !== p.userId) throw new ForbiddenException('Chỉ người đang giữ hội thoại hoặc người điều phối được chuyển');
      return assignConversation(tx, p.tenantId, id, body, actorOf(p));
    });
  }

  /** M12c: tải lại tệp khách gửi qua WhatsApp, Telegram khi lần trước lỗi */
  @Post('conversations/:id/messages/:messageId/media/retry') @RequirePermission('conversation:read')
  @ApiDoc({ summary: 'Thử tải lại tệp khách gửi (WhatsApp, Telegram)' })
  async retryMedia(@Auth() p: Principal, @Param('id') id: string, @Param('messageId') messageId: string) {
    await this.tx(p, async (tx) => {
      await this.scoped(tx, p, id);
      const m = await tx.selectFrom('messages').select(['id', 'attachments']).where('id', '=', messageId).where('conversation_id', '=', id).executeTakeFirst();
      if (!m) throw notFound('tin nhắn');
      const atts = ((m.attachments ?? []) as unknown as MessageAttachment[]).map(({ error: _e, ...a }) => a);
      await tx.updateTable('messages').set({ attachments: json(atts) }).where('id', '=', messageId).execute();
    });
    const loaded = await fetchInboundMedia({ db: this.db, integrations: this.reg, log: mediaLog, fileStore: mediaStores.forWrite() }, p.tenantId, messageId);
    return { loaded };
  }

  @Post('conversations/:id/claim') @RequirePermission('conversation:reply')
  claim(@Auth() p: Principal, @Param('id') id: string) {
    return this.tx(p, async (tx) => { await this.scoped(tx, p, id); return claimConversation(tx, p.tenantId, id, actorOf(p)); });
  }

  @Post('conversations/:id/take-over') @RequirePermission('conversation:reply')
  takeOver(@Auth() p: Principal, @Param('id') id: string) {
    return this.tx(p, async (tx) => { await this.scoped(tx, p, id); return takeOver(tx, p.tenantId, id, actorOf(p)); });
  }

  @Post('conversations/:id/return-to-ai') @RequirePermission('conversation:reply')
  returnToAi(@Auth() p: Principal, @Param('id') id: string) {
    return this.tx(p, async (tx) => { await this.scoped(tx, p, id); return returnToAi(tx, p.tenantId, id, actorOf(p)); });
  }

  @Post('conversations/:id/close') @RequirePermission('conversation:reply')
  close(@Auth() p: Principal, @Param('id') id: string) {
    return this.tx(p, async (tx) => { await this.scoped(tx, p, id); return closeConversation(tx, p.tenantId, id, actorOf(p)); });
  }

  @Post('conversations/:id/reopen') @RequirePermission('conversation:reply')
  reopen(@Auth() p: Principal, @Param('id') id: string) {
    return this.tx(p, async (tx) => { await this.scoped(tx, p, id); return reopenConversation(tx, p.tenantId, id, actorOf(p)); });
  }

  @Post('conversations/:id/notes') @RequirePermission('conversation:reply')
  @ApiDoc({ summary: 'Ghi chú nội bộ (khách không thấy), nhắc đồng nghiệp bằng mentions', body: NoteInput })
  note(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    return this.tx(p, async (tx) => { await this.scoped(tx, p, id); return addNote(tx, p.tenantId, id, body, actorOf(p)); });
  }

  @Put('conversations/:id/labels') @RequirePermission('conversation:reply')
  labels(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    const { labelIds } = z.object({ labelIds: z.array(z.string().uuid()).max(20) }).parse(body);
    return this.tx(p, async (tx) => { await this.scoped(tx, p, id); return setConversationLabels(tx, p.tenantId, id, labelIds, actorOf(p)); });
  }

  /** Điền biến của mẫu trả lời cho hội thoại này. */
  @Post('conversations/:id/render-canned') @RequirePermission('conversation:reply')
  render(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    const { cannedId } = z.object({ cannedId: z.string().uuid() }).parse(body);
    return this.tx(p, async (tx) => {
      await this.scoped(tx, p, id);
      const c = (await listCanned(tx, p.userId, p.branchId)).find((x) => x.id === cannedId);
      if (!c) throw notFound('mẫu trả lời');
      return renderCanned(tx, id, c.body, p.userId);
    });
  }

  // ---- Nhãn, mẫu trả lời, cấu hình hộp thư ----

  /** Đồng nghiệp đang hoạt động (để giao, chuyển, nhắc @) và các nhóm. */
  @Get('inbox/people') @RequirePermission('conversation:read')
  people(@Auth() p: Principal) {
    return this.tx(p, async (tx) => ({
      users: (await tx.selectFrom('users').select(['id', 'full_name', 'branch_id', 'team_id', 'role', 'presence', 'last_seen_at']).where('status', 'not in', ['locked', 'left', 'expired'])
        .where('role', 'not in', ['agent', 'workflow']).orderBy('full_name').execute()).map(({ presence, last_seen_at, ...u }) => ({ ...u, onDuty: isOnDuty({ presence, last_seen_at }) })),
      teams: await tx.selectFrom('teams').select(['id', 'name', 'branch_id']).orderBy('name').execute(),
    }));
  }

  /** M12c: trạng thái trực của tôi. Web gửi tín hiệu mỗi phút khi đang mở ứng dụng. */
  @Post('inbox/presence/heartbeat') @RequirePermission('conversation:read')
  @ApiDoc({ summary: 'Tín hiệu đang mở ứng dụng (quá 10 phút không có thì coi là vắng)' })
  presenceHeartbeat(@Auth() p: Principal) {
    return this.tx(p, (tx) => heartbeat(tx, p.userId));
  }

  @Put('inbox/presence') @RequirePermission('conversation:read')
  @ApiDoc({ summary: 'Bật Đang trực / Tạm vắng', body: PresenceInput })
  presenceSet(@Auth() p: Principal, @Body() body: unknown) {
    return this.tx(p, (tx) => setPresence(tx, p.tenantId, p.userId, body, actorOf(p)));
  }

  @Get('inbox/labels') @RequirePermission('conversation:read')
  listLabels(@Auth() p: Principal, @Query('all') all?: string) {
    return this.tx(p, (tx) => listLabels(tx, all === '1'));
  }
  @Post('inbox/labels') @RequirePermission('conversation:manage')
  @ApiDoc({ summary: 'Tạo nhãn hội thoại', body: LabelInput })
  createLabel(@Auth() p: Principal, @Body() body: unknown) {
    return this.tx(p, (tx) => saveLabel(tx, p.tenantId, null, body, actorOf(p)));
  }
  @Patch('inbox/labels/:id') @RequirePermission('conversation:manage')
  updateLabel(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    return this.tx(p, (tx) => saveLabel(tx, p.tenantId, id, body, actorOf(p)));
  }

  @Get('inbox/canned') @RequirePermission('conversation:read')
  canned(@Auth() p: Principal) {
    return this.tx(p, (tx) => listCanned(tx, p.userId, p.branchId));
  }
  @Post('inbox/canned') @RequirePermission('conversation:reply')
  @ApiDoc({ summary: 'Tạo mẫu trả lời (mẫu dùng chung cần quyền điều phối)', body: CannedInput })
  createCanned(@Auth() p: Principal, @Body() body: unknown) {
    return this.tx(p, (tx) => saveCanned(tx, p.tenantId, null, body, actorOf(p), this.manage(p)));
  }
  @Put('inbox/canned/:id') @RequirePermission('conversation:reply')
  updateCanned(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    return this.tx(p, (tx) => saveCanned(tx, p.tenantId, id, body, actorOf(p), this.manage(p)));
  }
  @Delete('inbox/canned/:id') @RequirePermission('conversation:reply')
  removeCanned(@Auth() p: Principal, @Param('id') id: string) {
    return this.tx(p, (tx) => deleteCanned(tx, p.tenantId, id, actorOf(p), this.manage(p)));
  }

  @Get('inbox/settings') @RequirePermission('conversation:manage')
  settings(@Auth() p: Principal) {
    return this.tx(p, (tx) => listInboxSettings(tx));
  }
  /** branchId = "common" là cấu hình chung của cửa hàng. */
  @Put('inbox/settings/:branchId') @RequirePermission('conversation:manage')
  @ApiDoc({ summary: 'Lưu cấu hình giao, SLA, tự đóng, mở lại (chung hoặc theo chi nhánh)', body: InboxSettings })
  saveSettings(@Auth() p: Principal, @Param('branchId') branchId: string, @Body() body: unknown) {
    const b = branchId === 'common' ? null : z.string().uuid().parse(branchId);
    return this.tx(p, (tx) => saveInboxSettings(tx, p.tenantId, b, body, actorOf(p)));
  }
  @Delete('inbox/settings/:branchId') @RequirePermission('conversation:manage')
  resetSettings(@Auth() p: Principal, @Param('branchId') branchId: string) {
    return this.tx(p, (tx) => deleteInboxSettings(tx, p.tenantId, z.string().uuid().parse(branchId), actorOf(p)));
  }

  /** Nhân viên trả lời (chữ và/hoặc tệp đã tải lên hội thoại): hội thoại sang chế độ người, AI dừng tới khi trả lại AI. */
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

  /** Duyệt bản nháp của agent (có thể sửa) rồi gửi. */
  @Post('messages/:id/send-draft') @RequirePermission('conversation:reply')
  sendDraft(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    const { text } = z.object({ text: z.string().min(1).max(2000).optional() }).parse(body ?? {});
    return this.tx(p, async (tx) => {
      const m = await tx.selectFrom('messages').select('conversation_id').where('id', '=', id).executeTakeFirst();
      if (!m) throw notFound('bản nháp');
      await this.scoped(tx, p, m.conversation_id);
      return sendDraft(tx, p.tenantId, id, actorOf(p), text);
    });
  }

  /** Chỉ dev/demo: giả lập khách nhắn tin qua kênh để thử agent mà không cần Zalo OA thật. */
  @Post('dev/simulate-inbound') @RequirePermission('conversation:reply')
  simulate(@Auth() p: Principal, @Body() body: unknown) {
    if (this.cfg.APP_ENV === 'production') throw new ForbiddenException();
    const b = z.object({ channel: ChannelKind.default('zalo'), externalUserId: z.string().default('demo-khach-1'), displayName: z.string().optional(), text: z.string().min(1), accountExternalId: z.string().optional() }).parse(body);
    return this.tx(p, (tx) => recordInbound(tx, p.tenantId, { channel: b.channel, externalUserId: b.externalUserId, externalMessageId: `sim-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, text: b.text, displayName: b.displayName, accountExternalId: b.accountExternalId }));
  }
}
