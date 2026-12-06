import type { Actor } from '@crm/contracts';
import { newId, sql, type Tx } from '@crm/db';
import { z } from 'zod';
import { audit, auditable } from './audit';
import { checkCustomFilter, customRedactor, customWhere, CustomFilter, resolveCustom, trustedWrite } from './custom-fields';
import { DomainError, invalid, notFound } from './errors';
import { json } from './json';
import { paginate, type ListQuery, type Page } from './list';
import { likeEsc, SPENT_ORDER_COND } from './contacts';
import { normalizeVnPhone, removeVietnameseTones } from './phone';
import { contactScope, type DataAccess } from './scope';

/** Mã số thuế Việt Nam: 10 số (doanh nghiệp) hoặc 10 số + 3 số chi nhánh (viết liền hoặc có gạch). */
const TaxCode = z.string().trim().transform((s) => s.replace(/\s/g, ''))
  .refine((s) => /^\d{10}(-?\d{3})?$/.test(s), 'Mã số thuế gồm 10 hoặc 13 chữ số')
  .transform((s) => (s.length === 13 ? `${s.slice(0, 10)}-${s.slice(10)}` : s));

export const SaveCompanyInput = z.object({
  name: z.string().trim().min(1).max(200),
  taxCode: TaxCode.nullish(),
  phone: z.string().trim().max(20).nullish(),
  email: z.string().trim().email().nullish().or(z.literal('').transform(() => null)),
  address: z.string().trim().max(300).nullish(),
  industry: z.string().trim().max(80).nullish(),
  ownerId: z.string().uuid().nullish(),
  custom: z.record(z.string(), z.unknown()).optional(),
});
export const CompanyFilter = z.object({ cf: CustomFilter });

const columns = ['companies.id', 'companies.name', 'companies.tax_code', 'companies.phone', 'companies.email', 'companies.address', 'companies.industry',
  'companies.owner_id', 'companies.branch_id', 'companies.created_at', 'companies.updated_at', 'companies.custom'] as const;

/** Danh sách công ty: tìm theo tên (không dấu) hoặc mã số thuế; kèm số người liên hệ. */
export async function listCompanies(tx: Tx, query: ListQuery, f: z.infer<typeof CompanyFilter> = {}, access?: DataAccess): Promise<Page<Record<string, unknown>>> {
  let qb = tx.selectFrom('companies').leftJoin('users as owner', 'owner.id', 'companies.owner_id')
    .select([...columns, 'owner.full_name as owner_name',
      sql<number>`(select count(*)::int from contacts c where c.company_id = companies.id and c.deleted_at is null)`.as('contact_count')])
    .where('companies.deleted_at', 'is', null);
  const q = query.q;
  if (q) {
    const plain = `%${likeEsc(removeVietnameseTones(q).toLowerCase())}%`;
    qb = qb.where((eb) => eb.or([
      eb(sql`lower(translate(companies.name, 'àáảãạăằắẳẵặâầấẩẫậèéẻẽẹêềếểễệìíỉĩịòóỏõọôồốổỗộơờớởỡợùúủũụưừứửữựỳýỷỹỵđ', 'aaaaaaaaaaaaaaaaaeeeeeeeeeeeiiiiiooooooooooooooooouuuuuuuuuuuyyyyyd'))`, 'like', plain),
      eb('companies.tax_code', 'like', `${likeEsc(q.replace(/\s/g, ''))}%`),
    ]));
  }
  if (f.cf) qb = qb.where(customWhere('companies', await checkCustomFilter(tx, 'company', f.cf, access)));
  const redact = await customRedactor(tx, 'company', access);
  const page = await paginate<Record<string, unknown>>(qb, query, { name: 'companies.name', created_at: 'companies.created_at' }, { defaultSort: 'name:asc', tiebreak: 'companies.id' });
  return { ...page, items: page.items.map(redact) };
}

