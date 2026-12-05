import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Put, Query } from '@nestjs/common';
import type { Principal } from '@crm/auth';
import type { Db } from '@crm/db';
import {
  campaignAudience, CampaignFilter, CampaignInput, campaignRecipients, cancelCampaign, createCampaign, deleteCampaign, getCampaign, LaunchInput, launchCampaign,
  listCampaigns, updateCampaign,
} from '@crm/domain';
import { actorOf, ApiDoc, Auth, CONFIG, DB, RequirePermission, type AppConfig } from '@crm/nest-common';
import { TenantController } from './base.js';
import { emailLinks } from './email.controller.js';

/**
 * M10 Marketing: chiến dịch SMS/email theo phân khúc, chia A/B, lên lịch.
 * Gửi thật qua cổng SMS/email đang cấu hình (chưa nối nhà cung cấp thì là bản giả lập).
 */
@Controller()
export class CampaignsController extends TenantController {
  constructor(@Inject(DB) db: Db, @Inject(CONFIG) private readonly cfg: AppConfig) { super(db); }

  @Get('campaigns') @RequirePermission('campaign:manage')
  @ApiDoc({ summary: 'Danh sách chiến dịch kèm số liệu gửi', query: CampaignFilter })
  list(@Auth() p: Principal, @Query() q: Record<string, string>) { return this.tx(p, (tx) => listCampaigns(tx, q)); }

  @Post('campaigns/audience') @RequirePermission('campaign:manage') @HttpCode(200)
  @ApiDoc({ summary: 'Đếm người nhận: trong phân khúc, có SĐT/email, đang đồng ý nhận tin' })
  audience(@Auth() p: Principal, @Body() body: unknown) { return this.tx(p, (tx) => campaignAudience(tx, body)); }

  @Post('campaigns') @RequirePermission('campaign:manage')
  @ApiDoc({ summary: 'Tạo chiến dịch nháp', body: CampaignInput })
  create(@Auth() p: Principal, @Body() body: unknown) { return this.tx(p, (tx) => createCampaign(tx, p.tenantId, body, actorOf(p))); }

  @Get('campaigns/:id') @RequirePermission('campaign:manage')
  @ApiDoc({ summary: 'Chi tiết chiến dịch: số liệu theo mẫu A/B, bên thắng' })
  get(@Auth() p: Principal, @Param('id') id: string) { return this.tx(p, (tx) => getCampaign(tx, id)); }

  @Put('campaigns/:id') @RequirePermission('campaign:manage')
  @ApiDoc({ summary: 'Sửa chiến dịch nháp', body: CampaignInput })
  update(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) { return this.tx(p, (tx) => updateCampaign(tx, p.tenantId, id, body, actorOf(p))); }

  @Delete('campaigns/:id') @RequirePermission('campaign:manage')
  remove(@Auth() p: Principal, @Param('id') id: string) { return this.tx(p, (tx) => deleteCampaign(tx, p.tenantId, id, actorOf(p))); }

  @Post('campaigns/:id/launch') @RequirePermission('campaign:manage') @HttpCode(200)
  @ApiDoc({ summary: 'Gửi ngay hoặc lên lịch: chốt danh sách người nhận và chia A/B', body: LaunchInput })
  launch(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    return this.tx(p, (tx) => launchCampaign(tx, p.tenantId, id, body, actorOf(p), emailLinks(this.cfg, p.tenantId)));
  }

  @Post('campaigns/:id/cancel') @RequirePermission('campaign:manage') @HttpCode(200)
  @ApiDoc({ summary: 'Hủy chiến dịch đang chờ hoặc đang gửi' })
  cancel(@Auth() p: Principal, @Param('id') id: string) { return this.tx(p, (tx) => cancelCampaign(tx, p.tenantId, id, actorOf(p))); }

  @Get('campaigns/:id/recipients') @RequirePermission('campaign:manage')
  @ApiDoc({ summary: 'Người nhận của chiến dịch (lọc trạng thái, mẫu A/B)' })
  recipients(@Auth() p: Principal, @Param('id') id: string, @Query() q: Record<string, string>) { return this.tx(p, (tx) => campaignRecipients(tx, id, q)); }
}
