import { Body, Controller, Get, Inject, Param, Patch, Post, Query } from '@nestjs/common';
import type { Principal } from '@crm/auth';
import type { Db } from '@crm/db';
import {
  contactInScope, contactSms, createSmsTemplate, listSms, listSmsTemplates, ListQuery, notFound, queueSms, renderSms, SendSmsInput, SmsFilter, smsSegments,
  smsStats, SmsTemplateInput, updateSmsTemplate, UpdateSmsTemplateInput,
} from '@crm/domain';
import type { IntegrationRegistry, SmsProvider } from '@crm/integrations';
import { accessOf, actorOf, ApiDoc, Auth, DB, RequirePermission } from '@crm/nest-common';
import { resolveAdapter } from '@crm/workers';
import { z } from 'zod';
import { TenantController } from './base.js';
import { INTEGRATIONS } from '../tokens.js';

const uuid = z.string().uuid();
const Preview = z.object({ body: z.string().max(1000), params: z.record(z.string(), z.union([z.string(), z.number()])).default({}), unicode: z.boolean().default(false) });
const Range = z.object({ from: z.coerce.date(), to: z.coerce.date() });

/** M16 SMS: mẫu tin brandname, gửi tin cho khách, nhật ký và trạng thái gửi. */
@Controller()
export class SmsController extends TenantController {
  constructor(@Inject(DB) db: Db, @Inject(INTEGRATIONS) private readonly reg: IntegrationRegistry) { super(db); }

  @Get('sms/setup') @RequirePermission('conversation:read')
  @ApiDoc({ summary: 'Nhà cung cấp SMS đang dùng (giả lập hay thật)' })
  setup(@Auth() p: Principal) {
    return this.tx(p, async (tx) => {
      const { adapter, ctx } = await resolveAdapter<SmsProvider>(tx, this.reg, p.tenantId, 'sms');
      return { adapter: adapter.id, adapterName: adapter.displayName, mock: adapter.id.startsWith('mock'), brandname: (ctx.settings.brandname as string | undefined) ?? null };
    });
  }

  @Get('sms') @RequirePermission('conversation:read')
  @ApiDoc({ summary: 'Nhật ký tin SMS (lọc trạng thái, mục đích, khách, mẫu; tìm theo SĐT, tên, nội dung)', query: ListQuery.merge(SmsFilter) })
  list(@Auth() p: Principal, @Query() query: Record<string, string>) {
    return this.tx(p, (tx) => listSms(tx, ListQuery.parse(query), SmsFilter.parse(query), accessOf(p)));
  }

  @Get('sms/stats') @RequirePermission('conversation:read')
  @ApiDoc({ summary: 'Số tin và số phần tin theo trạng thái', query: Range })
  stats(@Auth() p: Principal, @Query() query: Record<string, string>) {
    const r = Range.parse(query);
    return this.tx(p, (tx) => smsStats(tx, r.from, r.to));
  }

  @Post('sms') @RequirePermission('conversation:reply')
  @ApiDoc({ summary: 'Gửi SMS cho khách theo mẫu hoặc nội dung tự soạn (kiểm tra đồng ý nhận tin, khung giờ, độ dài)', body: SendSmsInput })
  send(@Auth() p: Principal, @Body() body: unknown) {
    return this.tx(p, (tx) => queueSms(tx, p.tenantId, body, actorOf(p), { access: accessOf(p) }));
  }

  @Post('sms/preview') @RequirePermission('conversation:read')
  @ApiDoc({ summary: 'Xem trước nội dung và số phần tin', body: Preview })
  preview(@Body() body: unknown) {
    const b = Preview.parse(body);
    let text: string, error: string | null = null;
    try { text = renderSms(b.body, b.params, b.unicode); } catch (e) { text = b.body; error = (e as Error).message; }
    return { text, segments: smsSegments(text, b.unicode), chars: [...text].length, error };
  }

  @Get('sms/templates') @RequirePermission('conversation:read')
  @ApiDoc({ summary: 'Mẫu tin SMS (thêm mẫu mặc định nếu cửa hàng chưa có)', query: z.object({ all: z.enum(['true', 'false']).optional() }) })
  templates(@Auth() p: Principal, @Query('all') all?: string) {
    return this.tx(p, (tx) => listSmsTemplates(tx, p.tenantId, { includeInactive: all === 'true' }));
  }

  @Post('sms/templates') @RequirePermission('settings:manage')
  @ApiDoc({ summary: 'Thêm mẫu tin SMS', body: SmsTemplateInput })
  createTemplate(@Auth() p: Principal, @Body() body: unknown) {
    return this.tx(p, (tx) => createSmsTemplate(tx, p.tenantId, body));
  }

  @Patch('sms/templates/:id') @RequirePermission('settings:manage')
  @ApiDoc({ summary: 'Sửa mẫu tin SMS', body: UpdateSmsTemplateInput })
  updateTemplate(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    return this.tx(p, (tx) => updateSmsTemplate(tx, uuid.parse(id), body));
  }

  @Get('contacts/:id/sms') @RequirePermission('conversation:read')
  @ApiDoc({ summary: 'Tin SMS đã gửi cho một khách' })
  byContact(@Auth() p: Principal, @Param('id') id: string) {
    return this.tx(p, async (tx) => {
      if (!(await contactInScope(tx, uuid.parse(id), accessOf(p)))) throw notFound('khách hàng');
      return contactSms(tx, id);
    });
  }
}
