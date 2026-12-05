import { Body, Controller, Get, Post, Put } from '@nestjs/common';
import type { Principal } from '@crm/auth';
import { getIndustryInfo, getTenantSettings, UpdateTenantInput, updateTenantSettings, upgradeIndustryPack } from '@crm/domain';
import { actorOf, ApiDoc, Auth, RequirePermission } from '@crm/nest-common';
import { z } from 'zod';
import { TenantController } from './base.js';

const Day = z.tuple([z.string(), z.string()]).optional();
export const TenantSettingsRow = z.object({
  id: z.string().uuid(), slug: z.string(), name: z.string(), plan: z.string(), status: z.string(),
  industry: z.string(), phone: z.string().nullable(), address: z.string().nullable(), timezone: z.string(),
  business_hours: z.object({ mon: Day, tue: Day, wed: Day, thu: Day, fri: Day, sat: Day, sun: Day }),
  trial_ends_at: z.string().nullable(), created_at: z.string(), updated_at: z.string(), auto_merge_duplicates: z.boolean(),
});

const IndustryInfo = z.object({
  industry: z.string(), name: z.string(), description: z.string(), version: z.number(), appliedVersion: z.number().nullable(), appliedAt: z.string().nullable(),
  updateAvailable: z.boolean(), labels: z.record(z.string(), z.string()), ui: z.object({ home: z.string(), calendarColumns: z.string().optional() }),
  leadSources: z.array(z.object({ code: z.string(), label: z.string() })),
  taskTypes: z.array(z.object({ key: z.string(), name: z.string(), appointment: z.boolean() })), reports: z.array(z.string()),
});

/** Cài đặt cửa hàng (M1-09): ai cũng xem được tên, giờ làm việc; chỉ người có settings:manage được sửa. */
@Controller('settings')
export class SettingsController extends TenantController {
  @Get('tenant')
  @ApiDoc({ summary: 'Thông tin cửa hàng hiện tại', response: TenantSettingsRow })
  tenant(@Auth() p: Principal) {
    return this.tx(p, (tx) => getTenantSettings(tx));
  }

  @Put('tenant') @RequirePermission('settings:manage')
  @ApiDoc({ summary: 'Sửa thông tin cửa hàng: tên, liên hệ, múi giờ, giờ làm việc (ngành cố định từ lúc đăng ký)', body: UpdateTenantInput, response: TenantSettingsRow })
  update(@Auth() p: Principal, @Body() body: unknown) {
    return this.tx(p, (tx) => updateTenantSettings(tx, p.tenantId, UpdateTenantInput.parse(body), actorOf(p)));
  }

  /** Ngành của cửa hàng: tên gọi, màn chính, nguồn lead, loại việc của gói; phiên bản đã áp và có bản mới không. */
  @Get('industry')
  @ApiDoc({ summary: 'Gói ngành của cửa hàng (tên gọi, màn chính, phiên bản)', response: IndustryInfo })
  industry(@Auth() p: Principal) {
    return this.tx(p, (tx) => getIndustryInfo(tx, p.tenantId));
  }

  /** Áp bổ sung khi gói ngành có phiên bản mới: chỉ thêm phần còn thiếu, không sửa cái đang có. */
  @Post('industry/upgrade') @RequirePermission('settings:manage')
  @ApiDoc({ summary: 'Áp bổ sung phiên bản mới của gói ngành' })
  upgrade(@Auth() p: Principal) {
    return this.tx(p, (tx) => upgradeIndustryPack(tx, p.tenantId, actorOf(p)));
  }
}
