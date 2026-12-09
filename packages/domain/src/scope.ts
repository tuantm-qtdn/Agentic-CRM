import type { Expression, ExpressionBuilder, SqlBool, Tx } from '@crm/db';

type Where = (eb: ExpressionBuilder<any, any>) => Expression<SqlBool>;

/**
 * Phạm vi dữ liệu của người đang thao tác (từ vai trò): all = toàn tenant, branch = chi nhánh mình,
 * team = bản ghi do người cùng nhóm phụ trách, own = bản ghi mình phụ trách.
 * `undefined` = không giới hạn (agent, dịch vụ nội bộ). RLS vẫn luôn chặn theo tenant.
 * Chưa có chi nhánh/nhóm thì phạm vi branch/team thu về own.
 */
/** `sensitive`: được xem trường tùy chỉnh nhạy cảm (quyền contact:sensitive). Không truyền (agent, hệ thống) thì luôn ẩn. */
export interface DataAccess { scope: 'all' | 'branch' | 'team' | 'own'; userId: string; branchId?: string | null; teamId?: string | null; sensitive?: boolean;
  /** Vai trò người dùng: quyết định trường tùy chỉnh nào được xem/sửa (BĐS 1) */
  role?: string }

const limited = (a?: DataAccess): a is DataAccess => !!a && a.scope !== 'all';

/** Điều kiện trên bảng contacts (hoặc bảng có owner_id/branch_id theo khách). */
export function contactScope(a: DataAccess | undefined, table = 'contacts'): Where {
  return (eb: ExpressionBuilder<any, any>) => {
    if (!limited(a)) return eb.lit(true);
    if (a.scope === 'branch' && a.branchId) {
      // Một hồ sơ chung cho cả cửa hàng (Q5 của M2): chi nhánh khác thấy khách nếu khách có đơn ở chi nhánh mình
      if (table !== 'contacts') return eb(`${table}.branch_id`, '=', a.branchId);
      return eb.or([
        eb('contacts.branch_id', '=', a.branchId),
        eb.exists((eb.selectFrom('orders') as any).select(eb.lit(1).as('x')).whereRef('orders.contact_id', '=', 'contacts.id').where('orders.branch_id', '=', a.branchId)),
      ]);
    }
    const team = a.scope === 'team' && a.teamId ? a.teamId : null;
    const owner = team ? eb(`${table}.owner_id`, 'in', teamMembers(eb, team)) : eb(`${table}.owner_id`, '=', a.userId);
    if (table !== 'contacts') return owner;
    // Khách chưa là của mình nhưng mình (nhóm mình) đang được giao hội thoại hoặc lead của khách: vẫn mở được hồ sơ để trả lời, chăm sóc
    const assigned = (col: string) => team ? eb(col, 'in', teamMembers(eb, team)) : eb(col, '=', a.userId);
    return eb.or([
      owner,
      eb.exists((eb.selectFrom('conversations') as any).select(eb.lit(1).as('x')).whereRef('conversations.contact_id', '=', 'contacts.id').where(assigned('conversations.assignee_id'))),
      eb.exists((eb.selectFrom('leads') as any).select(eb.lit(1).as('x')).whereRef('leads.contact_id', '=', 'contacts.id').where(assigned('leads.owner_id'))),
      // Khách mới chưa ai phụ trách đang có hội thoại chưa giao (cùng chi nhánh hoặc chưa gắn chi nhánh): xem được để nhận xử lý
      eb.and([eb('contacts.owner_id', 'is', null), eb.exists((eb.selectFrom('conversations') as any).select(eb.lit(1).as('x'))
        .whereRef('conversations.contact_id', '=', 'contacts.id').where('conversations.assignee_id', 'is', null).where('conversations.status', '!=', 'closed')
        .where((e: ExpressionBuilder<any, any>) => a.branchId ? e.or([e('conversations.branch_id', 'is', null), e('conversations.branch_id', '=', a.branchId)]) : e.lit(true)))]),
    ]);
  };
}

/**
 * Tìm khách theo SĐT ngoài phạm vi của người đang thao tác: không lộ hồ sơ, chỉ báo ai đang phụ trách để tránh tạo trùng.
 * Trả null nếu không có khách nào khác dùng SĐT này, hoặc người thao tác thấy được khách đó.
 */
export async function phoneOwnedElsewhere(tx: Tx, phone: string, a: DataAccess | undefined): Promise<{ ownerName: string | null } | null> {
  if (!limited(a)) return null;
  const c = await tx.selectFrom('contacts').leftJoin('users', 'users.id', 'contacts.owner_id').select(['contacts.id', 'users.full_name'])
    .where('contacts.phone', '=', phone).where('contacts.deleted_at', 'is', null).executeTakeFirst();
  if (!c || (await contactInScope(tx, c.id, a))) return null;
  return { ownerName: c.full_name ?? null };
}

/** Id người dùng thuộc một nhóm (truy vấn con). */
const teamMembers = (eb: ExpressionBuilder<any, any>, teamId: string) =>
  (eb.selectFrom('users') as any).select('users.id').where('users.team_id', '=', teamId);

