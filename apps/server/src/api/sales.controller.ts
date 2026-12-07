import { Body, Controller, Delete, ForbiddenException, Get, HttpCode, Inject, Param, Patch, Post, Put, Query, Req } from '@nestjs/common';
import { hasPermission, type Principal } from '@crm/auth';
import { withTenant, type Db, type Tx } from '@crm/db';
import {
  BoardFilter, CreateDealInput, createDeal, DealItemsInput, deletePipeline, getDeal, listPipelines, LoseDealInput, loseDeal, MoveDealInput, moveDealStage,
  orderFromDeal, PipelineInput, salesReport, SalesReportQuery, pipelineBoard, reopenDeal, savePipeline, setDealItems, UpdateDealInput, updateDeal, winDeal,
  AssignLeadInput, AssignmentRuleInput, assignLead, CaptureLeadInput, captureLead, ConvertLeadInput, convertLeadToDeal, CreateOrderInput, deleteAssignmentRule, DomainError,
  getLead, getSalesSettings, LeadFilter, LeadStatusInput, leadCounts, listAssignmentRules, listLeads, listReasons, ListQuery, markLeadContacted, quickOrderFromLead,
  REASON_KINDS, ReasonInput, saveAssignmentRule, saveReason, salesPickers, SalesSettingsPatch, setLeadStatus, submitWebForm, updateLead, UpdateLeadInput, updateSalesSettings, WebFormSubmission,
} from '@crm/domain';
import { accessOf, actorOf, ApiDoc, Auth, DB, PageOf, Public, RequirePermission } from '@crm/nest-common';
import { z } from 'zod';
import { TenantController } from './base.js';
import { LeadRow, listQueryWith, Ok } from './schemas.js';

const uuid = z.string().uuid();
const ContactedBody = z.object({ note: z.string().trim().max(1000).optional() });
const QuickOrderBody = z.object({ items: CreateOrderInput.shape.items });

/** M3: lead, giao lead, cấu hình bán hàng. */
@Controller()
export class SalesController extends TenantController {
  // ---- Lead ----
  @Get('leads') @RequirePermission('lead:read')
  @ApiDoc({ summary: 'Danh sách lead (sắp xếp: created_at, score, full_name, last_inquiry_at, first_contact_due_at). status=open: đang mở; owner=me|none|<id>; overdue=true: quá hạn liên hệ đầu', query: listQueryWith(LeadFilter.shape), response: PageOf(LeadRow) })
  leads(@Auth() p: Principal, @Query() query: Record<string, string>) {
    return this.tx(p, (tx) => listLeads(tx, ListQuery.parse(query), LeadFilter.parse(query), accessOf(p)));
  }

  @Get('leads/counts') @RequirePermission('lead:read')
  @ApiDoc({ summary: 'Số lead đang mở, chưa giao, quá hạn liên hệ đầu, đã chuyển 30 ngày' })
  counts(@Auth() p: Principal) { return this.tx(p, (tx) => leadCounts(tx, accessOf(p))); }

  @Post('leads') @RequirePermission('lead:write')
  @ApiDoc({ summary: 'Ghi nhận lead: khách đang có lead mở thì gộp vào, lead không phù hợp gần đây thì mở lại, còn lại tạo mới, chấm điểm và tự giao', body: CaptureLeadInput })
  create(@Auth() p: Principal, @Body() body: unknown) {
    return this.tx(p, (tx) => captureLead(tx, p.tenantId, CaptureLeadInput.parse(body), actorOf(p), { branchId: p.branchId, access: accessOf(p) }));
  }

  @Get('leads/:id') @RequirePermission('lead:read')
  @ApiDoc({ summary: 'Chi tiết lead: khách, người phụ trách, điểm và lý do, lịch sử' })
  get(@Auth() p: Principal, @Param('id') id: string) { return this.tx(p, (tx) => getLead(tx, uuid.parse(id), accessOf(p))); }

