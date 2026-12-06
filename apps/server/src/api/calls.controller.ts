import { Body, Controller, Get, HttpCode, Inject, Param, Patch, Post, Put, Query } from '@nestjs/common';
import type { Principal } from '@crm/auth';
import type { Db } from '@crm/db';
import {
  CallFilter, CallNoteInput, callStats, callerCard, contactCalls, contactInScope, DialInput, getCall, invalid, listCalls, ListQuery, liveCalls, markDialed,
  noteCall, notFound, prepareDial, recordCallEvent, setExtension,
} from '@crm/domain';
import type { IntegrationRegistry, VoiceProvider } from '@crm/integrations';
import { accessOf, actorOf, ApiDoc, Auth, DB, RequirePermission } from '@crm/nest-common';
import { findAdapter, resolveAdapter } from '@crm/workers';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { TenantController } from './base.js';
import { INTEGRATIONS } from '../tokens.js';

const uuid = z.string().uuid();
const Simulate = z.object({
  phone: z.string().trim().min(3).max(20),
  type: z.enum(['started', 'answered', 'ended', 'missed']).default('started'),
  direction: z.enum(['inbound', 'outbound']).default('inbound'),
  /** Mã cuộc gọi bên tổng đài (bỏ trống để tạo cuộc mới) */
  callId: z.string().max(80).optional(),
  durationSec: z.number().int().min(0).max(86_400).optional(),
  extension: z.string().max(20).optional(),
});
const Extension = z.object({ extension: z.string().trim().max(20).nullable() });
const Range = z.object({ from: z.coerce.date(), to: z.coerce.date() });

/** M15 Tổng đài: gọi ra từ hồ sơ khách, popup cuộc gọi đến, lịch sử cuộc gọi (CDR), ghi chú, máy nhánh. */
@Controller()
export class CallsController extends TenantController {
  constructor(@Inject(DB) db: Db, @Inject(INTEGRATIONS) private readonly reg: IntegrationRegistry) { super(db); }

  @Get('calls/setup') @RequirePermission('conversation:read')
  @ApiDoc({ summary: 'Tổng đài đang dùng (giả lập hay thật) và máy nhánh của tôi' })
  setup(@Auth() p: Principal) {
    return this.tx(p, async (tx) => {
      const connection = await findAdapter<VoiceProvider>(tx, this.reg, p.tenantId, 'voice');
      const adapter = connection?.adapter;
      const me = await tx.selectFrom('users').select(['extension']).where('id', '=', p.userId).executeTakeFirst();
      return { adapter: adapter?.id ?? null, adapterName: adapter?.displayName ?? 'Chưa kết nối tổng đài', mock: adapter?.id.startsWith('mock') ?? false, extension: me?.extension ?? null };
    });
  }

  @Get('calls') @RequirePermission('conversation:read')
  @ApiDoc({ summary: 'Lịch sử cuộc gọi (lọc chiều gọi, trạng thái, nhân viên, khách, thời gian; tìm theo SĐT hoặc tên)', query: ListQuery.merge(CallFilter) })
  list(@Auth() p: Principal, @Query() query: Record<string, string>) {
    return this.tx(p, (tx) => listCalls(tx, ListQuery.parse(query), CallFilter.parse(query), accessOf(p), p.userId));
  }

  @Get('calls/stats') @RequirePermission('conversation:read')
  @ApiDoc({ summary: 'Thống kê cuộc gọi theo nhân viên', query: Range })
  stats(@Auth() p: Principal, @Query() query: Record<string, string>) {
    const r = Range.parse(query);
    return this.tx(p, (tx) => callStats(tx, r.from, r.to, accessOf(p)));
  }

  @Get('calls/live') @RequirePermission('conversation:read')
  @ApiDoc({ summary: 'Cuộc gọi đang diễn ra của tôi (mở lại popup sau khi tải lại trang)' })
  live(@Auth() p: Principal) {
    return this.tx(p, (tx) => liveCalls(tx, p.userId));
  }

  @Get('calls/caller') @RequirePermission('conversation:read')
  @ApiDoc({ summary: 'Thông tin khách theo SĐT cho popup cuộc gọi', query: z.object({ phone: z.string() }) })
  caller(@Auth() p: Principal, @Query('phone') phone: string) {
    if (!phone) throw invalid('Thiếu số điện thoại');
    return this.tx(p, (tx) => callerCard(tx, phone, accessOf(p)));
  }

