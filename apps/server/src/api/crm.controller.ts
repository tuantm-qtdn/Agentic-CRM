import { Body, Controller, Get, Param, Patch, Post, Query } from '@nestjs/common';
import type { Principal } from '@crm/auth';
import { newId } from '@crm/db';
import {
  ContactFilter, createContact, LeadFilter, listLeads, CreateContactInput, listContacts, ListQuery, updateContact, UpdateContactInput, createDeal, CreateDealInput, createLead, CreateLeadInput, getContact,
  contactInScope, moveDealStage, notFound, pipelineBoard, recordConsent, searchContacts, taskScope,
} from '@crm/domain';
import { accessOf, actorOf, ApiDoc, Auth, PageOf, RequirePermission } from '@crm/nest-common';
import { z } from 'zod';
import { TenantController } from './base.js';
import { ContactLookupRow, ContactRow, LeadRow, listQueryWith, Ok } from './schemas.js';

const ConsentBody = z.object({ channel: z.string(), purpose: z.enum(['transactional', 'care', 'marketing']), granted: z.boolean(), source: z.string().default('staff') });
const MoveDealBody = z.object({ stageId: z.string().uuid(), lostReason: z.string().optional() });
const CreateTaskBody = z.object({ title: z.string().min(1), contactId: z.string().uuid().optional(), assigneeId: z.string().uuid().optional(), dueAt: z.string().optional() });

@Controller()
export class CrmController extends TenantController {
  @Get('dashboard') @RequirePermission('report:read')
  dashboard(@Auth() p: Principal) {
    return this.tx(p, async (tx) => {
      const count = async (t: 'contacts' | 'leads' | 'deals' | 'orders' | 'conversations' | 'approval_requests' | 'tasks', where?: [string, string]) => {
        let q = tx.selectFrom(t).select((eb) => eb.fn.countAll<string>().as('n'));
        if (where) q = q.where(where[0] as never, '=', where[1] as never);
        return Number((await q.executeTakeFirstOrThrow()).n);
      };
      const revenue = await tx.selectFrom('orders').select((eb) => eb.fn.sum<string>('total_vnd').as('v')).where('status', '=', 'paid').executeTakeFirstOrThrow();
      return {
        contacts: await count('contacts'), leads: await count('leads'), openDeals: await count('deals'),
        orders: await count('orders'), paidRevenueVnd: Number(revenue.v ?? 0),
        pendingConversations: await count('conversations', ['status', 'pending']),
        pendingApprovals: await count('approval_requests', ['status', 'pending']),
        openTasks: await count('tasks', ['status', 'open']),
      };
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
    return this.tx(p, (tx) => createContact(tx, p.tenantId, CreateContactInput.parse(body), actorOf(p), { branchId: p.branchId }));
  }

  @Get('contacts/:id') @RequirePermission('contact:read')
  @ApiDoc({ summary: 'Hồ sơ 360° của khách hàng' })
  getContact(@Auth() p: Principal, @Param('id') id: string) {
    return this.tx(p, (tx) => getContact(tx, id, accessOf(p)));
  }

  @Patch('contacts/:id') @RequirePermission('contact:write')
  @ApiDoc({ summary: 'Sửa hồ sơ khách hàng', body: UpdateContactInput })
  updateContact(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    return this.tx(p, (tx) => updateContact(tx, p.tenantId, id, UpdateContactInput.parse(body), actorOf(p), accessOf(p)));
  }

  @Post('contacts/:id/consents') @RequirePermission('contact:write')
  @ApiDoc({ summary: 'Ghi nhận đồng ý/từ chối nhận tin của khách', body: ConsentBody, response: Ok })
  consent(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    const b = ConsentBody.parse(body);
    return this.tx(p, async (tx) => {
      if (!(await contactInScope(tx, id, accessOf(p)))) throw notFound('khách hàng');
      await recordConsent(tx, p.tenantId, { contactId: id, ...b, evidence: { by: p.userId } });
    }).then(() => ({ ok: true }));
  }

  // ---- Lead, cơ hội, pipeline ----
  @Get('leads') @RequirePermission('lead:read')
  @ApiDoc({ summary: 'Danh sách lead (phân trang, sắp xếp: created_at, score, full_name)', query: listQueryWith(LeadFilter.shape), response: PageOf(LeadRow) })
  leads(@Auth() p: Principal, @Query() query: Record<string, string>) {
    const q = ListQuery.parse(query);
    const f = LeadFilter.parse(query);
    return this.tx(p, (tx) => listLeads(tx, q, f, accessOf(p)));
  }

  @Post('leads') @RequirePermission('lead:write')
  @ApiDoc({ summary: 'Tạo lead', body: CreateLeadInput })
  createLead(@Auth() p: Principal, @Body() body: unknown) {
    return this.tx(p, (tx) => createLead(tx, p.tenantId, CreateLeadInput.parse(body), actorOf(p)));
  }

  @Get('pipelines') @RequirePermission('deal:read')
  pipelines(@Auth() p: Principal) {
    return this.tx(p, (tx) => tx.selectFrom('pipelines').selectAll().execute());
  }

  @Get('pipelines/:id/board') @RequirePermission('deal:read')
  board(@Auth() p: Principal, @Param('id') id: string) {
    return this.tx(p, (tx) => pipelineBoard(tx, id, accessOf(p)));
  }

  @Post('deals') @RequirePermission('deal:write')
  @ApiDoc({ summary: 'Tạo cơ hội', body: CreateDealInput })
  createDeal(@Auth() p: Principal, @Body() body: unknown) {
    return this.tx(p, (tx) => createDeal(tx, p.tenantId, CreateDealInput.parse(body), actorOf(p)));
  }

  @Post('deals/:id/stage') @RequirePermission('deal:write')
  @ApiDoc({ summary: 'Chuyển giai đoạn cơ hội', body: MoveDealBody, response: Ok, status: 201 })
  moveDeal(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    const b = MoveDealBody.parse(body);
    return this.tx(p, (tx) => moveDealStage(tx, p.tenantId, id, b.stageId, actorOf(p), b.lostReason)).then(() => ({ ok: true }));
  }

  // ---- Công việc ----
  @Get('tasks') @RequirePermission('task:read')
  tasks(@Auth() p: Principal, @Query('status') status = 'open') {
    return this.tx(p, (tx) => tx.selectFrom('tasks').selectAll().where('status', '=', status).where(taskScope(accessOf(p))).orderBy('due_at', 'asc').limit(200).execute());
  }

  @Post('tasks') @RequirePermission('task:write')
  @ApiDoc({ summary: 'Tạo công việc', body: CreateTaskBody })
  createTask(@Auth() p: Principal, @Body() body: unknown) {
    const b = CreateTaskBody.parse(body);
    return this.tx(p, (tx) => tx.insertInto('tasks').values({ tenant_id: p.tenantId, id: newId(), title: b.title, contact_id: b.contactId ?? null, assignee_id: b.assigneeId ?? p.userId, due_at: b.dueAt ?? null, created_by_type: 'user' }).returningAll().executeTakeFirstOrThrow());
  }

  @Post('tasks/:id/done') @RequirePermission('task:write')
  doneTask(@Auth() p: Principal, @Param('id') id: string) {
    return this.tx(p, (tx) => tx.updateTable('tasks').set({ status: 'done' }).where('id', '=', id).execute()).then(() => ({ ok: true }));
  }
}
