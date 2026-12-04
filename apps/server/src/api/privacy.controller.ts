import { BadRequestException, Body, Controller, Get, Header, HttpCode, Inject, Param, Post, Query, StreamableFile } from '@nestjs/common';
import type { Principal } from '@crm/auth';
import { withTenant, type Db } from '@crm/db';
import {
  AccessLogFilter, anonymizeContact, completeDsr, CompleteDsrInput, CONSENT_CHANNELS, contactInScope, countUrgentDsr, createDsr, CreateDsrInput, createUnsubscribeToken,
  DsrFilter, exportContactData, getDsr, invalid, listAccessLogs, listDsr, ListQuery, logAccess, marketingConsentRates, notFound, rejectDsr, RejectDsrInput,
  verifyUnsubscribeToken, withdrawMarketing,
} from '@crm/domain';
import { accessOf, actorOf, ApiDoc, Auth, CONFIG, DB, PageOf, Public, RequirePermission, type AppConfig } from '@crm/nest-common';
import { z } from 'zod';
import { TenantController } from './base.js';
import { listQueryWith, Ok } from './schemas.js';

const ts = z.string().describe('ISO 8601');
const uuid = z.string().uuid();
const DsrRow = z.object({
  id: uuid, code: z.string(), contact_id: uuid, contact_name: z.string().nullable(), kind: z.enum(['access', 'rectify', 'erase', 'withdraw', 'restrict']),
  status: z.enum(['open', 'completed', 'rejected']), received_via: z.string(), verification: z.string(), note: z.string().nullable(), verified_at: ts, due_at: ts,
  completed_at: ts.nullable(), result: z.string().nullable(), created_at: ts, created_by_name: z.string().nullable(), handled_by_name: z.string().nullable(),
});
const AccessLogRow = z.object({
  id: uuid, at: ts, action: z.enum(['view', 'export', 'download']), user_id: uuid, user_name: z.string().nullable(), contact_id: uuid.nullable(),
  contact_name: z.string().nullable(), detail: z.record(z.string(), z.unknown()),
});

/** Khóa ký link hủy nhận tin: UNSUBSCRIBE_SECRET, dev/demo dùng tạm AUTH_DEV_SECRET. */
export const unsubscribeSecret = (cfg: AppConfig) => cfg.UNSUBSCRIBE_SECRET ?? cfg.AUTH_DEV_SECRET;

/** M13: yêu cầu của chủ thể dữ liệu, ẩn danh, nhật ký truy cập dữ liệu cá nhân. */
@Controller()
export class PrivacyController extends TenantController {
  constructor(@Inject(DB) db: Db, @Inject(CONFIG) private readonly cfg: AppConfig) { super(db); }

  @Get('privacy/summary') @RequirePermission('privacy:handle')
  @ApiDoc({ summary: 'Số phiếu yêu cầu đang mở, sắp hết hạn, quá hạn; tỷ lệ đồng ý quảng cáo theo kênh' })
  summary(@Auth() p: Principal) {
    return this.tx(p, async (tx) => ({ requests: await countUrgentDsr(tx), marketingConsents: await marketingConsentRates(tx) }));
  }

  @Get('privacy/requests') @RequirePermission('privacy:handle')
  @ApiDoc({ summary: 'Phiếu yêu cầu của khách (sắp xếp: due_at, created_at)', query: listQueryWith(DsrFilter.shape), response: PageOf(DsrRow) })
  requests(@Auth() p: Principal, @Query() query: Record<string, string>) {
    return this.tx(p, (tx) => listDsr(tx, ListQuery.parse(query), DsrFilter.parse(query)));
  }

  @Post('privacy/requests') @RequirePermission('privacy:handle')
  @ApiDoc({ summary: 'Tạo phiếu yêu cầu thay khách (đã xác minh danh tính). Rút đồng ý thì làm ngay', body: CreateDsrInput })
  create(@Auth() p: Principal, @Body() body: unknown) {
    return this.tx(p, (tx) => createDsr(tx, p.tenantId, CreateDsrInput.parse(body), actorOf(p), accessOf(p)));
  }

  @Get('privacy/requests/:id/export') @RequirePermission('privacy:handle') @Header('Content-Type', 'application/json; charset=utf-8')
  @ApiDoc({ summary: 'Tải toàn bộ dữ liệu của khách trong phiếu (JSON) để gửi cho khách' })
  async export(@Auth() p: Principal, @Param('id') id: string) {
    const { data, code } = await this.tx(p, async (tx) => {
      const r = await getDsr(tx, id);
      const data = await exportContactData(tx, r.contact_id);
      if (p.kind === 'user') await logAccess(tx, p.tenantId, p.userId, 'export', r.contact_id, { requestId: id, kind: 'dsr' });
      return { data, code: r.code };
    });
    return new StreamableFile(Buffer.from(JSON.stringify(data, null, 2)), { disposition: `attachment; filename="du-lieu-khach-${code}.json"` });
  }