/** Điều kiện "contact_id thuộc phạm vi" cho bảng con của khách (deals, orders, conversations, leads). */
export function inScopedContacts(a: DataAccess | undefined, column: string): Where {
  return (eb: ExpressionBuilder<any, any>) => {
    if (!limited(a)) return eb.lit(true);
    return eb(column, 'in', (eb.selectFrom('contacts') as any).select('contacts.id').where(contactScope(a)));
  };
}

/**
 * Công việc: own = việc giao cho mình, branch/team = việc giao cho người cùng chi nhánh/nhóm.
 * Luôn thấy việc mình giao (T02) và hàng chờ của nhóm mình (việc giao cho nhóm, chưa ai nhận: T01).
 */
export function taskScope(a: DataAccess | undefined): Where {
  return (eb: ExpressionBuilder<any, any>) => {
    if (!limited(a)) return eb.lit(true);
    const mine = [eb('tasks.created_by', '=', a.userId)];
    if (a.teamId) mine.push(eb.and([eb('tasks.team_id', '=', a.teamId), eb('tasks.assignee_id', 'is', null)]));
    if (a.scope === 'branch' && a.branchId) {
      return eb.or([...mine, eb('tasks.branch_id', '=', a.branchId),
        eb('tasks.assignee_id', 'in', (eb.selectFrom('users') as any).select('users.id').where('users.branch_id', '=', a.branchId))]);
    }
    if (a.scope === 'team' && a.teamId) return eb.or([...mine, eb('tasks.team_id', '=', a.teamId), eb('tasks.assignee_id', 'in', teamMembers(eb, a.teamId))]);
    return eb.or([...mine, eb('tasks.assignee_id', '=', a.userId)]);
  };
}

/** Khách có nằm trong phạm vi không (dùng trước khi mở/sửa một hồ sơ). */
export async function contactInScope(tx: Tx, contactId: string, a: DataAccess | undefined): Promise<boolean> {
  if (!limited(a)) return true;
  return !!(await tx.selectFrom('contacts').select('id').where('id', '=', contactId).where(contactScope(a)).executeTakeFirst());
}

/**
 * Bản ghi (khách, lead, cơ hội, đơn, công việc, công ty) có tồn tại và nằm trong phạm vi không.
 * Lead/cơ hội/đơn theo phạm vi của khách gắn với nó; công ty: chỉ kiểm tồn tại.
 */
export async function entityInScope(tx: Tx, entity: string, id: string, a: DataAccess | undefined): Promise<boolean> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return false;
  switch (entity) {
    case 'contact':
      return !!(await tx.selectFrom('contacts').select('id').where('id', '=', id).where('deleted_at', 'is', null).where(contactScope(a)).executeTakeFirst());
    case 'lead': case 'deal': case 'order': {
      const table = ({ lead: 'leads', deal: 'deals', order: 'orders' } as const)[entity];
      const row = await (tx.selectFrom(table) as any).select('contact_id').where('id', '=', id).executeTakeFirst() as { contact_id: string | null } | undefined;
      if (!row) return false;
      return row.contact_id ? contactInScope(tx, row.contact_id, a) : !limited(a);
    }
    case 'task':
      return !!(await tx.selectFrom('tasks').select('id').where('id', '=', id).where(taskScope(a)).executeTakeFirst());
    case 'conversation': {
      const c = await tx.selectFrom('conversations').select('contact_id').where('id', '=', id).executeTakeFirst();
      return !!c && contactInScope(tx, c.contact_id, a);
    }
    case 'company':
      return !!(await tx.selectFrom('companies').select('id').where('id', '=', id).executeTakeFirst());
    case 'product':
      return !!(await tx.selectFrom('products').select('id').where('id', '=', id).executeTakeFirst());
    case 'project':
      return !!(await tx.selectFrom('re_projects').select('id').where('id', '=', id).executeTakeFirst());
    case 'transaction': {
      // BĐS 4: giao dịch căn: người phụ trách hoặc khách trong phạm vi
      const t = await tx.selectFrom('re_transactions').select(['contact_id', 'owner_id']).where('id', '=', id).executeTakeFirst();
      return !!t && (!limited(a) || t.owner_id === a.userId || contactInScope(tx, t.contact_id, a));
    }
    case 'contract_template':
      return !!(await tx.selectFrom('re_contract_templates').select('id').where('id', '=', id).executeTakeFirst());
    case 'ticket': {
      const t = await tx.selectFrom('tickets').select(['contact_id', 'assignee_id']).where('id', '=', id).executeTakeFirst();
      return !!t && (t.assignee_id === a?.userId || contactInScope(tx, t.contact_id, a));
    }
    case 'appointment': {
      const t = await tx.selectFrom('appointments').select(['contact_id', 'staff_id']).where('id', '=', id).executeTakeFirst();
      return !!t && (t.staff_id === a?.userId || contactInScope(tx, t.contact_id, a));
    }
    default:
      return false;
  }
}