  @Patch('leads/:id') @RequirePermission('lead:write')
  @ApiDoc({ summary: 'Sửa nhu cầu, giá trị dự kiến, nguồn (chấm điểm lại)', body: UpdateLeadInput })
  update(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    return this.tx(p, (tx) => updateLead(tx, p.tenantId, uuid.parse(id), UpdateLeadInput.parse(body), actorOf(p), accessOf(p)));
  }

  @Post('leads/:id/contacted') @RequirePermission('lead:write') @HttpCode(200)
  @ApiDoc({ summary: 'Ghi nhận đã liên hệ khách (dừng đếm hạn liên hệ đầu)', body: ContactedBody })
  contacted(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    return this.tx(p, (tx) => markLeadContacted(tx, p.tenantId, uuid.parse(id), ContactedBody.parse(body ?? {}).note, actorOf(p), accessOf(p)));
  }

  @Post('leads/:id/status') @RequirePermission('lead:write') @HttpCode(200)
  @ApiDoc({ summary: 'Đổi trạng thái lead; không phù hợp bắt chọn lý do; new = mở lại', body: LeadStatusInput })
  status(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    return this.tx(p, (tx) => setLeadStatus(tx, p.tenantId, uuid.parse(id), LeadStatusInput.parse(body), actorOf(p), accessOf(p)));
  }

  @Post('leads/:id/assign') @RequirePermission('lead:write') @HttpCode(200)
  @ApiDoc({ summary: 'Giao lại lead cho người khác', body: AssignLeadInput })
  assign(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    return this.tx(p, (tx) => assignLead(tx, p.tenantId, uuid.parse(id), AssignLeadInput.parse(body), actorOf(p), accessOf(p)));
  }

  @Post('leads/:id/convert') @RequirePermission('deal:write') @HttpCode(200)
  @ApiDoc({ summary: 'Chuyển lead thành cơ hội (cửa hàng bật bước cơ hội)', body: ConvertLeadInput })
  convert(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    return this.tx(p, (tx) => convertLeadToDeal(tx, p.tenantId, uuid.parse(id), ConvertLeadInput.parse(body ?? {}), actorOf(p), accessOf(p)));
  }

  @Post('leads/:id/order') @RequirePermission('order:write') @HttpCode(200)
  @ApiDoc({ summary: 'Tạo đơn ngay từ lead (giá lấy từ danh mục), lead chuyển trạng thái đã chuyển', body: QuickOrderBody })
  quickOrder(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    if (!hasPermission(p, 'lead:write')) throw new ForbiddenException('Không có quyền sửa lead');
    return this.tx(p, (tx) => quickOrderFromLead(tx, p.tenantId, uuid.parse(id), QuickOrderBody.parse(body), actorOf(p), { access: accessOf(p), branchId: p.branchId }));
  }

  private async requireDealStep(tx: Tx) {
    if (!(await getSalesSettings(tx)).features.deals) {
      throw new DomainError('invalid', 'Cửa hàng đang tắt Bước cơ hội (pipeline).');
    }
  }

  // ---- Pipeline (LP-07) ----
  @Get('pipelines') @RequirePermission('deal:read')
  @ApiDoc({ summary: 'Pipeline và giai đoạn (all=true gồm pipeline đã ẩn)' })
  pipelines(@Auth() p: Principal, @Query('all') all?: string) {
    return this.tx(p, async (tx) => {
      const includeInactive = all === 'true';
      if (!includeInactive && !(await getSalesSettings(tx)).features.deals) return [];
      return listPipelines(tx, includeInactive);
    });
  }

  @Post('pipelines') @RequirePermission('settings:manage')
  @ApiDoc({ summary: 'Thêm pipeline (giới hạn theo gói)', body: PipelineInput })
  addPipeline(@Auth() p: Principal, @Body() body: unknown) { return this.tx(p, (tx) => savePipeline(tx, p.tenantId, null, PipelineInput.parse(body), actorOf(p))); }

  @Put('pipelines/:id') @RequirePermission('settings:manage')
  @ApiDoc({ summary: 'Sửa pipeline và giai đoạn theo thứ tự (giai đoạn còn cơ hội thì không xóa được)', body: PipelineInput })
  editPipeline(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    return this.tx(p, (tx) => savePipeline(tx, p.tenantId, uuid.parse(id), PipelineInput.parse(body), actorOf(p)));
  }

