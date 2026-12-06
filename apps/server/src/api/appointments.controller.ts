import { Body, Controller, Delete, Get, Header, HttpCode, Inject, Param, Patch, Post, Put, Query } from '@nestjs/common';
import type { Principal } from '@crm/auth';
import { withTenant, type Db } from '@crm/db';
import {
  businessHours,
  AppointmentInput, AppointmentStatusInput, contactAppointments, contactInScope, createAppointment, disableIcal, getAppointment, getNotificationPrefs, getWorkSettings,
  icalFeed, listAppointments, listCustomerNotifications, notFound, NotificationPrefs, RescheduleInput, rotateIcalToken, saveNotificationPrefs, saveWorkSettings,
  setAppointmentStatus, updateAppointment, WorkSettings,
} from '@crm/domain';
import { accessOf, actorOf, ApiDoc, Auth, DB, Public, RequirePermission } from '@crm/nest-common';
import { z } from 'zod';
import { TenantController } from './base.js';
import { Ok } from './schemas.js';

const uuid = z.string().uuid();
const Range = z.object({ from: z.string(), to: z.string(), staffId: z.string().optional(), branchId: z.string().optional(), contactId: z.string().optional() });

/** M7 bước 2: lịch hẹn với khách, cài đặt nhắc. */
@Controller()
export class AppointmentsController extends TenantController {
  @Get('appointments') @RequirePermission('task:read')
  @ApiDoc({ summary: 'Lịch hẹn trong khoảng thời gian (tối đa 62 ngày), lọc theo nhân viên, chi nhánh, khách', query: Range })
  list(@Auth() p: Principal, @Query() query: Record<string, string>) {
    return this.tx(p, (tx) => listAppointments(tx, query, accessOf(p)));
  }

  @Post('appointments') @RequirePermission('task:write')
  @ApiDoc({ summary: 'Đặt lịch hẹn (kiểm trùng giờ của nhân viên)', body: AppointmentInput })
  create(@Auth() p: Principal, @Body() body: unknown) {
    return this.tx(p, (tx) => createAppointment(tx, p.tenantId, AppointmentInput.parse(body), actorOf(p), { access: accessOf(p) }));
  }

  @Get('appointments/:id') @RequirePermission('task:read')
  @ApiDoc({ summary: 'Chi tiết lịch hẹn và các tin nhắc khách đã gửi' })
  get(@Auth() p: Principal, @Param('id') id: string) {
    return this.tx(p, async (tx) => {
      const a = await getAppointment(tx, uuid.parse(id), accessOf(p));
      return { ...a, notifications: await listCustomerNotifications(tx, { refId: a.id, limit: 20 }) };
    });
  }

  @Patch('appointments/:id') @RequirePermission('task:write')
  @ApiDoc({ summary: 'Dời giờ, đổi nhân viên, sửa ghi chú', body: RescheduleInput })
  update(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    return this.tx(p, (tx) => updateAppointment(tx, p.tenantId, uuid.parse(id), body, actorOf(p), accessOf(p)));
  }

  @Post('appointments/:id/status') @RequirePermission('task:write') @HttpCode(200)
  @ApiDoc({ summary: 'Khách xác nhận, khách đến, xong, không đến, hủy (ghi lý do)', body: AppointmentStatusInput })
  status(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    return this.tx(p, (tx) => setAppointmentStatus(tx, p.tenantId, uuid.parse(id), body, actorOf(p), accessOf(p)));
  }

  @Get('contacts/:id/appointments') @RequirePermission('task:read')
  @ApiDoc({ summary: 'Lịch hẹn của một khách' })
  byContact(@Auth() p: Principal, @Param('id') id: string) {
    return this.tx(p, async (tx) => {
      if (!(await contactInScope(tx, uuid.parse(id), accessOf(p)))) throw notFound('khách hàng');
      return contactAppointments(tx, id);
    });
  }

  @Get('work-settings') @RequirePermission('task:read')
  @ApiDoc({ summary: 'Cài đặt lịch hẹn, nhắc khách, tóm tắt buổi sáng của cửa hàng, kèm giờ mở cửa và múi giờ (để vẽ khung lịch)', response: WorkSettings.extend({ businessHours: z.record(z.string(), z.tuple([z.string(), z.string()])), timezone: z.string() }) })
  settings(@Auth() p: Principal) {
    return this.tx(p, async (tx) => ({
      ...(await getWorkSettings(tx)), businessHours: await businessHours(tx),
      // Múi giờ cửa hàng: lịch vẽ theo giờ cửa hàng, không theo múi giờ trình duyệt
      timezone: (await tx.selectFrom('tenants').select('timezone').where('id', '=', p.tenantId).executeTakeFirst())?.timezone ?? 'Asia/Ho_Chi_Minh',
    }));
  }

  @Put('work-settings') @RequirePermission('settings:manage')
  @ApiDoc({ summary: 'Lưu cài đặt lịch hẹn, nhắc khách', body: WorkSettings })
  saveSettings(@Auth() p: Principal, @Body() body: unknown) {
    return this.tx(p, (tx) => saveWorkSettings(tx, p.tenantId, body));
  }

  @Get('me/notification-prefs') @RequirePermission('task:read')
  @ApiDoc({ summary: 'Cài đặt nhắc của tôi' })
  prefs(@Auth() p: Principal) {
    return this.tx(p, (tx) => getNotificationPrefs(tx, p.userId));
  }

  @Put('me/notification-prefs') @RequirePermission('task:read')
  @ApiDoc({ summary: 'Lưu cài đặt nhắc của tôi', body: NotificationPrefs })
  savePrefs(@Auth() p: Principal, @Body() body: unknown) {
    return this.tx(p, (tx) => saveNotificationPrefs(tx, p.userId, body));
  }

  @Post('me/ical') @RequirePermission('task:read') @HttpCode(200)
  @ApiDoc({ summary: 'Tạo link lịch iCal riêng (link cũ hết hiệu lực)' })
  ical(@Auth() p: Principal) {
    return this.tx(p, (tx) => rotateIcalToken(tx, p.tenantId, p.userId)).then((r) => ({ ...r, path: `/api/v1/public/ical/${p.tenantId}/${r.token}.ics` }));
  }

  @Delete('me/ical') @RequirePermission('task:read')
  @ApiDoc({ summary: 'Tắt link lịch iCal', response: Ok })
  async noIcal(@Auth() p: Principal) {
    await this.tx(p, (tx) => disableIcal(tx, p.userId));
    return { ok: true as const };
  }
}

/** Lịch iCal công khai theo mã riêng của nhân viên (Google Calendar, Lịch iPhone đăng ký link này). */
@Controller('public/ical')
export class IcalController {
  constructor(@Inject(DB) private readonly db: Db) {}

  @Public() @Get(':tenantId/:file') @Header('Content-Type', 'text/calendar; charset=utf-8') @Header('Cache-Control', 'private, max-age=300')
  async feed(@Param('tenantId') tenantId: string, @Param('file') file: string) {
    const tid = uuid.safeParse(tenantId);
    const m = /^([A-Za-z0-9_-]{20,64})\.ics$/.exec(file);
    if (!tid.success || !m) throw notFound('lịch');
    return withTenant(this.db, tid.data, (tx) => icalFeed(tx, tid.data, m[1]!));
  }
}
