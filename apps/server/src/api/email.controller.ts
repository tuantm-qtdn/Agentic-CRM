import { Body, Controller, Get, Header, Inject, NotFoundException, Param, Patch, Post, Query, Redirect, StreamableFile } from '@nestjs/common';
import type { Principal } from '@crm/auth';
import { withTenant, type Db } from '@crm/db';
import {
  checkEmailDomain, contactEmails, contactInScope, createEmailTemplate, createUnsubscribeToken, EmailFilter, emailStats, EmailTemplateInput, getEmail, listEmails,
  listEmailTemplates, ListQuery, notFound, queueEmail, recordEmailClick, recordEmailOpen, renderEmailText, SendEmailInput, textToHtml, updateEmailTemplate,
  UpdateEmailTemplateInput, type EmailLinks,
} from '@crm/domain';
import type { EmailProvider, IntegrationRegistry } from '@crm/integrations';
import { accessOf, actorOf, ApiDoc, Auth, CONFIG, DB, Public, RequirePermission, type AppConfig } from '@crm/nest-common';
import { resolveAdapter } from '@crm/workers';
import { promises as dns } from 'node:dns';
import { z } from 'zod';
import { TenantController } from './base.js';
import { API_PREFIX } from './openapi.js';
import { unsubscribeSecret } from './privacy.controller.js';
import { INTEGRATIONS } from '../tokens.js';

const uuid = z.string().uuid();
const Preview = z.object({ subject: z.string().max(200).default(''), body: z.string().max(50_000).default(''), text: z.string().max(20_000).optional(), params: z.record(z.string(), z.union([z.string(), z.number()])).default({}) });
const Range = z.object({ from: z.coerce.date(), to: z.coerce.date() });
const DomainQ = z.object({ domain: z.string().min(3).max(253), selector: z.string().max(63).optional() });
// Ảnh GIF 1x1 trong suốt
const PIXEL = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');

/** Link theo dõi và hủy đăng ký cho email của một cửa hàng */
export function emailLinks(cfg: AppConfig, tenantId: string): EmailLinks {
  const secret = unsubscribeSecret(cfg);
  return {
    trackBase: `${cfg.PUBLIC_BASE_URL.replace(/\/$/, '')}/${API_PREFIX}/public/email/${tenantId}`,
    unsubscribeUrl: (contactId) => (secret ? `${cfg.WEB_BASE_URL.replace(/\/$/, '')}/unsubscribe?t=${createUnsubscribeToken(secret, tenantId, contactId, 'email')}` : null),
  };
}

/** M17 Email: mẫu email, gửi email cho khách, nhật ký và tỉ lệ mở/click, kiểm tra tên miền gửi. */
@Controller()
export class EmailController extends TenantController {
  constructor(@Inject(DB) db: Db, @Inject(INTEGRATIONS) private readonly reg: IntegrationRegistry, @Inject(CONFIG) private readonly cfg: AppConfig) { super(db); }

  @Get('email/setup') @RequirePermission('conversation:read')
  @ApiDoc({ summary: 'Dịch vụ gửi email đang dùng (giả lập hay thật) và địa chỉ gửi' })
  setup(@Auth() p: Principal) {
    return this.tx(p, async (tx) => {
      const { adapter, ctx } = await resolveAdapter<EmailProvider>(tx, this.reg, p.tenantId, 'email');
      const from = (ctx.settings.from as string | undefined) ?? null;
      return { adapter: adapter.id, adapterName: adapter.displayName, mock: adapter.id.startsWith('mock'), from, domain: from?.match(/@([^>\s]+)/)?.[1] ?? null };
    });
  }

  @Get('email') @RequirePermission('conversation:read')
  @ApiDoc({ summary: 'Nhật ký email gửi khách (lọc trạng thái, mục đích, đã mở; tìm theo email, tên, tiêu đề)', query: ListQuery.merge(EmailFilter) })
  list(@Auth() p: Principal, @Query() query: Record<string, string>) {
    return this.tx(p, (tx) => listEmails(tx, ListQuery.parse(query), EmailFilter.parse(query), accessOf(p)));
  }

  @Get('email/stats') @RequirePermission('conversation:read')
  @ApiDoc({ summary: 'Số email gửi, tỉ lệ mở, click, bị trả lại', query: Range })
  stats(@Auth() p: Principal, @Query() query: Record<string, string>) {
    const r = Range.parse(query);
    return this.tx(p, (tx) => emailStats(tx, r.from, r.to));
  }

  @Get('email/domain-check') @RequirePermission('integration:configure')
  @ApiDoc({ summary: 'Kiểm tra SPF, DKIM, DMARC của tên miền gửi email', query: DomainQ })
  domainCheck(@Query() query: Record<string, string>) {
    const q = DomainQ.parse(query);
    return checkEmailDomain(dns, q.domain, q.selector || 'default');
  }

