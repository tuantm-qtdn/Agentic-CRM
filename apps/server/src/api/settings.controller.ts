import { Body, Controller, Get, Put } from '@nestjs/common';
import type { Principal } from '@crm/auth';
import { getTenantSettings, UpdateTenantInput, updateTenantSettings } from '@crm/domain';
import { actorOf, ApiDoc, Auth, RequirePermission } from '@crm/nest-common';
import { z } from 'zod';
import { TenantController } from './base.js';

const Day = z.tuple([z.string(), z.string()]).optional();
export const TenantSettingsRow = z.object({
  id: z.string().uuid(), slug: z.string(), name: z.string(), plan: z.string(), status: z.string(),
  industry: z.string().nullable(), phone: z.string().nullable(), address: z.string().nullable(), timezone: z.string(),
  business_hours: z.object({ mon: Day, tue: Day, wed: Day, thu: Day, fri: Day, sat: Day, sun: Day }),
  trial_ends_at: z.string().nullable(), created_at: z.string(), updated_at: z.string(), auto_merge_duplicates: z.boolean(),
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
  @ApiDoc({ summary: 'Sửa thông tin cửa hàng: tên, ngành, liên hệ, múi giờ, giờ làm việc', body: UpdateTenantInput, response: TenantSettingsRow })
  update(@Auth() p: Principal, @Body() body: unknown) {
    return this.tx(p, (tx) => updateTenantSettings(tx, p.tenantId, UpdateTenantInput.parse(body), actorOf(p)));
  }
}