  @Post('privacy/requests/:id/anonymize') @RequirePermission('privacy:handle') @HttpCode(200)
  @ApiDoc({ summary: 'Ẩn danh hồ sơ của phiếu yêu cầu xóa, rồi đóng phiếu. Không khôi phục được', response: Ok })
  async anonymize(@Auth() p: Principal, @Param('id') id: string) {
    await this.tx(p, async (tx) => {
      const r = await getDsr(tx, id);
      if (r.kind !== 'erase') throw invalid('Chỉ phiếu yêu cầu xóa mới ẩn danh hồ sơ');
      if (r.status !== 'open') throw invalid('Phiếu đã đóng');
      await anonymizeContact(tx, p.tenantId, r.contact_id, actorOf(p), { requestId: id, access: accessOf(p) });
      await completeDsr(tx, p.tenantId, id, { result: 'Đã ẩn danh hồ sơ; giữ số liệu đơn hàng cho kế toán' }, actorOf(p));
    });
    return { ok: true as const };
  }

  @Post('privacy/requests/:id/complete') @RequirePermission('privacy:handle') @HttpCode(200)
  @ApiDoc({ summary: 'Đánh dấu đã xử lý xong phiếu', body: CompleteDsrInput })
  complete(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    return this.tx(p, (tx) => completeDsr(tx, p.tenantId, id, CompleteDsrInput.parse(body), actorOf(p)));
  }

  @Post('privacy/requests/:id/reject') @RequirePermission('privacy:handle') @HttpCode(200)
  @ApiDoc({ summary: 'Từ chối phiếu (ghi rõ lý do, ví dụ không xác minh được danh tính)', body: RejectDsrInput })
  reject(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    return this.tx(p, (tx) => rejectDsr(tx, p.tenantId, id, RejectDsrInput.parse(body), actorOf(p)));
  }

  @Get('privacy/access-logs') @RequirePermission('audit:read')
  @ApiDoc({ summary: 'Nhật ký truy cập dữ liệu cá nhân: xem hồ sơ, xuất, tải tệp', query: listQueryWith(AccessLogFilter.shape), response: PageOf(AccessLogRow) })
  accessLogs(@Auth() p: Principal, @Query() query: Record<string, string>) {
    return this.tx(p, (tx) => listAccessLogs(tx, ListQuery.parse(query), AccessLogFilter.parse(query)));
  }

  @Get('contacts/:id/unsubscribe-link') @RequirePermission('contact:read')
  @ApiDoc({ summary: 'Link hủy nhận tin của khách cho một kênh (gắn vào email/SMS)', query: z.object({ channel: z.enum(CONSENT_CHANNELS) }), response: z.object({ url: z.string() }) })
  async unsubscribeLink(@Auth() p: Principal, @Param('id') id: string, @Query('channel') channel: string) {
    const ch = z.enum(CONSENT_CHANNELS).parse(channel);
    const secret = unsubscribeSecret(this.cfg);
    if (!secret) throw new BadRequestException('Chưa cấu hình UNSUBSCRIBE_SECRET');
    if (!(await this.tx(p, (tx) => contactInScope(tx, id, accessOf(p))))) throw notFound('khách hàng');
    return { url: `${this.cfg.WEB_BASE_URL.replace(/\/$/, '')}/unsubscribe?t=${createUnsubscribeToken(secret, p.tenantId, id, ch)}` };
  }
}

const TokenBody = z.object({ token: z.string().min(10).max(500) });
const CHANNEL_NAME: Record<string, string> = { sms: 'SMS', email: 'Email', zalo: 'Zalo', messenger: 'Messenger', call: 'gọi điện' };

/** Trang hủy nhận tin công khai (khách bấm link trong email/SMS), không cần đăng nhập. */
@Controller('public')
export class PublicController {
  constructor(@Inject(DB) private readonly db: Db, @Inject(CONFIG) private readonly cfg: AppConfig) {}

  private parse(token: string) {
    const secret = unsubscribeSecret(this.cfg);
    if (!secret) throw new BadRequestException('Chưa cấu hình hủy nhận tin');
    return verifyUnsubscribeToken(secret, token);
  }

  @Public() @Get('unsubscribe')
  @ApiDoc({ summary: 'Thông tin link hủy nhận tin (tên cửa hàng, kênh)', query: TokenBody, response: z.object({ store: z.string(), channel: z.string(), channelName: z.string() }) })
  async info(@Query('token') token: string) {
    const t = this.parse(TokenBody.parse({ token }).token);
    const store = await withTenant(this.db, t.tenantId, (tx) => tx.selectFrom('tenants').select('name').executeTakeFirst());
    if (!store) throw notFound('cửa hàng');
    return { store: store.name, channel: t.channel, channelName: CHANNEL_NAME[t.channel] ?? t.channel };
  }

  @Public() @Post('unsubscribe') @HttpCode(200)
  @ApiDoc({ summary: 'Khách hủy nhận tin chăm sóc, quảng cáo qua kênh trong link; có hiệu lực ngay', body: TokenBody, response: Ok })
  async unsubscribe(@Body() body: unknown) {
    const t = this.parse(TokenBody.parse(body).token);
    await withTenant(this.db, t.tenantId, async (tx) => {
      const c = await tx.selectFrom('contacts').select('id').where('id', '=', t.contactId).executeTakeFirst();
      if (!c) throw notFound('khách hàng');
      await withdrawMarketing(tx, t.tenantId, t.contactId, t.channel, 'unsubscribe_link', { type: 'system', id: 'unsubscribe-link' });
    });
    return { ok: true as const };
  }
}
