import { Body, Controller, Get, HttpCode, Inject, Param, Patch, Post, Query } from '@nestjs/common';
import type { Principal } from '@crm/auth';
import { withTenant, type Db } from '@crm/db';
import {
  cancelRunByUser, createWorkflow, CreateWorkflowInput, exportWorkflow, getRunDetail, getWorkflow, importWorkflow, ImportWorkflowInput, ListQuery, listNotifications,
  listWorkflowRuns, listWorkflows, manualWorkflows, markNotificationsRead, ManualRunInput, publishWorkflow, restoreVersion, retryRun, runManually, RunFilter, saveDraft,
  SaveDraftInput, setWorkflowStatus, startFromWebhook, testWorkflow, TestRunInput, workflowCatalog, workflowPickers, WorkflowFilter, workflowStats,
} from '@crm/domain';
import { actorOf, ApiDoc, Auth, DB, PageOf, Public, RequirePermission } from '@crm/nest-common';
import { z } from 'zod';
import { TenantController } from './base.js';
import { listQueryWith, Ok } from './schemas.js';

const ts = z.string().describe('ISO 8601');
const uuid = z.string().uuid();
const WorkflowRow = z.object({
  id: uuid, name: z.string(), description: z.string().nullable(), status: z.enum(['draft', 'active', 'paused', 'archived']), trigger_kind: z.string(),
  active_version: z.number().nullable(), template_key: z.string().nullable(), is_system: z.boolean(), owner_id: uuid.nullable(), created_at: ts, updated_at: ts,
  runs_7d: z.number(), failed_7d: z.number(), open_runs: z.number(),
});
const RunRow = z.object({
  id: uuid, workflow_id: uuid, workflow_name: z.string(), version: z.number(), subject_type: z.string(), subject_id: uuid.nullable(), contact_id: uuid.nullable(),
  contact_name: z.string().nullable(), status: z.enum(['running', 'waiting', 'waiting_approval', 'failed', 'completed', 'cancelled']), error: z.string().nullable(),
  started_at: ts, finished_at: ts.nullable(), updated_at: ts,
});
const StatusBody = z.object({ status: z.enum(['active', 'paused', 'archived']) });

/** M18: workflow động — danh sách, trình dựng, bật/tạm dừng, phiên bản, thử, lịch sử chạy. */
@Controller()
export class AutomationController extends TenantController {
  @Get('workflows/catalog') @RequirePermission('workflow:read')
  @ApiDoc({ summary: 'Danh mục cho trình dựng: trigger, loại bước, trường điều kiện, biến chèn, 10 mẫu' })
  catalog(@Auth() p: Principal) { return this.tx(p, (tx) => workflowCatalog(tx)); }

  @Get('workflows/pickers') @RequirePermission('workflow:manage')
  @ApiDoc({ summary: 'Người, nhóm, vai trò, giai đoạn, phân khúc để chọn trong trình dựng' })
  pickers(@Auth() p: Principal) { return this.tx(p, (tx) => workflowPickers(tx, p.userId)); }

  @Get('workflows/stats') @RequirePermission('workflow:read')
  @ApiDoc({ summary: 'Số workflow đang bật, lần chạy 7 ngày, lỗi, chờ duyệt; giới hạn theo gói (null = không giới hạn)' })
  stats(@Auth() p: Principal) { return this.tx(p, (tx) => workflowStats(tx)); }

  @Get('workflows') @RequirePermission('workflow:read')
  @ApiDoc({ summary: 'Danh sách workflow kèm số lần chạy 7 ngày, tỷ lệ lỗi (sắp xếp: name, updated_at, created_at)', query: listQueryWith(WorkflowFilter.shape), response: PageOf(WorkflowRow) })
  list(@Auth() p: Principal, @Query() query: Record<string, string>) {
    return this.tx(p, (tx) => listWorkflows(tx, ListQuery.parse(query), WorkflowFilter.parse(query)));
  }

