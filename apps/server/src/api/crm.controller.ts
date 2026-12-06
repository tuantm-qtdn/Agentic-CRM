import { Body, Controller, Get, Param, Patch, Post, Query } from '@nestjs/common';
import type { Principal } from '@crm/auth';
import {
  ContactFilter, createContact, CreateContactInput, listContacts, ListQuery, updateContact, UpdateContactInput, getContact,
  aiActiveByAccount, contactInScope, contactScope, inboxScope, inScopedContacts, taskScope, normalizeVnPhone, notFound, phoneOwnedElsewhere, phoneTakenMessage, recordConsent, searchContacts, logAccess, RecordConsentInput, consentHistory,
} from '@crm/domain';
import { accessOf, actorOf, ApiDoc, Auth, PageOf, RequirePermission } from '@crm/nest-common';
import { z } from 'zod';
import { TenantController } from './base.js';
import { ContactLookupRow, ContactRow, listQueryWith, Ok } from './schemas.js';

@Controller()
export class CrmController extends TenantController {
  @Get('dashboard') @RequirePermission('report:read')
  dashboard(@Auth() p: Principal) {
    // R3: số liệu theo phạm vi dữ liệu của người xem (sale chỉ thấy khách mình phụ trách)
    const a = accessOf(p);
    return this.tx(p, async (tx) => {
      const n = async (q: { executeTakeFirstOrThrow(): Promise<{ n: string | number }> }) => Number((await q.executeTakeFirstOrThrow()).n);
      const cnt = (eb: any) => eb.fn.countAll().as('n');
      const contacts = await n(tx.selectFrom('contacts').select(cnt).where('deleted_at', 'is', null).where(contactScope(a)) as never);
      const leads = await n(tx.selectFrom('leads').select(cnt).where(inScopedContacts(a, 'leads.contact_id')) as never);
      const openDeals = await n(tx.selectFrom('deals').select(cnt).where('deals.status', '=', 'open').where(inScopedContacts(a, 'deals.contact_id')) as never);
      const orders = await n(tx.selectFrom('orders').select(cnt).where(inScopedContacts(a, 'orders.contact_id')) as never);
      const revenue = await tx.selectFrom('orders').select((eb) => eb.fn.sum<string>('paid_vnd').as('v')).where('status', '!=', 'cancelled')
        .where(inScopedContacts(a, 'orders.contact_id')).executeTakeFirstOrThrow();
      // Hội thoại chờ nhân viên: khách chờ người trả lời, hoặc chưa giao mà AI không trả lời (tắt hoặc đã chuyển người)
      const aiOn = (await aiActiveByAccount(tx, []))(null);
      const pendingConversations = await n(tx.selectFrom('conversations').innerJoin('contacts', 'contacts.id', 'conversations.contact_id').select(cnt)
        .where('conversations.status', '!=', 'closed').where(inboxScope(a))
        .where((eb) => eb.or([
          eb('conversations.status', '=', 'pending'),
          eb.and([eb('conversations.assignee_id', 'is', null), aiOn ? eb('conversations.mode', '=', 'human') : eb.lit(true)]),
        ])) as never);
      const pendingApprovals = await n(tx.selectFrom('approval_requests').select(cnt).where('status', '=', 'pending') as never);
      const openTasks = await n(tx.selectFrom('tasks').select(cnt).where('status', 'in', ['open', 'in_progress']).where(taskScope(a)) as never);
      return { contacts, leads, openDeals, orders, paidRevenueVnd: Number(revenue.v ?? 0), pendingConversations, pendingApprovals, openTasks };
    });
  }

  // ---- Khách hàng ----
  @Get('contacts') @RequirePermission('contact:read')
  @ApiDoc({ summary: 'Danh sách khách hàng (phân trang, sắp xếp: full_name, created_at, updated_at)', query: listQueryWith(ContactFilter.shape), response: PageOf(ContactRow) })
  listContacts(@Auth() p: Principal, @Query() query: Record<string, string>) {
    const q = ListQuery.parse(query);
    const f = ContactFilter.parse(query);
    return this.tx(p, (tx) => listContacts(tx, q, f, accessOf(p), p.userId));
  }