  @Post('calls/dial') @RequirePermission('conversation:reply') @HttpCode(200)
  @ApiDoc({ summary: 'Gọi ra (click-to-call): tổng đài đổ chuông máy nhánh của tôi rồi nối sang khách', body: DialInput })
  dial(@Auth() p: Principal, @Body() body: unknown) {
    return this.tx(p, async (tx) => {
      const d = await prepareDial(tx, p.tenantId, p.userId, body, accessOf(p));
      const { adapter, ctx } = await resolveAdapter<VoiceProvider>(tx, this.reg, p.tenantId, 'voice');
      try {
        const r = await adapter.clickToCall(ctx, { extension: d.extension, to: d.phone });
        return markDialed(tx, p.tenantId, d.id, { adapter: adapter.id, externalId: r.callId }, actorOf(p));
      } catch (e) {
        // Lỗi tổng đài: vẫn lưu cuộc gọi thất bại kèm lý do để nhân viên biết và thử lại
        return markDialed(tx, p.tenantId, d.id, { adapter: adapter.id, error: `Tổng đài báo lỗi: ${(e as Error).message}` }, actorOf(p));
      }
    });
  }

  @Post('calls/simulate') @RequirePermission('conversation:reply') @HttpCode(200)
  @ApiDoc({ summary: 'Giả lập sự kiện tổng đài (chỉ khi cửa hàng đang dùng tổng đài giả lập): cuộc gọi đến, nghe máy, kết thúc, nhỡ', body: Simulate })
  simulate(@Auth() p: Principal, @Body() body: unknown) {
    const b = Simulate.parse(body);
    return this.tx(p, async (tx) => {
      const { adapter } = await resolveAdapter<VoiceProvider>(tx, this.reg, p.tenantId, 'voice');
      if (!adapter.id.startsWith('mock')) throw invalid('Cửa hàng đã nối tổng đài thật, không dùng giả lập');
      const me = await tx.selectFrom('users').select(['extension']).where('id', '=', p.userId).executeTakeFirst();
      const ext = b.extension ?? me?.extension ?? undefined;
      const from = b.direction === 'inbound' ? b.phone : ext ?? '';
      const to = b.direction === 'inbound' ? ext ?? '' : b.phone;
      return recordCallEvent(tx, p.tenantId, adapter.id, {
        type: b.type, callId: b.callId ?? `mock-${randomUUID()}`, from, to, direction: b.direction, extension: ext, durationSec: b.durationSec, at: new Date().toISOString(),
      });
    });
  }

  @Get('calls/:id') @RequirePermission('conversation:read')
  @ApiDoc({ summary: 'Chi tiết cuộc gọi' })
  get(@Auth() p: Principal, @Param('id') id: string) {
    return this.tx(p, (tx) => getCall(tx, uuid.parse(id), accessOf(p)));
  }

  @Patch('calls/:id/note') @RequirePermission('conversation:reply')
  @ApiDoc({ summary: 'Ghi kết quả và ghi chú cuộc gọi', body: CallNoteInput })
  note(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    return this.tx(p, (tx) => noteCall(tx, p.tenantId, uuid.parse(id), body, actorOf(p), accessOf(p)));
  }

  @Get('contacts/:id/calls') @RequirePermission('conversation:read')
  @ApiDoc({ summary: 'Lịch sử cuộc gọi của một khách' })
  byContact(@Auth() p: Principal, @Param('id') id: string) {
    return this.tx(p, async (tx) => {
      if (!(await contactInScope(tx, uuid.parse(id), accessOf(p)))) throw notFound('khách hàng');
      return contactCalls(tx, id);
    });
  }

  @Put('me/extension') @RequirePermission('conversation:read')
  @ApiDoc({ summary: 'Đặt máy nhánh tổng đài của tôi', body: Extension })
  myExtension(@Auth() p: Principal, @Body() body: unknown) {
    const b = Extension.parse(body);
    return this.tx(p, (tx) => setExtension(tx, p.userId, b.extension));
  }

  @Put('users/:id/extension') @RequirePermission('user:manage')
  @ApiDoc({ summary: 'Quản trị gán máy nhánh cho nhân viên', body: Extension })
  userExtension(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    const b = Extension.parse(body);
    return this.tx(p, (tx) => setExtension(tx, uuid.parse(id), b.extension));
  }
}