  @Get('workflows/manual') @RequirePermission('workflow:run')
  @ApiDoc({ summary: 'Workflow chạy tay được trên khách theo vai trò của mình' })
  manual(@Auth() p: Principal) { return this.tx(p, (tx) => manualWorkflows(tx, p.role)); }

  @Post('workflows') @RequirePermission('workflow:manage')
  @ApiDoc({ summary: 'Tạo workflow (trống hoặc từ mẫu). Là bản nháp, chưa chạy', body: CreateWorkflowInput })
  create(@Auth() p: Principal, @Body() body: unknown) {
    return this.tx(p, (tx) => createWorkflow(tx, p.tenantId, CreateWorkflowInput.parse(body), actorOf(p)));
  }

  @Post('workflows/import') @RequirePermission('settings:manage')
  @ApiDoc({ summary: 'Nhập workflow từ tệp JSON đã xuất (người, nhóm, phân khúc phải chọn lại)', body: ImportWorkflowInput })
  import(@Auth() p: Principal, @Body() body: unknown) {
    return this.tx(p, (tx) => importWorkflow(tx, p.tenantId, ImportWorkflowInput.parse(body), actorOf(p)));
  }

  @Get('workflows/:id') @RequirePermission('workflow:read')
  @ApiDoc({ summary: 'Workflow: bản nháp, lỗi cấu hình từng bước, các phiên bản' })
  get(@Auth() p: Principal, @Param('id') id: string) { return this.tx(p, (tx) => getWorkflow(tx, id)); }

  @Patch('workflows/:id') @RequirePermission('workflow:manage')
  @ApiDoc({ summary: 'Lưu nháp (không ảnh hưởng lần chạy nào). Trả về lỗi cấu hình để tô tại bước', body: SaveDraftInput })
  save(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    return this.tx(p, (tx) => saveDraft(tx, p.tenantId, id, SaveDraftInput.parse(body), actorOf(p)));
  }

  @Post('workflows/:id/publish') @RequirePermission('workflow:publish') @HttpCode(200)
  @ApiDoc({ summary: 'Bật: kiểm tra rồi tạo phiên bản mới. Lần chạy dở vẫn theo phiên bản cũ' })
  publish(@Auth() p: Principal, @Param('id') id: string) { return this.tx(p, (tx) => publishWorkflow(tx, p.tenantId, id, actorOf(p))); }

  @Post('workflows/:id/status') @RequirePermission('workflow:publish') @HttpCode(200)
  @ApiDoc({ summary: 'Tạm dừng, bật lại hoặc lưu trữ (lưu trữ thì hủy các lần chạy dở)', body: StatusBody })
  status(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    return this.tx(p, (tx) => setWorkflowStatus(tx, p.tenantId, id, StatusBody.parse(body).status, actorOf(p)));
  }

  @Post('workflows/:id/versions/:version/restore') @RequirePermission('workflow:manage') @HttpCode(200)
  @ApiDoc({ summary: 'Chép phiên bản cũ vào bản nháp (bật lại để dùng)' })
  restore(@Auth() p: Principal, @Param('id') id: string, @Param('version') version: string) {
    return this.tx(p, (tx) => restoreVersion(tx, p.tenantId, id, z.coerce.number().int().min(1).parse(version), actorOf(p)));
  }

  @Post('workflows/:id/test') @RequirePermission('workflow:manage') @HttpCode(200)
  @ApiDoc({ summary: 'Chạy khô trên một khách: từng bước sẽ làm gì, bị chặn vì sao. Không ghi, không gửi', body: TestRunInput })
  test(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    return this.tx(p, (tx) => testWorkflow(tx, id, TestRunInput.parse(body ?? {})));
  }

  @Post('workflows/:id/run') @RequirePermission('workflow:run') @HttpCode(200)
  @ApiDoc({ summary: 'Bấm chạy tay workflow trên một khách', body: ManualRunInput })
  run(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    return this.tx(p, (tx) => runManually(tx, p.tenantId, id, ManualRunInput.parse(body), actorOf(p), p.role));
  }

