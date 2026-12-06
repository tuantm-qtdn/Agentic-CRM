import { Body, Controller, Delete, ForbiddenException, Get, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { Permissions, type Principal } from '@crm/auth';
import {
  AuditFilter, hiddenCustomKeys, applyIndustryPack, CustomEntities, customFieldMeta, deleteCustomField, listAuditLogs, listCustomFields, ListQuery, reorderCustomFields, ReorderCustomFieldsInput,
  saveCustomField, SaveCustomFieldInput, setCustomFieldHidden,
  deleteBranch, deleteRole, deleteTeam, handoverPreview, inviteUser, InviteUserInput, listBranches, listRoles, listTeams, listUsers,
  offboardUser, OffboardInput, resendInvite, saveBranch, SaveBranchInput, saveRole, SaveRoleInput, saveTeam, SaveTeamInput,
  updateUser, UpdateUserInput,
} from '@crm/domain';
import { accessOf, actorOf, ApiDoc, Auth, invalidatePrincipals, managerOf, PageOf, RequirePermission } from '@crm/nest-common';
import { z } from 'zod';
import { AuditRow, CustomFieldMeta, CustomFieldRow, listQueryWith, Ok } from './schemas.js';
import { TenantController } from './base.js';

/** Quản lý có chi nhánh chỉ quản lý nhóm trong chi nhánh của mình; Chủ cửa hàng không giới hạn. */
function teamInput(p: Principal, body: unknown) {
  const input = SaveTeamInput.parse(body);
  if (p.role !== 'owner' && p.branchId && input.branchId !== p.branchId) throw new ForbiddenException('Chỉ quản lý được nhóm trong chi nhánh của mình');
  return input;
}

const HandoverCounts = z.object({ contacts: z.number(), leads: z.number(), deals: z.number(), tasks: z.number(), conversations: z.number() });

/**
 * Quản trị tenant (M1): người dùng, nhóm, chi nhánh (quyền user:manage); vai trò và quyền (settings:manage).
 * Người không phải Chủ chỉ quản trị được nhân viên có vai trò thấp hơn mình (luật trong @crm/domain).
 */
@Controller('admin')
export class AdminController extends TenantController {
  @Get('permissions') @RequirePermission('user:manage')
  permissions() {
    return Permissions;
  }

  // ---- Người dùng ----
  @Get('users') @RequirePermission('user:manage')
  users(@Auth() p: Principal, @Query('q') q?: string, @Query('role') role?: string, @Query('branchId') branchId?: string, @Query('teamId') teamId?: string, @Query('status') status?: string) {
    return this.tx(p, (tx) => listUsers(tx, { query: q, role, branchId, teamId, status }));
  }

  @Post('users') @RequirePermission('user:manage')
  @ApiDoc({ summary: 'Mời nhân viên (lời mời hết hạn sau 7 ngày)', body: InviteUserInput })
  invite(@Auth() p: Principal, @Body() body: unknown) {
    return this.tx(p, (tx) => inviteUser(tx, p.tenantId, InviteUserInput.parse(body), actorOf(p), managerOf(p)));
  }

  @Patch('users/:id') @RequirePermission('user:manage')
  @ApiDoc({ summary: 'Sửa nhân viên: vai trò, chi nhánh, nhóm, khóa/mở khóa', body: UpdateUserInput })
  async updateUser(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    const r = await this.tx(p, (tx) => updateUser(tx, p.tenantId, id, UpdateUserInput.parse(body), actorOf(p), managerOf(p)));
    invalidatePrincipals(p.tenantId);
    return r;
  }

  @Post('users/:id/resend-invite') @RequirePermission('user:manage')
  @ApiDoc({ summary: 'Gửi lại lời mời, gia hạn thêm 7 ngày' })
  resendInvite(@Auth() p: Principal, @Param('id') id: string) {
    return this.tx(p, (tx) => resendInvite(tx, p.tenantId, id, actorOf(p), managerOf(p)));
  }

  @Get('users/:id/handover') @RequirePermission('user:manage')
  @ApiDoc({ summary: 'Xem trước số bản ghi sẽ bàn giao khi nhân viên nghỉ việc', response: HandoverCounts })
  handover(@Auth() p: Principal, @Param('id') id: string) {
    return this.tx(p, (tx) => handoverPreview(tx, id));
  }

  @Post('users/:id/offboard') @RequirePermission('user:manage')
  @ApiDoc({ summary: 'Cho nhân viên nghỉ việc: bàn giao khách, lead, deal, việc, hội thoại rồi khóa vĩnh viễn', body: OffboardInput })
  async offboard(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    const r = await this.tx(p, (tx) => offboardUser(tx, p.tenantId, id, OffboardInput.parse(body), actorOf(p), managerOf(p)));
    invalidatePrincipals(p.tenantId);
    return r;
  }

  // ---- Vai trò ----
  @Get('roles') @RequirePermission('user:manage')
  roles(@Auth() p: Principal) {
    return this.tx(p, (tx) => listRoles(tx));
  }

  @Put('roles/:key') @RequirePermission('settings:manage')
  async saveRole(@Auth() p: Principal, @Param('key') key: string, @Body() body: unknown) {
    const r = await this.tx(p, (tx) => saveRole(tx, p.tenantId, SaveRoleInput.parse({ ...(body as object), key }), actorOf(p)));
    invalidatePrincipals(p.tenantId);
    return r;
  }

  @Delete('roles/:key') @RequirePermission('settings:manage')
  async deleteRole(@Auth() p: Principal, @Param('key') key: string) {
    await this.tx(p, (tx) => deleteRole(tx, p.tenantId, key, actorOf(p)));
    invalidatePrincipals(p.tenantId);
    return { ok: true };
  }

  // ---- Chi nhánh ----
  @Get('branches') @RequirePermission('user:manage')
  branches(@Auth() p: Principal) {
    return this.tx(p, (tx) => listBranches(tx));
  }

  @Post('branches') @RequirePermission('settings:manage')
  createBranch(@Auth() p: Principal, @Body() body: unknown) {
    return this.tx(p, (tx) => saveBranch(tx, p.tenantId, null, SaveBranchInput.parse(body), actorOf(p)));
  }

  @Patch('branches/:id') @RequirePermission('settings:manage')
  updateBranch(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    return this.tx(p, (tx) => saveBranch(tx, p.tenantId, id, SaveBranchInput.parse(body), actorOf(p)));
  }

  @Delete('branches/:id') @RequirePermission('settings:manage')
  async deleteBranch(@Auth() p: Principal, @Param('id') id: string) {
    await this.tx(p, (tx) => deleteBranch(tx, p.tenantId, id, actorOf(p)));
    invalidatePrincipals(p.tenantId);
    return { ok: true };
  }

  // ---- Nhóm ----
  @Get('teams') @RequirePermission('user:manage')
  teams(@Auth() p: Principal, @Query('branchId') branchId?: string) {
    return this.tx(p, (tx) => listTeams(tx, branchId));
  }

  @Post('teams') @RequirePermission('user:manage')
  @ApiDoc({ summary: 'Tạo nhóm trong chi nhánh', body: SaveTeamInput })
  async createTeam(@Auth() p: Principal, @Body() body: unknown) {
    const r = await this.tx(p, (tx) => saveTeam(tx, p.tenantId, null, teamInput(p, body), actorOf(p)));
    invalidatePrincipals(p.tenantId);
    return r;
  }

  @Patch('teams/:id') @RequirePermission('user:manage')
  @ApiDoc({ summary: 'Sửa nhóm', body: SaveTeamInput })
  async updateTeam(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    const r = await this.tx(p, (tx) => saveTeam(tx, p.tenantId, id, teamInput(p, body), actorOf(p)));
    invalidatePrincipals(p.tenantId);
    return r;
  }

  @Delete('teams/:id') @RequirePermission('user:manage')
  @ApiDoc({ summary: 'Xóa nhóm (thành viên rời nhóm)', response: Ok })
  async deleteTeam(@Auth() p: Principal, @Param('id') id: string) {
    await this.tx(p, (tx) => deleteTeam(tx, p.tenantId, id, actorOf(p)));
    invalidatePrincipals(p.tenantId);
    return { ok: true as const };
  }

  // ---- Nhật ký thao tác ----
  @Get('audit-logs') @RequirePermission('audit:read')
  @ApiDoc({ summary: 'Nhật ký thao tác (lọc theo đối tượng, người làm, hành động, thời gian)', query: listQueryWith(AuditFilter.shape), response: PageOf(AuditRow) })
  auditLogs(@Auth() p: Principal, @Query() query: Record<string, string>) {
    const q = ListQuery.parse(query);
    const f = AuditFilter.parse(query);
    return this.tx(p, async (tx) => listAuditLogs(tx, q, f, { hideKeys: await hiddenCustomKeys(tx, accessOf(p)) }));
  }

  // ---- Trường tùy chỉnh (BĐS 1, phần A) ----
  @Get('custom-fields') @RequirePermission('settings:manage')
  @ApiDoc({ summary: 'Mọi trường tùy chỉnh của một đối tượng, gồm trường đã ẩn (màn quản trị)', query: z.object({ entity: z.enum(CustomEntities).optional() }), response: z.array(CustomFieldRow) })
  adminCustomFields(@Auth() p: Principal, @Query('entity') entity?: string) {
    const e = entity ? z.enum(CustomEntities).parse(entity) : undefined;
    return this.tx(p, (tx) => listCustomFields(tx, e, { includeHidden: true }));
  }

  @Get('custom-fields/meta') @RequirePermission('settings:manage')
  @ApiDoc({ summary: 'Danh mục cho màn quản trị trường: đối tượng, kiểu, giai đoạn của từng đối tượng, vai trò', response: CustomFieldMeta })
  customFieldMeta(@Auth() p: Principal) {
    return this.tx(p, (tx) => customFieldMeta(tx));
  }

  @Put('custom-fields') @RequirePermission('settings:manage')
  @ApiDoc({ summary: 'Thêm hoặc sửa trường tùy chỉnh (theo đối tượng + mã trường). Đổi kiểu bị chặn', body: SaveCustomFieldInput, response: CustomFieldRow })
  saveCustomField(@Auth() p: Principal, @Body() body: unknown) {
    return this.tx(p, (tx) => saveCustomField(tx, p.tenantId, SaveCustomFieldInput.parse(body), actorOf(p)));
  }

  @Put('custom-fields/order') @RequirePermission('settings:manage')
  @ApiDoc({ summary: 'Đổi thứ tự và nhóm các trường của một đối tượng (kéo thả)', body: ReorderCustomFieldsInput, response: z.array(CustomFieldRow) })
  reorderCustomFields(@Auth() p: Principal, @Body() body: unknown) {
    return this.tx(p, (tx) => reorderCustomFields(tx, p.tenantId, ReorderCustomFieldsInput.parse(body), actorOf(p)));
  }

  @Post('custom-fields/:id/hidden') @RequirePermission('settings:manage')
  @ApiDoc({ summary: 'Ẩn hoặc hiện lại trường (dữ liệu cũ vẫn giữ)', body: z.object({ hidden: z.boolean() }), response: CustomFieldRow })
  hideCustomField(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    const b = z.object({ hidden: z.boolean() }).parse(body);
    return this.tx(p, (tx) => setCustomFieldHidden(tx, p.tenantId, z.string().uuid().parse(id), b.hidden, actorOf(p)));
  }

  @Delete('custom-fields/:id') @RequirePermission('settings:manage')
  @ApiDoc({ summary: 'Xoá trường: chưa có dữ liệu thì xoá hẳn, đã có dữ liệu thì chỉ ẩn', response: z.object({ mode: z.enum(['deleted', 'hidden']) }) })
  deleteCustomField(@Auth() p: Principal, @Param('id') id: string) {
    return this.tx(p, (tx) => deleteCustomField(tx, p.tenantId, z.string().uuid().parse(id), actorOf(p)));
  }

  @Post('custom-fields/apply-pack') @RequirePermission('settings:manage')
  @ApiDoc({ summary: 'Thêm phần còn thiếu từ gói ngành mới nhất (trường, giai đoạn, mẫu...). Không ghi đè thay đổi của cửa hàng', response: z.object({ version: z.number(), added: z.record(z.string(), z.number()) }) })
  applyPack(@Auth() p: Principal) {
    return this.tx(p, async (tx) => { const r = await applyIndustryPack(tx, p.tenantId, actorOf(p)); return { version: r.version, added: r.added }; });
  }
}
