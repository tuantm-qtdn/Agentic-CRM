import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import type { Principal } from '@crm/auth';
import {
  changeTaskStatus, claimTask, suggestNextTask, contactInScope, contactTasks, createTask, createTaskType, getTask, listTasks, listTaskTypes, ListQuery, myTasks, notFound,
  stopRecurrence, TaskFilter, TaskInput, TaskStatusInput, TaskTypeInput, toggleChecklistItem, updateTask, UpdateTaskInput, updateTaskType, UpdateTaskTypeInput,
} from '@crm/domain';
import { accessOf, actorOf, ApiDoc, Auth, RequirePermission } from '@crm/nest-common';
import { z } from 'zod';
import { TenantController } from './base.js';
import { listQueryWith, Ok } from './schemas.js';

const uuid = z.string().uuid();
const ChecklistToggle = z.object({ done: z.boolean() });

/** M7 bước 1: công việc (T01 đến T07). */
@Controller()
export class TasksController extends TenantController {
  @Get('tasks') @RequirePermission('task:read')
  @ApiDoc({ summary: 'Danh sách việc (status=active|open|in_progress|done|cancelled|all; assignee=me|none|<id>; due=overdue|today|week|none)', query: listQueryWith(TaskFilter.shape) })
  list(@Auth() p: Principal, @Query() query: Record<string, string>) {
    return this.tx(p, (tx) => listTasks(tx, ListQuery.parse(query), TaskFilter.parse(query), accessOf(p), p.userId));
  }

  @Get('tasks/mine') @RequirePermission('task:read')
  @ApiDoc({ summary: 'Việc của tôi: quá hạn, hôm nay, sắp tới và hàng chờ của nhóm' })
  mine(@Auth() p: Principal) {
    return this.tx(p, (tx) => myTasks(tx, p.userId));
  }

  @Get('tasks/people') @RequirePermission('task:read')
  @ApiDoc({ summary: 'Nhân viên và nhóm để giao việc' })
  people(@Auth() p: Principal) {
    return this.tx(p, async (tx) => ({
      users: await tx.selectFrom('users').select(['id', 'full_name', 'branch_id', 'team_id', 'role']).where('status', 'not in', ['locked', 'left', 'expired'])
        .where('role', 'not in', ['agent', 'workflow']).orderBy('full_name').execute(),
      teams: await tx.selectFrom('teams').select(['id', 'name', 'branch_id']).orderBy('name').execute(),
    }));
  }

  @Get('tasks/types') @RequirePermission('task:read')
  @ApiDoc({ summary: 'Loại việc của cửa hàng (all=true: gồm loại đã tắt)' })
  types(@Auth() p: Principal, @Query('all') all?: string) {
    return this.tx(p, (tx) => listTaskTypes(tx, p.tenantId, { includeInactive: all === 'true' }));
  }

  @Post('tasks/types') @RequirePermission('settings:manage')
  @ApiDoc({ summary: 'Thêm loại việc', body: TaskTypeInput })
  createType(@Auth() p: Principal, @Body() body: unknown) {
    return this.tx(p, (tx) => createTaskType(tx, p.tenantId, body));
  }

  @Patch('tasks/types/:id') @RequirePermission('settings:manage')
  @ApiDoc({ summary: 'Sửa loại việc (tên, kết quả, danh sách kiểm, nhắc, báo trễ, bật tắt)', body: UpdateTaskTypeInput })
  updateType(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    return this.tx(p, (tx) => updateTaskType(tx, uuid.parse(id), body));
  }

  @Get('contacts/:id/tasks') @RequirePermission('task:read')
  @ApiDoc({ summary: 'Việc của một khách (đang mở trước)' })
  byContact(@Auth() p: Principal, @Param('id') id: string) {
    return this.tx(p, async (tx) => {
      if (!(await contactInScope(tx, uuid.parse(id), accessOf(p)))) throw notFound('khách hàng');
      return contactTasks(tx, id, accessOf(p));
    });
  }

