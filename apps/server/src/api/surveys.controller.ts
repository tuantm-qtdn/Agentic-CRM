import { Body, Controller, Get, HttpCode, Inject, NotFoundException, Param, Post, Put, Query } from '@nestjs/common';
import type { Principal } from '@crm/auth';
import { withTenant, type Db } from '@crm/db';
import {
  AnswerInput, answerSurvey, contactInScope, contactSurveys, createSurvey, listSurveys, notFound, publicSurvey, SendSurveyInput, sendSurvey, SurveyInput,
  SurveyReportQuery, surveyReport, updateSurvey, type PublicLinks,
} from '@crm/domain';
import { accessOf, actorOf, ApiDoc, Auth, CONFIG, DB, Public, RequirePermission, type AppConfig } from '@crm/nest-common';
import { z } from 'zod';
import { TenantController } from './base.js';
import { API_PREFIX } from './openapi.js';
import { unsubscribeSecret } from './privacy.controller.js';

const uuid = z.string().uuid();

/** Gốc link công khai theo cấu hình server (link khảo sát, theo dõi email, hủy nhận tin). */
export function publicLinks(cfg: AppConfig): PublicLinks {
  return { apiBase: `${cfg.PUBLIC_BASE_URL.replace(/\/$/, '')}/${API_PREFIX}`, webBase: cfg.WEB_BASE_URL.replace(/\/$/, ''), secret: unsubscribeSecret(cfg) ?? null };
}

/** M10 khảo sát NPS: quản lý khảo sát, gửi lời mời, báo cáo. */
@Controller()
export class SurveysController extends TenantController {
  constructor(@Inject(DB) db: Db, @Inject(CONFIG) private readonly cfg: AppConfig) { super(db); }

  @Get('surveys') @RequirePermission('report:read')
  @ApiDoc({ summary: 'Khảo sát NPS kèm điểm NPS, số lời mời, tỷ lệ trả lời (có sẵn một khảo sát mặc định)' })
  list(@Auth() p: Principal) { return this.tx(p, (tx) => listSurveys(tx, p.tenantId)); }

  @Post('surveys') @RequirePermission('campaign:manage')
  @ApiDoc({ summary: 'Tạo khảo sát', body: SurveyInput })
  create(@Auth() p: Principal, @Body() body: unknown) { return this.tx(p, (tx) => createSurvey(tx, p.tenantId, body, actorOf(p))); }

  @Put('surveys/:id') @RequirePermission('campaign:manage')
  @ApiDoc({ summary: 'Sửa khảo sát', body: SurveyInput })
  update(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) { return this.tx(p, (tx) => updateSurvey(tx, p.tenantId, uuid.parse(id), body, actorOf(p))); }

  @Get('surveys/:id/report') @RequirePermission('report:read')
  @ApiDoc({ summary: 'Báo cáo khảo sát: NPS, tỷ lệ trả lời, theo tuần, góp ý gần đây', query: SurveyReportQuery })
  report(@Auth() p: Principal, @Param('id') id: string, @Query() q: Record<string, string>) { return this.tx(p, (tx) => surveyReport(tx, uuid.parse(id), q)); }

  @Post('surveys/:id/send') @RequirePermission('conversation:reply') @HttpCode(200)
  @ApiDoc({ summary: 'Gửi lời mời khảo sát cho một khách qua SMS hoặc email (cần đồng ý nhận tin chăm sóc)', body: SendSurveyInput })
  send(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    const b = SendSurveyInput.parse(body);
    return this.tx(p, async (tx) => {
      if (!(await contactInScope(tx, b.contactId, accessOf(p)))) throw notFound('khách hàng');
      return sendSurvey(tx, p.tenantId, uuid.parse(id), b, actorOf(p), publicLinks(this.cfg), { source: 'user' });
    });
  }

  @Get('contacts/:id/surveys') @RequirePermission('contact:read')
  @ApiDoc({ summary: 'Khảo sát đã gửi cho khách và điểm khách chấm' })
  contact(@Auth() p: Principal, @Param('id') id: string) {
    return this.tx(p, async (tx) => {
      if (!(await contactInScope(tx, uuid.parse(id), accessOf(p)))) throw notFound('khách hàng');
      return contactSurveys(tx, id);
    });
  }
}

const Path = z.object({ tenantId: uuid, token: z.string().regex(/^[A-Za-z0-9_-]{8,40}$/) });

/** Trang khảo sát công khai: khách mở link (tenantId.token) để chấm điểm, không cần đăng nhập. */
@Controller('public/surveys')
export class PublicSurveyController {
  constructor(@Inject(DB) private readonly db: Db) {}

  private parse(tenantId: string, token: string) {
    const r = Path.safeParse({ tenantId, token });
    if (!r.success) throw new NotFoundException('Khảo sát không tồn tại');
    return r.data;
  }

  @Public() @Get(':tenantId/:token')
  get(@Param('tenantId') tenantId: string, @Param('token') token: string) {
    const k = this.parse(tenantId, token);
    return withTenant(this.db, k.tenantId, (tx) => publicSurvey(tx, k.token));
  }

  @Public() @Post(':tenantId/:token') @HttpCode(200)
  @ApiDoc({ summary: 'Khách gửi điểm 0–10 và góp ý', body: AnswerInput })
  answer(@Param('tenantId') tenantId: string, @Param('token') token: string, @Body() body: unknown) {
    const k = this.parse(tenantId, token);
    return withTenant(this.db, k.tenantId, (tx) => answerSurvey(tx, k.tenantId, k.token, body));
  }
}
