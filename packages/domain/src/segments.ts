import type { Actor } from '@crm/contracts';
import { newId, sql, type Expression, type ExpressionBuilder, type SqlBool, type Tx } from '@crm/db';
import { z } from 'zod';
import { audit } from './audit';
import { DomainError, invalid, notFound } from './errors';
import { json } from './json';
import { contactSearch } from './contacts';

const intParam = (max: number) => z.coerce.number().int().min(0).max(max).optional();
const csv = z.preprocess((v) => (typeof v === 'string' ? v.split(',').map((s) => s.trim()).filter(Boolean) : v), z.array(z.string().max(60)).max(20).optional());

/**
 * Bộ lọc khách (dùng chung cho danh sách khách và phân khúc lưu sẵn).
 * Ví dụ "mua từ 2 lần, 90 ngày chưa quay lại": { minOrders: 2, noOrderDays: 90 }.
 */
export const SegmentFilter = z.object({
  q: z.string().trim().max(200).optional(),
  tags: csv,
  ownerId: z.string().uuid().optional(),
  branchId: z.string().uuid().optional(),
  companyId: z.string().uuid().optional(),
  source: z.string().max(30).optional(),
  gender: z.enum(['male', 'female', 'other']).optional(),
  /** Số đơn tối thiểu (đơn đã xác nhận trở đi) */
  minOrders: intParam(10_000),
  /** Tổng chi tiêu tối thiểu (VNĐ, đơn đã thanh toán) */
  minSpentVnd: z.coerce.number().min(0).max(1e13).optional(),
  /** Đã mua nhưng N ngày nay chưa có đơn mới */
  noOrderDays: intParam(3650),
  /** Hồ sơ tạo trong N ngày gần đây */
  createdDays: intParam(3650),
  /** Sinh nhật trong tháng (1–12) */
  birthMonth: z.coerce.number().int().min(1).max(12).optional(),
  /** Đồng ý nhận quảng cáo: granted = đang đồng ý ở ít nhất một kênh; none = chưa đồng ý kênh nào */
  marketing: z.enum(['granted', 'none']).optional(),
});
export type SegmentFilter = z.infer<typeof SegmentFilter>;

const ORDER_COUNTED = sql`('confirmed','paid','shipping','completed')`;
const ORDER_SPENT = sql`('paid','shipping','completed')`;

/** Điều kiện SQL của bộ lọc trên bảng contacts. Mọi số liệu đơn lấy từ bảng orders (không lưu sẵn). */
export function segmentWhere(f: SegmentFilter) {
  return (eb: ExpressionBuilder<any, any>): Expression<SqlBool> => {
    const c: Expression<SqlBool>[] = [];
    if (f.q) c.push(contactSearch(f.q)(eb));
    if (f.tags?.length) c.push(sql<boolean>`contacts.tags && ${sql.val(f.tags)}::text[]`);
    if (f.ownerId) c.push(eb('contacts.owner_id', '=', f.ownerId));
    if (f.branchId) c.push(eb('contacts.branch_id', '=', f.branchId));
    if (f.companyId) c.push(eb('contacts.company_id', '=', f.companyId));
    if (f.source) c.push(eb('contacts.source', '=', f.source));
    if (f.gender) c.push(eb('contacts.gender', '=', f.gender));
    if (f.minOrders) c.push(sql<boolean>`(select count(*) from orders o where o.contact_id = contacts.id and o.status in ${ORDER_COUNTED}) >= ${f.minOrders}`);
    if (f.minSpentVnd) c.push(sql<boolean>`(select coalesce(sum(o.total_vnd), 0) from orders o where o.contact_id = contacts.id and o.status in ${ORDER_SPENT}) >= ${f.minSpentVnd}`);
    if (f.noOrderDays) c.push(sql<boolean>`(select max(o.created_at) from orders o where o.contact_id = contacts.id and o.status in ${ORDER_COUNTED}) < now() - make_interval(days => ${f.noOrderDays})`);
    if (f.createdDays) c.push(sql<boolean>`contacts.created_at >= now() - make_interval(days => ${f.createdDays})`);
    if (f.birthMonth) c.push(sql<boolean>`extract(month from contacts.birthday) = ${f.birthMonth}`);
    if (f.marketing) {
      const granted = sql<boolean>`exists (select 1 from (select distinct on (cs.channel) cs.granted from consents cs
        where cs.contact_id = contacts.id and cs.purpose = 'marketing' order by cs.channel, cs.recorded_at desc) last where last.granted)`;
      c.push(f.marketing === 'granted' ? granted : sql<boolean>`not ${granted}`);
    }
    return c.length ? eb.and(c) : eb.lit(true);
  };
}

export const SaveSegmentInput = z.object({
  name: z.string().trim().min(1).max(100),
  filter: SegmentFilter,
  shared: z.boolean().default(false),
});

const columns = ['id', 'name', 'filter', 'shared', 'created_by', 'created_at', 'updated_at'] as const;

/** Phân khúc người dùng thấy được: của chung cửa hàng và của riêng mình. */
export async function listSegments(tx: Tx, userId: string) {
  return tx.selectFrom('segments').select([...columns, sql<string | null>`(select u.full_name from users u where u.id = segments.created_by)`.as('created_by_name')])
    .where((eb) => eb.or([eb('shared', '=', true), eb('created_by', '=', userId)])).orderBy('name').execute();
}

export async function getSegment(tx: Tx, id: string, userId?: string) {
  const s = await tx.selectFrom('segments').select([...columns]).where('id', '=', id).executeTakeFirst();
  if (!s || (userId && !s.shared && s.created_by !== userId)) throw notFound('phân khúc');
  return s;
}

/**
 * Tạo hoặc sửa phân khúc. Phân khúc chung (shared) cần quyền segment:manage; phân khúc riêng chỉ người tạo sửa được.
 */
export async function saveSegment(tx: Tx, tenantId: string, id: string | null, input: z.infer<typeof SaveSegmentInput>, actor: Actor, canManage: boolean) {
  if (input.shared && !canManage) throw new DomainError('forbidden', 'Cần quyền quản lý phân khúc để chia sẻ cho cả cửa hàng');
  if (actor.type !== 'user') throw invalid('Chỉ nhân viên tạo được phân khúc');
  if (id) {
    const before = await getSegment(tx, id, actor.id);
    if (before.created_by !== actor.id && !canManage) throw new DomainError('forbidden', 'Chỉ người tạo hoặc người quản lý phân khúc được sửa');
    const after = await tx.updateTable('segments').set({ name: input.name, filter: json(input.filter), shared: input.shared, updated_at: new Date() })
      .where('id', '=', id).returning([...columns]).executeTakeFirstOrThrow();
    await audit(tx, tenantId, actor, 'segment.update', 'segments', id, before, after);
    return after;
  }
  const row = await tx.insertInto('segments').values({ tenant_id: tenantId, id: newId(), name: input.name, filter: json(input.filter), shared: input.shared, created_by: actor.id })
    .returning([...columns]).executeTakeFirstOrThrow();
  await audit(tx, tenantId, actor, 'segment.create', 'segments', row.id, null, row);
  return row;
}

export async function deleteSegment(tx: Tx, tenantId: string, id: string, actor: Actor, canManage: boolean) {
  const before = await getSegment(tx, id, actor.id);
  if (before.created_by !== actor.id && !canManage) throw new DomainError('forbidden', 'Chỉ người tạo hoặc người quản lý phân khúc được xóa');
  await tx.deleteFrom('segments').where('id', '=', id).execute();
  await audit(tx, tenantId, actor, 'segment.delete', 'segments', id, before, null);
}