  @Get('tasks/:id') @RequirePermission('task:read')
  @ApiDoc({ summary: 'Chi tiết việc' })
  get(@Auth() p: Principal, @Param('id') id: string) {
    return this.tx(p, (tx) => getTask(tx, uuid.parse(id), accessOf(p)));
  }

  @Post('tasks') @RequirePermission('task:write')
  @ApiDoc({ summary: 'Tạo việc (hạn theo giờ cụ thể hoặc số phút làm việc; giao người hoặc hàng chờ nhóm; lặp lại)', body: TaskInput })
  create(@Auth() p: Principal, @Body() body: unknown) {
    return this.tx(p, (tx) => createTask(tx, p.tenantId, TaskInput.parse(body), actorOf(p), { access: accessOf(p) }));
  }

  @Patch('tasks/:id') @RequirePermission('task:write')
  @ApiDoc({ summary: 'Sửa việc, giao lại, dời hạn', body: UpdateTaskInput })
  update(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    return this.tx(p, (tx) => updateTask(tx, p.tenantId, uuid.parse(id), body, actorOf(p), accessOf(p)));
  }

  @Post('tasks/:id/status') @RequirePermission('task:write') @HttpCode(200)
  @ApiDoc({ summary: 'Đổi trạng thái: bắt đầu, xong (chọn kết quả), hủy (ghi lý do), mở lại', body: TaskStatusInput })
  status(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    // Xong việc thì kèm gợi ý việc tiếp theo (nhân viên bấm để tạo, không tự tạo)
    return this.tx(p, async (tx) => {
      const t = await changeTaskStatus(tx, p.tenantId, uuid.parse(id), body, actorOf(p), accessOf(p));
      return { ...t, suggestion: await suggestNextTask(tx, t) };
    });
  }

  /** Giữ cho bản web cũ: xong không kèm kết quả. */
  @Post('tasks/:id/done') @RequirePermission('task:write') @HttpCode(200)
  @ApiDoc({ summary: 'Đánh dấu xong (loại việc có kết quả thì dùng tasks/:id/status)', response: Ok })
  async done(@Auth() p: Principal, @Param('id') id: string) {
    await this.tx(p, (tx) => changeTaskStatus(tx, p.tenantId, uuid.parse(id), { status: 'done' }, actorOf(p), accessOf(p)));
    return { ok: true as const };
  }

  @Post('tasks/:id/claim') @RequirePermission('task:write') @HttpCode(200)
  @ApiDoc({ summary: 'Nhận việc chờ trong hàng của nhóm' })
  claim(@Auth() p: Principal, @Param('id') id: string) {
    return this.tx(p, (tx) => claimTask(tx, p.tenantId, uuid.parse(id), p.userId, actorOf(p)));
  }

  @Post('tasks/:id/checklist/:itemId') @RequirePermission('task:write') @HttpCode(200)
  @ApiDoc({ summary: 'Đánh dấu một bước trong danh sách kiểm', body: ChecklistToggle })
  checklist(@Auth() p: Principal, @Param('id') id: string, @Param('itemId') itemId: string, @Body() body: unknown) {
    const b = ChecklistToggle.parse(body);
    return this.tx(p, (tx) => toggleChecklistItem(tx, uuid.parse(id), itemId, b.done, accessOf(p)));
  }

  @Post('tasks/:id/stop-recurrence') @RequirePermission('task:write') @HttpCode(200)
  @ApiDoc({ summary: 'Dừng lặp lại (việc hiện tại giữ nguyên)', response: Ok })
  async stopRepeat(@Auth() p: Principal, @Param('id') id: string) {
    await this.tx(p, async (tx) => {
      const t = await getTask(tx, uuid.parse(id), accessOf(p));
      if (!t.recurrence_id) throw notFound('chuỗi việc lặp lại');
      await stopRecurrence(tx, t.recurrence_id);
    });
    return { ok: true as const };
  }
}
