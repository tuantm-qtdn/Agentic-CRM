import { Body, Controller, Delete, Get, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { Permissions, type Principal } from '@crm/auth';
import {
  deleteBranch, deleteRole, inviteUser, InviteUserInput, listBranches, listRoles, listUsers, saveBranch, SaveBranchInput,
  saveRole, SaveRoleInput, updateUser, UpdateUserInput,
} from '@crm/domain';
import { actorOf, Auth, invalidatePrincipals, RequirePermission } from '@crm/nest-common';
import { TenantController } from './base.js';

/** Quản trị tenant (M1): người dùng, vai trò và quyền, chi nhánh. Chỉ vai trò có quyền user:manage. */
@Controller('admin')
export class AdminController extends TenantController {
  @Get('permissions') @RequirePermission('user:manage')
  permissions() {
    return Permissions;
  }

  // ---- Người dùng ----
  @Get('users') @RequirePermission('user:manage')
  users(@Auth() p: Principal, @Query('q') q?: string, @Query('role') role?: string, @Query('branchId') branchId?: string, @Query('status') status?: string) {
    return this.tx(p, (tx) => listUsers(tx, { query: q, role, branchId, status }));
  }

  @Post('users') @RequirePermission('user:manage')
  invite(@Auth() p: Principal, @Body() body: unknown) {
    return this.tx(p, (tx) => inviteUser(tx, p.tenantId, InviteUserInput.parse(body), actorOf(p)));
  }

  @Patch('users/:id') @RequirePermission('user:manage')
  async updateUser(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    const r = await this.tx(p, (tx) => updateUser(tx, p.tenantId, id, UpdateUserInput.parse(body), actorOf(p)));
    invalidatePrincipals(p.tenantId);
    return r;
  }

  // ---- Vai trò ----
  @Get('roles') @RequirePermission('user:manage')
  roles(@Auth() p: Principal) {
    return this.tx(p, (tx) => listRoles(tx));
  }

  @Put('roles/:key') @RequirePermission('user:manage')
  async saveRole(@Auth() p: Principal, @Param('key') key: string, @Body() body: unknown) {
    const r = await this.tx(p, (tx) => saveRole(tx, p.tenantId, SaveRoleInput.parse({ ...(body as object), key }), actorOf(p)));
    invalidatePrincipals(p.tenantId);
    return r;
  }

  @Delete('roles/:key') @RequirePermission('user:manage')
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

  @Post('branches') @RequirePermission('user:manage')
  createBranch(@Auth() p: Principal, @Body() body: unknown) {
    return this.tx(p, (tx) => saveBranch(tx, p.tenantId, null, SaveBranchInput.parse(body), actorOf(p)));
  }

  @Patch('branches/:id') @RequirePermission('user:manage')
  updateBranch(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    return this.tx(p, (tx) => saveBranch(tx, p.tenantId, id, SaveBranchInput.parse(body), actorOf(p)));
  }

  @Delete('branches/:id') @RequirePermission('user:manage')
  async deleteBranch(@Auth() p: Principal, @Param('id') id: string) {
    await this.tx(p, (tx) => deleteBranch(tx, p.tenantId, id, actorOf(p)));
    invalidatePrincipals(p.tenantId);
    return { ok: true };
  }
}