  @Delete('pipelines/:id') @RequirePermission('settings:manage')
  @ApiDoc({ summary: 'Xóa pipeline chưa có cơ hội', response: Ok })
  removePipeline(@Auth() p: Principal, @Param('id') id: string) { return this.tx(p, (tx) => deletePipeline(tx, p.tenantId, uuid.parse(id), actorOf(p))); }

  @Get('pipelines/:id/board') @RequirePermission('deal:read')
  @ApiDoc({ summary: 'Kanban: cột theo giai đoạn, tổng tiền, tổng có trọng số, thẻ nằm yên quá lâu. Cột Thắng/Thua chỉ gồm cơ hội chốt 30 ngày gần đây', query: BoardFilter })
  board(@Auth() p: Principal, @Param('id') id: string, @Query() query: Record<string, string>) {
    return this.tx(p, async (tx) => {
      await this.requireDealStep(tx);
      return pipelineBoard(tx, uuid.parse(id), BoardFilter.parse(query), accessOf(p));
    });
  }

  // ---- Cơ hội (LP-08) ----
  @Post('deals') @RequirePermission('deal:write')
  @ApiDoc({ summary: 'Tạo cơ hội ở giai đoạn đầu của pipeline', body: CreateDealInput })
  createDeal(@Auth() p: Principal, @Body() body: unknown) {
    return this.tx(p, async (tx) => {
      await this.requireDealStep(tx);
      return createDeal(tx, p.tenantId, CreateDealInput.parse(body), actorOf(p), { branchId: p.branchId, access: accessOf(p) });
    });
  }

  @Get('deals/:id') @RequirePermission('deal:read')
  @ApiDoc({ summary: 'Chi tiết cơ hội: khách, sản phẩm, giai đoạn, lịch sử giai đoạn, lý do thua, đơn' })
  deal(@Auth() p: Principal, @Param('id') id: string) { return this.tx(p, (tx) => getDeal(tx, uuid.parse(id), accessOf(p))); }

  @Patch('deals/:id') @RequirePermission('deal:write')
  @ApiDoc({ summary: 'Sửa tên, giá trị (khi chưa có sản phẩm), ngày dự kiến chốt, xác suất, người phụ trách, ghi chú', body: UpdateDealInput })
  updateDeal(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    return this.tx(p, (tx) => updateDeal(tx, p.tenantId, uuid.parse(id), UpdateDealInput.parse(body), actorOf(p), accessOf(p)));
  }

  @Put('deals/:id/items') @RequirePermission('deal:write')
  @ApiDoc({ summary: 'Thay sản phẩm trong cơ hội: giá lấy từ danh mục, chiết khấu trong giới hạn cửa hàng (người có quyền cài đặt không giới hạn)', body: DealItemsInput })
  items(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    return this.tx(p, (tx) => setDealItems(tx, p.tenantId, uuid.parse(id), DealItemsInput.parse(body), actorOf(p), { access: accessOf(p), unlimitedDiscount: hasPermission(p, 'settings:manage') }));
  }

  @Post('deals/:id/stage') @RequirePermission('deal:write') @HttpCode(200)
  @ApiDoc({ summary: 'Đổi giai đoạn (kéo thả). Sang Thua bắt chọn lý do; cơ hội đã chốt phải mở lại trước', body: MoveDealInput })
  moveDeal(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    return this.tx(p, (tx) => moveDealStage(tx, p.tenantId, uuid.parse(id), MoveDealInput.parse(body), actorOf(p), { access: accessOf(p) }));
  }

  @Post('deals/:id/won') @RequirePermission('deal:write') @HttpCode(200)
  @ApiDoc({ summary: 'Đánh dấu thắng' })
  won(@Auth() p: Principal, @Param('id') id: string) { return this.tx(p, (tx) => winDeal(tx, p.tenantId, uuid.parse(id), actorOf(p), accessOf(p))); }