  /** Tìm nhanh cho ô chọn khách hàng (tối đa 20 kết quả). */
  @Get('contacts/lookup') @RequirePermission('contact:read')
  @ApiDoc({ summary: 'Tìm nhanh khách hàng cho ô chọn (tối đa 20)', query: z.object({ q: z.string().optional() }), response: z.array(ContactLookupRow) })
  lookupContacts(@Auth() p: Principal, @Query('q') q?: string) {
    return this.tx(p, (tx) => searchContacts(tx, { query: q, limit: 20 }, accessOf(p)));
  }

  @Post('contacts') @RequirePermission('contact:write')
  @ApiDoc({ summary: 'Tạo khách hàng', body: CreateContactInput })
  createContact(@Auth() p: Principal, @Body() body: unknown) {
    return this.tx(p, (tx) => createContact(tx, p.tenantId, CreateContactInput.parse(body), actorOf(p), { branchId: p.branchId, access: accessOf(p) }));
  }

  @Get('contacts/phone-owner') @RequirePermission('contact:read')
  @ApiDoc({ summary: 'SĐT đã thuộc khách ngoài phạm vi của mình chưa (chỉ trả tên người phụ trách, không lộ hồ sơ) để tránh tạo trùng',
    query: z.object({ phone: z.string() }), response: z.object({ taken: z.boolean(), ownerName: z.string().nullable(), message: z.string().nullable() }) })
  phoneOwner(@Auth() p: Principal, @Query('phone') raw?: string) {
    const phone = normalizeVnPhone(raw);
    if (!phone) return { taken: false, ownerName: null, message: null };
    return this.tx(p, async (tx) => {
      const t = await phoneOwnedElsewhere(tx, phone, accessOf(p));
      return t ? { taken: true, ownerName: t.ownerName, message: phoneTakenMessage(t.ownerName) } : { taken: false, ownerName: null, message: null };
    });
  }

  @Get('contacts/:id') @RequirePermission('contact:read')
  @ApiDoc({ summary: 'Hồ sơ 360° của khách hàng' })
  getContact(@Auth() p: Principal, @Param('id') id: string) {
    return this.tx(p, async (tx) => {
      const c = await getContact(tx, id, accessOf(p));
      // Nhật ký truy cập dữ liệu cá nhân (L11): mỗi lần nhân viên mở hồ sơ
      // Có hiện trường nhạy cảm thì ghi rõ trường nào (Q4)
      if (p.kind === 'user' && !('mergedInto' in c)) await logAccess(tx, p.tenantId, p.userId, 'view', id, c.sensitive_shown.length ? { sensitive: c.sensitive_shown } : {});
      return c;
    });
  }

  @Patch('contacts/:id') @RequirePermission('contact:write')
  @ApiDoc({ summary: 'Sửa hồ sơ khách hàng', body: UpdateContactInput })
  updateContact(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    return this.tx(p, (tx) => updateContact(tx, p.tenantId, id, UpdateContactInput.parse(body), actorOf(p), accessOf(p)));
  }

  @Post('contacts/:id/consents') @RequirePermission('contact:write')
  @ApiDoc({ summary: 'Ghi nhận đồng ý/từ chối nhận tin thay khách (đồng ý cần mô tả bằng chứng)', body: RecordConsentInput, response: Ok })
  consent(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    const b = RecordConsentInput.parse(body);
    return this.tx(p, async (tx) => {
      if (!(await contactInScope(tx, id, accessOf(p)))) throw notFound('khách hàng');
      await recordConsent(tx, p.tenantId, {
        contactId: id, channel: b.channel, purpose: b.purpose, granted: b.granted, source: b.source,
        evidence: { note: b.evidenceNote ?? null }, recordedBy: p.kind === 'user' ? p.userId : null, actor: actorOf(p),
      });
    }).then(() => ({ ok: true as const }));
  }

  @Get('contacts/:id/consents') @RequirePermission('contact:read')
  @ApiDoc({ summary: 'Lịch sử đồng ý, từ chối nhận tin của khách' })
  consents(@Auth() p: Principal, @Param('id') id: string) {
    return this.tx(p, async (tx) => {
      if (!(await contactInScope(tx, id, accessOf(p)))) throw notFound('khách hàng');
      return consentHistory(tx, id);
    });
  }
}