/** Trang công ty: người liên hệ (trong phạm vi của người xem), tổng đơn và cơ hội đang mở của cả công ty. */
export async function getCompany(tx: Tx, id: string, access?: DataAccess) {
  const c = await tx.selectFrom('companies').leftJoin('users as owner', 'owner.id', 'companies.owner_id')
    .select([...columns, 'owner.full_name as owner_name']).where('companies.id', '=', id).where('companies.deleted_at', 'is', null).executeTakeFirst();
  if (!c) throw notFound('công ty');
  const contacts = await tx.selectFrom('contacts').select(['id', 'full_name', 'phone', 'email', 'owner_id'])
    .where('company_id', '=', id).where('deleted_at', 'is', null).where(contactScope(access)).orderBy('full_name').limit(500).execute();
  const ids = tx.selectFrom('contacts').select('id').where('company_id', '=', id).where('deleted_at', 'is', null);
  const orders = await tx.selectFrom('orders').where('contact_id', 'in', ids).select([
    sql<string>`count(*) filter (where status in ('confirmed','shipping','completed'))`.as('n'),
    sql<string>`coalesce(sum(total_vnd) filter (where ${sql.raw(SPENT_ORDER_COND)}), 0)`.as('spent'),
  ]).executeTakeFirst();
  const deals = await tx.selectFrom('deals').innerJoin('pipeline_stages as s', 's.id', 'deals.stage_id')
    .where('deals.contact_id', 'in', ids).where('s.is_won', '=', false).where('s.is_lost', '=', false)
    .select([sql<string>`count(*)`.as('n'), sql<string>`coalesce(sum(deals.amount_vnd), 0)`.as('amount')]).executeTakeFirst();
  return {
    ...(await customRedactor(tx, 'company', access))(c), contacts,
    stats: { orderCount: Number(orders?.n ?? 0), totalSpentVnd: Number(orders?.spent ?? 0), openDeals: Number(deals?.n ?? 0), openDealAmountVnd: Number(deals?.amount ?? 0) },
  };
}

async function assertTaxCodeFree(tx: Tx, taxCode: string | null | undefined, exceptId?: string) {
  if (!taxCode) return;
  let q = tx.selectFrom('companies').select(['id', 'name']).where('tax_code', '=', taxCode).where('deleted_at', 'is', null);
  if (exceptId) q = q.where('id', '!=', exceptId);
  const dup = await q.executeTakeFirst();
  if (dup) throw new DomainError('conflict', `Mã số thuế đã dùng cho công ty ${dup.name}`);
}

export async function saveCompany(tx: Tx, tenantId: string, id: string | null, input: z.infer<typeof SaveCompanyInput>, actor: Actor, opts: { branchId?: string | null; access?: DataAccess } = {}) {
  await assertTaxCodeFree(tx, input.taxCode, id ?? undefined);
  if (input.ownerId && !(await tx.selectFrom('users').select('id').where('id', '=', input.ownerId).executeTakeFirst())) throw invalid('Người phụ trách không tồn tại');
  const values = {
    name: input.name, tax_code: input.taxCode ?? null, phone: normalizeVnPhone(input.phone ?? undefined) ?? (input.phone || null),
    email: input.email?.toLowerCase() ?? null, address: input.address || null, industry: input.industry || null,
  };
  if (id) {
    const before = await tx.selectFrom('companies').selectAll().where('id', '=', id).where('deleted_at', 'is', null).executeTakeFirst();
    if (!before) throw notFound('công ty');
    const custom = input.custom !== undefined
      ? { custom: json(await resolveCustom(tx, 'company', input.custom, (before.custom ?? {}) as Record<string, unknown>, { access: opts.access, recordId: id, trusted: trustedWrite(actor, opts.access) })) } : {};
    const after = await tx.updateTable('companies').set({ ...values, ...custom, ...(input.ownerId !== undefined ? { owner_id: input.ownerId ?? null } : {}), updated_at: new Date() })
      .where('id', '=', id).returningAll().executeTakeFirstOrThrow();
    await audit(tx, tenantId, actor, 'company.update', 'companies', id, auditable(before), auditable(after));
    return after;
  }
  const custom = await resolveCustom(tx, 'company', input.custom, {}, { creating: true, checkRequired: !!opts.access && actor.type === 'user', access: opts.access, trusted: trustedWrite(actor, opts.access) });
  const row = await tx.insertInto('companies').values({
    tenant_id: tenantId, id: newId(), ...values, custom: json(custom), owner_id: input.ownerId ?? (actor.type === 'user' ? actor.id : null), branch_id: opts.branchId ?? null,
  }).returningAll().executeTakeFirstOrThrow();
  await audit(tx, tenantId, actor, 'company.create', 'companies', row.id, null, auditable(row));
  return row;
}

/** Xóa công ty (ẩn): người liên hệ vẫn giữ, chỉ bỏ liên kết công ty. */
export async function deleteCompany(tx: Tx, tenantId: string, id: string, actor: Actor) {
  const before = await tx.selectFrom('companies').selectAll().where('id', '=', id).where('deleted_at', 'is', null).executeTakeFirst();
  if (!before) throw notFound('công ty');
  await tx.updateTable('contacts').set({ company_id: null, updated_at: new Date() }).where('company_id', '=', id).execute();
  await tx.updateTable('companies').set({ deleted_at: new Date() }).where('id', '=', id).execute();
  await audit(tx, tenantId, actor, 'company.delete', 'companies', id, auditable(before), null);
}