  @Post('deals/:id/lost') @RequirePermission('deal:write') @HttpCode(200)
  @ApiDoc({ summary: 'Đánh dấu thua, bắt chọn lý do', body: LoseDealInput })
  lost(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    return this.tx(p, (tx) => loseDeal(tx, p.tenantId, uuid.parse(id), LoseDealInput.parse(body), actorOf(p), accessOf(p)));
  }

  @Post('deals/:id/reopen') @RequirePermission('deal:write') @HttpCode(200)
  @ApiDoc({ summary: 'Mở lại cơ hội đã thắng hoặc thua (về giai đoạn trước khi chốt)' })
  reopen(@Auth() p: Principal, @Param('id') id: string) { return this.tx(p, (tx) => reopenDeal(tx, p.tenantId, uuid.parse(id), actorOf(p), accessOf(p))); }

  @Post('deals/:id/order') @RequirePermission('order:write') @HttpCode(200)
  @ApiDoc({ summary: 'Tạo đơn từ cơ hội đã thắng (sản phẩm trong cơ hội, giá theo danh mục)' })
  dealOrder(@Auth() p: Principal, @Param('id') id: string) {
    if (!hasPermission(p, 'deal:write')) throw new ForbiddenException('Không có quyền sửa cơ hội');
    return this.tx(p, (tx) => orderFromDeal(tx, p.tenantId, uuid.parse(id), actorOf(p), { access: accessOf(p), branchId: p.branchId }));
  }

  // ---- Báo cáo (LP-10) ----
  @Get('sales/report') @RequirePermission('report:read')
  @ApiDoc({ summary: 'Báo cáo bán hàng: phễu lead → chuyển → thắng, tỷ lệ thắng theo nguồn và người, lý do thua, dự báo theo tháng, thời gian ở từng giai đoạn', query: SalesReportQuery })
  report(@Auth() p: Principal, @Query() query: Record<string, string>) {
    return this.tx(p, (tx) => salesReport(tx, SalesReportQuery.parse(query), accessOf(p)));
  }

  @Get('sales/pickers') @RequirePermission('lead:read')
  @ApiDoc({ summary: 'Danh sách chọn: nhân viên đang làm, nhóm, chi nhánh, pipeline, lý do đang dùng' })
  pickers(@Auth() p: Principal) { return this.tx(p, (tx) => salesPickers(tx)); }

  // ---- Cấu hình bán hàng ----
  @Get('sales/settings') @RequirePermission('lead:read')
  @ApiDoc({ summary: 'Cấu hình bán hàng: tính năng bật tắt, hạn liên hệ đầu, chấm điểm, form web (khóa form chỉ trả cho người có quyền cài đặt)' })
  settings(@Auth() p: Principal) {
    return this.tx(p, async (tx) => {
      const s = await getSalesSettings(tx);
      return hasPermission(p, 'settings:manage') ? s : { ...s, forms: s.forms.map(({ token: _t, ...f }) => f) };
    });
  }

  @Patch('sales/settings') @RequirePermission('settings:manage')
  @ApiDoc({ summary: 'Sửa cấu hình bán hàng (gửi phần muốn đổi)', body: SalesSettingsPatch })
  saveSettings(@Auth() p: Principal, @Body() body: unknown) {
    return this.tx(p, (tx) => updateSalesSettings(tx, p.tenantId, SalesSettingsPatch.parse(body), actorOf(p)));
  }

  @Get('sales/reasons') @RequirePermission('lead:read')
  @ApiDoc({ summary: 'Danh mục lý do (kind=lead_disqualified|deal_lost|order_cancelled; all=true gồm cả lý do đã ẩn)' })
  reasons(@Auth() p: Principal, @Query('kind') kind?: string, @Query('all') all?: string) {
    const k = kind ? z.enum(REASON_KINDS).parse(kind) : undefined;
    return this.tx(p, (tx) => listReasons(tx, k, all === 'true'));
  }

