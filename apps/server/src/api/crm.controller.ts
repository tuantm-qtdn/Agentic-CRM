import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import type { Principal } from '@crm/auth';
import { newId } from '@crm/db';
import {
  createContact, CreateContactInput, createDeal, CreateDealInput, createLead, CreateLeadInput, getContact,
  contactInScope, contactScope, moveDealStage, notFound, pipelineBoard, recordConsent, searchContacts, taskScope,
} from '@crm/domain';
import { accessOf, actorOf, Auth, RequirePermission } from '@crm/nest-common';
import { z } from 'zod';
import { TenantController } from './base.js';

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
  listContacts(@Auth() p: Principal, @Query('q') q?: string, @Query('cursor') cursor?: string) {
    return this.tx(p, (tx) => searchContacts(tx, { query: q, cursor }, accessOf(p)));
  }

  @Post('contacts') @RequirePermission('contact:write')
  createContact(@Auth() p: Principal, @Body() body: unknown) {
    return this.tx(p, (tx) => createContact(tx, p.tenantId, CreateContactInput.parse(body), actorOf(p), { branchId: p.branchId }));
  }

  @Get('contacts/:id') @RequirePermission('contact:read')
  getContact(@Auth() p: Principal, @Param('id') id: string) {
    return this.tx(p, (tx) => getContact(tx, id, accessOf(p)));
  }

  @Post('contacts/:id/consents') @RequirePermission('contact:write')
  consent(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    const b = z.object({ channel: z.string(), purpose: z.enum(['transactional', 'care', 'marketing']), granted: z.boolean(), source: z.string().default('staff') }).parse(body);
    return this.tx(p, async (tx) => {
      if (!(await contactInScope(tx, id, accessOf(p)))) throw notFound('khách hàng');
      await recordConsent(tx, p.tenantId, { contactId: id, ...b, evidence: { by: p.userId } });
    }).then(() => ({ ok: true }));
  }

  // ---- Lead, cơ hội, pipeline ----
  @Get('leads') @RequirePermission('lead:read')
  leads(@Auth() p: Principal) {
    return this.tx(p, (tx) => tx.selectFrom('leads').innerJoin('contacts', 'contacts.id', 'leads.contact_id').where(contactScope(accessOf(p)))
      .select(['leads.id', 'leads.source', 'leads.status', 'leads.score', 'leads.score_reason', 'leads.created_at', 'contacts.full_name', 'contacts.id as contact_id'])
      .orderBy('leads.created_at', 'desc').limit(100).execute());
  }

  @Post('leads') @RequirePermission('lead:write')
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
  createDeal(@Auth() p: Principal, @Body() body: unknown) {
    return this.tx(p, (tx) => createDeal(tx, p.tenantId, CreateDealInput.parse(body), actorOf(p)));
  }

  @Post('deals/:id/stage') @RequirePermission('deal:write')
  moveDeal(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    const b = z.object({ stageId: z.string().uuid(), lostReason: z.string().optional() }).parse(body);
    return this.tx(p, (tx) => moveDealStage(tx, p.tenantId, id, b.stageId, actorOf(p), b.lostReason)).then(() => ({ ok: true }));
  }

  // ---- Công việc ----
  @Get('tasks') @RequirePermission('task:read')
  tasks(@Auth() p: Principal, @Query('status') status = 'open') {
    return this.tx(p, (tx) => tx.selectFrom('tasks').selectAll().where('status', '=', status).where(taskScope(accessOf(p))).orderBy('due_at', 'asc').limit(200).execute());
  }

  @Post('tasks') @RequirePermission('task:write')
  createTask(@Auth() p: Principal, @Body() body: unknown) {
    const b = z.object({ title: z.string().min(1), contactId: z.string().uuid().optional(), assigneeId: z.string().uuid().optional(), dueAt: z.string().optional() }).parse(body);
    return this.tx(p, (tx) => tx.insertInto('tasks').values({ tenant_id: p.tenantId, id: newId(), title: b.title, contact_id: b.contactId ?? null, assignee_id: b.assigneeId ?? p.userId, due_at: b.dueAt ?? null, created_by_type: 'user' }).returningAll().executeTakeFirstOrThrow());
  }

  @Post('tasks/:id/done') @RequirePermission('task:write')
  doneTask(@Auth() p: Principal, @Param('id') id: string) {
    return this.tx(p, (tx) => tx.updateTable('tasks').set({ status: 'done' }).where('id', '=', id).execute()).then(() => ({ ok: true }));
  }
}
