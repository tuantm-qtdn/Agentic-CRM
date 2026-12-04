import { z } from 'zod';

/**
 * Quy ước danh sách chuẩn của API (K2): ?page=1&pageSize=50&sort=created_at:desc&q=...
 * Trả về { items, total, page, pageSize }. Cột sắp xếp phải nằm trong danh sách cho phép của từng API.
 */
export const ListQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
  sort: z.string().regex(/^[a-z_]+:(asc|desc)$/, 'có dạng cot:asc hoặc cot:desc').optional(),
  q: z.string().trim().max(200).optional(),
});
export type ListQuery = z.infer<typeof ListQuery>;

export interface Page<T> { items: T[]; total: number; page: number; pageSize: number }

/**
 * Phân trang + sắp xếp một truy vấn Kysely đã có điều kiện lọc.
 * `sortable` ánh xạ tên cột công khai → biểu thức cột trong truy vấn (chống sắp xếp theo cột tùy ý).
 * Luôn thêm `tiebreak` để thứ tự ổn định giữa các trang.
 */
export async function paginate<T>(
  qb: any, query: ListQuery, sortable: Record<string, string>, opts: { defaultSort: string; tiebreak: string },
): Promise<Page<T>> {
  const [field, dir] = (query.sort ?? opts.defaultSort).split(':') as [string, 'asc' | 'desc'];
  const column = sortable[field] ?? sortable[opts.defaultSort.split(':')[0]];
  const countRow = await qb.clearSelect().clearOrderBy().select((eb: any) => eb.fn.countAll().as('n')).executeTakeFirst();
  const items = await qb.orderBy(column, dir).orderBy(opts.tiebreak, dir)
    .limit(query.pageSize).offset((query.page - 1) * query.pageSize).execute();
  return { items, total: Number(countRow?.n ?? 0), page: query.page, pageSize: query.pageSize };
}