  @Post('sales/reasons') @RequirePermission('settings:manage')
  @ApiDoc({ summary: 'Thêm lý do', body: ReasonInput })
  addReason(@Auth() p: Principal, @Body() body: unknown) { return this.tx(p, (tx) => saveReason(tx, p.tenantId, null, ReasonInput.parse(body), actorOf(p))); }

  @Put('sales/reasons/:id') @RequirePermission('settings:manage')
  @ApiDoc({ summary: 'Sửa hoặc ẩn lý do', body: ReasonInput })
  editReason(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    return this.tx(p, (tx) => saveReason(tx, p.tenantId, uuid.parse(id), ReasonInput.parse(body), actorOf(p)));
  }

  @Get('sales/assignment-rules') @RequirePermission('lead:read')
  @ApiDoc({ summary: 'Quy tắc giao lead theo thứ tự xét' })
  rules(@Auth() p: Principal) { return this.tx(p, (tx) => listAssignmentRules(tx)); }

  @Post('sales/assignment-rules') @RequirePermission('settings:manage')
  @ApiDoc({ summary: 'Thêm quy tắc giao lead', body: AssignmentRuleInput })
  addRule(@Auth() p: Principal, @Body() body: unknown) { return this.tx(p, (tx) => saveAssignmentRule(tx, p.tenantId, null, AssignmentRuleInput.parse(body), actorOf(p))); }

  @Put('sales/assignment-rules/:id') @RequirePermission('settings:manage')
  @ApiDoc({ summary: 'Sửa quy tắc giao lead', body: AssignmentRuleInput })
  editRule(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    return this.tx(p, (tx) => saveAssignmentRule(tx, p.tenantId, uuid.parse(id), AssignmentRuleInput.parse(body), actorOf(p)));
  }

  @Delete('sales/assignment-rules/:id') @RequirePermission('settings:manage')
  @ApiDoc({ summary: 'Xóa quy tắc giao lead', response: Ok })
  deleteRule(@Auth() p: Principal, @Param('id') id: string) { return this.tx(p, (tx) => deleteAssignmentRule(tx, p.tenantId, uuid.parse(id), actorOf(p))); }
}

/** Giới hạn đơn giản theo IP cho form công khai: tối đa 10 lần mỗi 10 phút. */
const hits = new Map<string, number[]>();
function allow(key: string, max = 10, windowMs = 600_000) {
  const now = Date.now();
  const list = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
  if (list.length >= max) return false;
  list.push(now); hits.set(key, list);
  if (hits.size > 10_000) hits.clear();
  return true;
}

/** Form web nhúng trên website cửa hàng (LP-01): không đăng nhập, xác thực bằng khóa của form. */
@Controller('public/forms')
export class WebFormController {
  constructor(@Inject(DB) private readonly db: Db) {}

  @Public() @Post(':tenantId/:formId') @HttpCode(202)
  @ApiDoc({ summary: 'Khách gửi form: họ tên, SĐT hoặc email, nhu cầu. Tạo hoặc gắn với khách có sẵn rồi ghi nhận lead', query: z.object({ token: z.string() }), body: WebFormSubmission })
  async submit(@Param('tenantId') tenantId: string, @Param('formId') formId: string, @Query('token') token: string, @Body() body: unknown, @Req() req: { ip?: string; headers: Record<string, string | string[] | undefined> }) {
    const ids = z.object({ tenantId: uuid, formId: z.string().min(6).max(40), token: z.string().min(16).max(100) }).parse({ tenantId, formId, token });
    const ip = String(req.headers['x-forwarded-for'] ?? req.ip ?? '').split(',')[0]!.trim();
    if (!allow(`${ids.formId}:${ip}`)) throw new DomainError('invalid', 'Bạn gửi quá nhiều lần, vui lòng thử lại sau ít phút');
    const input = WebFormSubmission.parse(body ?? {});
    await withTenant(this.db, ids.tenantId, (tx) => submitWebForm(tx, ids.tenantId, ids.formId, ids.token, input));
    return { ok: true, message: 'Cảm ơn bạn, cửa hàng sẽ liên hệ sớm' };
  }
}
