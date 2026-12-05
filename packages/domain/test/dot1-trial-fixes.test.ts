import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createDb, migrate, withSystem, withTenant, type Db, type Tx } from '@crm/db';
import { permissionsOf } from '@crm/auth';
import type { Actor } from '@crm/contracts';
import {
  addBusinessMinutes, businessHours, enableTrialAgents, industryPack, liveCalls, recordCallEvent, setExtension, signupTenant, sweepStaleRingingCalls, INDUSTRY_PACKS,
} from '../src';

const url = process.env.TEST_DATABASE_URL;

describe('Đợt 1 dùng thử: giờ mở cửa theo ngành, quyền sản phẩm (không cần DB)', () => {
  it('L2: gói ngành có giờ mở cửa cả tuần; spa nhỡ cuộc gọi 18:09 thứ Bảy thì hạn gọi lại 18:39 cùng ngày', () => {
    const want = { spa: ['09:00', '21:00'], clinic: ['08:00', '20:00'], retail: ['08:00', '21:00'], furniture: ['08:00', '20:00'], real_estate: ['08:00', '18:00'] };
    for (const [k, h] of Object.entries(want)) {
      const bh = INDUSTRY_PACKS[k as keyof typeof INDUSTRY_PACKS].businessHours!;
      expect(Object.keys(bh).sort()).toEqual(['fri', 'mon', 'sat', 'sun', 'thu', 'tue', 'wed']);
      expect(bh.sun).toEqual(h);
    }
    // 05/12/2026 là thứ Bảy
    const due = addBusinessMinutes(new Date('2026-12-05T18:09:00+07:00'), 30, industryPack('spa').businessHours!);
    expect(due.toISOString()).toBe(new Date('2026-12-05T18:39:00+07:00').toISOString());
    // Chủ nhật spa vẫn mở
    expect(addBusinessMinutes(new Date('2026-12-06T20:50:00+07:00'), 30, industryPack('spa').businessHours!).toISOString()).toBe(new Date('2026-12-07T09:20:00+07:00').toISOString());
  });

  it('L6: sale và agent không sửa được danh mục sản phẩm; chủ, quản lý vẫn được', () => {
    expect(permissionsOf('sales')).not.toContain('product:manage');
    expect(permissionsOf('agent')).not.toContain('product:manage');
    expect(permissionsOf('sales')).toContain('order:write');
    expect(permissionsOf('owner')).toContain('product:manage');
    expect(permissionsOf('manager')).toContain('product:manage');
  });
});

describe.skipIf(!url)('Đợt 1 dùng thử trên DB (cần TEST_DATABASE_URL)', () => {
  let db: Db;
  let tenantId: string;
  let owner: Actor;
  const suffix = Date.now().toString(36);
  const run = <R>(fn: (t: Tx) => Promise<R>) => withTenant(db, tenantId, fn);

  beforeAll(async () => {
    db = createDb({ connectionString: url, max: 3 });
    await migrate(db);
    const r = await withSystem(db, (tx) => signupTenant(tx, { name: `Spa Thử ${suffix}`, ownerEmail: `chu.${suffix}@dot1.vn`, ownerName: 'Chủ Spa', industry: 'spa' }));
    tenantId = r.tenant.id;
    owner = { type: 'user', id: r.owner!.id };
  });
  afterAll(async () => { await db?.destroy(); });

  it('L2: cửa hàng mới nhận giờ mở cửa của ngành; chưa cài giờ thì dùng giờ ngành thay vì 8:00-17:30', async () => {
    const t = await run((tx) => tx.selectFrom('tenants').select('business_hours').executeTakeFirstOrThrow());
    expect((t.business_hours as any).sat).toEqual(['09:00', '21:00']);
    await run((tx) => tx.updateTable('tenants').set({ business_hours: {} as any }).where('id', '=', tenantId).execute());
    expect((await run(businessHours)).sun).toEqual(['09:00', '21:00']);
  });

  it('L4: tạo kèm dữ liệu mẫu thì bật A4, A7 ở mức nháp; agent chủ đã chỉnh thì giữ nguyên', async () => {
    await run((tx) => tx.updateTable('agent_configs').set({ autonomy: 'off' }).where('agent_key', 'in', ['copilot', 'analytics']).execute());
    await run((tx) => tx.updateTable('agent_configs').set({ autonomy: 'auto' }).where('agent_key', '=', 'analytics').execute());
    expect(await run((tx) => enableTrialAgents(tx, tenantId, owner))).toEqual({ enabled: ['copilot'] });
    const rows = await run((tx) => tx.selectFrom('agent_configs').select(['agent_key', 'autonomy']).where('agent_key', 'in', ['copilot', 'analytics', 'sales_chat']).orderBy('agent_key').execute());
    expect(rows).toEqual([{ agent_key: 'analytics', autonomy: 'auto' }, { agent_key: 'copilot', autonomy: 'draft' }, { agent_key: 'sales_chat', autonomy: 'off' }]);
  });

  it('L3: cuộc gọi chưa gán máy nhánh chỉ hiện cho người có máy nhánh; đổ chuông quá 2 phút không có sự kiện thì tính nhỡ, tạo việc gọi lại', async () => {
    const [withExt, noExt] = [randomUUID(), randomUUID()];
    await run(async (tx) => {
      for (const [id, role] of [[withExt, 'support'], [noExt, 'accountant']] as const) {
        await tx.insertInto('users').values({ tenant_id: tenantId, id, email: `${id}@dot1.vn`, full_name: `NV ${role}`, role, branch_id: null, external_id: null, status: 'active' }).execute();
      }
      await setExtension(tx, withExt, '701');
    });
    const cid = `pbx-${randomUUID()}`;
    const phone = `09${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
    // Tổng đài gửi số tổng (không phải máy nhánh của ai): cuộc gọi chưa gán người
    const call = await run((tx) => recordCallEvent(tx, tenantId, 'mock', { type: 'started', callId: cid, from: phone, to: '19001234', at: new Date().toISOString() }));
    expect(call.user_id).toBeNull();
    expect((await run((tx) => liveCalls(tx, withExt))).map((c) => c.id)).toContain(call.id);
    expect((await run((tx) => liveCalls(tx, noExt))).map((c) => c.id)).not.toContain(call.id);

    // Chưa quá 2 phút: chưa đụng tới
    expect(await run((tx) => sweepStaleRingingCalls(tx, tenantId))).toEqual({ missed: 0 });
    const later = new Date(Date.now() + 3 * 60_000);
    expect(await run((tx) => sweepStaleRingingCalls(tx, tenantId, later))).toEqual({ missed: 1 });
    const after = await run((tx) => tx.selectFrom('calls').select(['status', 'callback_task_id', 'ended_at']).where('id', '=', call.id).executeTakeFirstOrThrow());
    expect(after.status).toBe('missed');
    expect(after.callback_task_id).not.toBeNull();
    expect((await run((tx) => liveCalls(tx, withExt))).map((c) => c.id)).not.toContain(call.id);
    // Quét lại không tạo thêm
    expect(await run((tx) => sweepStaleRingingCalls(tx, tenantId, later))).toEqual({ missed: 0 });
  });
});