  @Get('workflows/:id/export') @RequirePermission('settings:manage')
  @ApiDoc({ summary: 'Xuất workflow ra JSON để nhập vào cửa hàng khác' })
  export(@Auth() p: Principal, @Param('id') id: string) { return this.tx(p, (tx) => exportWorkflow(tx, id)); }

  // ---- Lần chạy ----
  @Get('workflow-runs') @RequirePermission('workflow:read')
  @ApiDoc({ summary: 'Lịch sử chạy (lọc theo workflow, trạng thái, khách, ngày)', query: listQueryWith(RunFilter.shape), response: PageOf(RunRow) })
  runs(@Auth() p: Principal, @Query() query: Record<string, string>) {
    return this.tx(p, (tx) => listWorkflowRuns(tx, ListQuery.parse(query), RunFilter.parse(query)));
  }

  @Get('workflow-runs/:id') @RequirePermission('workflow:read')
  @ApiDoc({ summary: 'Chi tiết lần chạy: từng bước, bước đang chờ, sơ đồ phiên bản đã chạy' })
  runDetail(@Auth() p: Principal, @Param('id') id: string) { return this.tx(p, (tx) => getRunDetail(tx, id)); }

  @Post('workflow-runs/:id/retry') @RequirePermission('workflow:manage') @HttpCode(200)
  @ApiDoc({ summary: 'Chạy lại từ bước lỗi (bước đã xong không chạy lại)', response: Ok })
  retry(@Auth() p: Principal, @Param('id') id: string) { return this.tx(p, (tx) => retryRun(tx, p.tenantId, id, actorOf(p))); }

  @Post('workflow-runs/:id/cancel') @RequirePermission('workflow:manage') @HttpCode(200)
  @ApiDoc({ summary: 'Dừng một lần chạy', response: Ok })
  cancel(@Auth() p: Principal, @Param('id') id: string) { return this.tx(p, (tx) => cancelRunByUser(tx, p.tenantId, id, actorOf(p))); }

  // ---- Thông báo nội bộ ----
  @Get('notifications')
  @ApiDoc({ summary: 'Thông báo của tôi (mới nhất trước) và số chưa đọc' })
  notifications(@Auth() p: Principal) { return this.tx(p, (tx) => listNotifications(tx, p.userId)); }

  @Post('notifications/read') @HttpCode(200)
  @ApiDoc({ summary: 'Đánh dấu đã đọc (không gửi ids: tất cả)', body: z.object({ ids: z.array(uuid).max(100).optional() }), response: Ok })
  readNotifications(@Auth() p: Principal, @Body() body: unknown) {
    return this.tx(p, (tx) => markNotificationsRead(tx, p.userId, z.object({ ids: z.array(uuid).max(100).optional() }).parse(body ?? {}).ids));
  }
}

/** Webhook vào của workflow (trigger "Webhook từ hệ thống khác"): xác thực bằng khóa trong URL. */
@Controller('public/hooks')
export class WorkflowHookController {
  constructor(@Inject(DB) private readonly db: Db) {}

  @Public() @Post('workflows/:tenantId/:workflowId') @HttpCode(202)
  @ApiDoc({ summary: 'Gọi workflow từ hệ thống khác. Nội dung JSON; có phone hoặc email thì gắn với khách đó', query: z.object({ token: z.string() }) })
  async hook(@Param('tenantId') tenantId: string, @Param('workflowId') workflowId: string, @Query('token') token: string, @Body() body: unknown) {
    const ids = z.object({ tenantId: uuid, workflowId: uuid, token: z.string().min(10).max(100) }).parse({ tenantId, workflowId, token });
    const payload = z.record(z.string(), z.unknown()).parse(body ?? {});
    const r = await withTenant(this.db, ids.tenantId, (tx) => startFromWebhook(tx, ids.tenantId, ids.workflowId, ids.token, payload));
    return { accepted: r.status === 'started', status: r.status };
  }
}
