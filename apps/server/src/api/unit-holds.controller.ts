import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import type { Principal } from '@crm/auth';
import { extendHold, ExtendHoldInput, HoldFilter, holdUnit, HoldUnitInput, listHolds, releaseHold, ReleaseHoldInput, unitStates } from '@crm/domain';
import { accessOf, actorOf, ApiDoc, Auth, RequirePermission } from '@crm/nest-common';
import { z } from 'zod';
import { TenantController } from './base.js';

const uuid = z.string().uuid();
/** Chủ và quản lý giữ chỗ không giới hạn số căn, gia hạn không giới hạn số lần, thao tác được giữ chỗ của người khác */
const unlimited = (p: Principal) => p.role === 'owner' || p.role === 'manager';
const StatesQuery = z.object({ productIds: z.string().max(20_000).transform((s) => s.split(',').filter(Boolean)).pipe(z.array(uuid).max(500)) });

/** Gói bất động sản (Q2): giữ chỗ căn, lô có hạn cho khách. */
@Controller()
export class UnitHoldsController extends TenantController {
  @Get('unit-holds') @RequirePermission('order:read')
  @ApiDoc({ summary: 'Giữ chỗ căn (status=active|ended|all; mine=true: của tôi), trong phạm vi khách người xem thấy', query: HoldFilter })
  list(@Auth() p: Principal, @Query() query: Record<string, string>) {
    return this.tx(p, (tx) => listHolds(tx, HoldFilter.parse(query), accessOf(p), { seeAll: unlimited(p) }));
  }

  @Get('unit-holds/states') @RequirePermission('order:read')
  @ApiDoc({ summary: 'Trạng thái căn: Còn, Đang giữ chỗ, Đã cọc, Đã bán (productIds cách nhau dấu phẩy)' })
  async states(@Auth() p: Principal, @Query() query: Record<string, string>) {
    const { productIds } = StatesQuery.parse(query);
    const m = await this.tx(p, (tx) => unitStates(tx, productIds, accessOf(p), { seeAll: unlimited(p) }));
    return Object.fromEntries(m);
  }

  @Post('unit-holds') @RequirePermission('order:write')
  @ApiDoc({ summary: 'Giữ chỗ một căn cho khách (mặc định theo cấu hình, ví dụ 48 giờ)', body: HoldUnitInput })
  hold(@Auth() p: Principal, @Body() body: unknown) {
    return this.tx(p, (tx) => holdUnit(tx, p.tenantId, body as never, actorOf(p), { access: accessOf(p), unlimited: unlimited(p) }));
  }

  @Post('unit-holds/:id/extend') @RequirePermission('order:write') @HttpCode(200)
  @ApiDoc({ summary: 'Gia hạn giữ chỗ (cộng thêm giờ)', body: ExtendHoldInput })
  extend(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    return this.tx(p, (tx) => extendHold(tx, p.tenantId, uuid.parse(id), body as never, actorOf(p), { access: accessOf(p), unlimited: unlimited(p) }));
  }

  @Post('unit-holds/:id/release') @RequirePermission('order:write') @HttpCode(200)
  @ApiDoc({ summary: 'Trả căn trước hạn', body: ReleaseHoldInput })
  release(@Auth() p: Principal, @Param('id') id: string, @Body() body: unknown) {
    return this.tx(p, (tx) => releaseHold(tx, p.tenantId, uuid.parse(id), (body ?? {}) as never, actorOf(p), { access: accessOf(p), unlimited: unlimited(p) }));
  }
}