  @Post('email') @RequirePermission('conversation:reply')
  @ApiDoc({ summary: 'Gửi email cho khách theo mẫu hoặc tự soạn (kiểm tra đồng ý nhận email, khung giờ; gắn theo dõi mở/click, link hủy đăng ký)', body: SendEmailInput })
  send(@Auth() p: Principal, @Body() body: unknown) {
    return this.tx(p, (tx) => queueEmail(tx, p.tenantId, body, actorOf(p), emailLinks(this.cfg, p.tenantId), { access: accessOf(p) }));
  }

  @Post('email/preview') @RequirePermission('conversation:read')
  @ApiDoc({ summary: 'Xem trước tiêu đề và nội dung email', body: Preview })
  preview(@Body() body: unknown) {
    const b = Preview.parse(body);
    try {
      return { subject: renderEmailText(b.subject, b.params, false), html: b.text !== undefined ? textToHtml(b.text) : renderEmailText(b.body, b.params, true), error: null };
    } catch (e) {
      return { subject: b.subject, html: b.text !== undefined ? textToHtml(b.text) : b.body, error: (e as Error).message };
    }
  }

  @Get('email/templates') @RequirePermission('conversation:read')
  @ApiDoc({ summary: 'Mẫu email (thêm mẫu mặc định nếu chưa có)', query: z.object({ all: z.enum(['true', 'false']).optional() }) })
  templates(@Auth() p: Principal, @Query('all') all?: string) {
    return this.tx(p, (tx) => listEmailTemplates(tx, p.tenantId, { includeInactive: all === 'true' }));
  }

  @Post('email/templates') @RequirePermission('settings:manage')
  @ApiDoc({ summary: 'Thêm mẫu email', body: EmailTemplateInput })
  createTemplate(@Auth() p: Principal, @Body() body: unknown) {
    return this.tx(p, (tx) => createEmailTemplate(tx, p.tenantId, body));
  }

  @Patch('email/templates/:id') @RequirePermission('settings:manage')
  @ApiDoc({ summary: 'Sửa mẫu email', body: UpdateEmailTemplateInput })
  updateTemplate(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    return this.tx(p, (tx) => updateEmailTemplate(tx, uuid.parse(id), body));
  }

  @Get('email/:id') @RequirePermission('conversation:read')
  @ApiDoc({ summary: 'Nội dung một email đã gửi' })
  get(@Auth() p: Principal, @Param('id') id: string) {
    return this.tx(p, (tx) => getEmail(tx, uuid.parse(id), accessOf(p)));
  }

  @Get('contacts/:id/emails') @RequirePermission('conversation:read')
  @ApiDoc({ summary: 'Email đã gửi cho một khách' })
  byContact(@Auth() p: Principal, @Param('id') id: string) {
    return this.tx(p, async (tx) => {
      if (!(await contactInScope(tx, uuid.parse(id), accessOf(p)))) throw notFound('khách hàng');
      return contactEmails(tx, id);
    });
  }
}

/** Theo dõi mở (ảnh 1px) và click (chuyển hướng tới link gốc đã lưu trong email, không nhận URL tùy ý). */
@Controller('public/email')
export class EmailTrackingController {
  constructor(@Inject(DB) private readonly db: Db) {}

  @Public() @Get(':tenantId/o/:file') @Header('Content-Type', 'image/gif') @Header('Cache-Control', 'no-store, max-age=0')
  async open(@Param('tenantId') tenantId: string, @Param('file') file: string) {
    const token = file.replace(/\.gif$/, '');
    // Mã sai vẫn trả ảnh (không cho dò mã), chỉ không ghi nhận
    if (uuid.safeParse(tenantId).success && /^[\w-]{10,64}$/.test(token)) {
      await withTenant(this.db, tenantId, (tx) => recordEmailOpen(tx, token)).catch(() => false);
    }
    return new StreamableFile(PIXEL, { type: 'image/gif', length: PIXEL.length });
  }

  @Public() @Get(':tenantId/c/:token/:index') @Redirect()
  async click(@Param('tenantId') tenantId: string, @Param('token') token: string, @Param('index') index: string) {
    const i = Number(index);
    if (!uuid.safeParse(tenantId).success || !/^[\w-]{10,64}$/.test(token) || !Number.isInteger(i) || i < 0 || i > 500) throw new NotFoundException('Link không tồn tại');
    const url = await withTenant(this.db, tenantId, (tx) => recordEmailClick(tx, token, i));
    if (!url) throw new NotFoundException('Link không tồn tại');
    return { url, statusCode: 302 };
  }
}
