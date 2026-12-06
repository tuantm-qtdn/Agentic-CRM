import { z } from 'zod';
import { CustomEntities, CustomFieldTypes, ListQuery, RefEntities } from '@crm/domain';

/**
 * Schema phản hồi cho OpenAPI (và kiểu TypeScript sinh ra cho web).
 * Ngày giờ trả về dạng chuỗi ISO; số tiền VND (numeric) trả về dạng chuỗi để không mất chính xác.
 */
const ts = z.string().describe('ISO 8601');
const uuid = z.string().uuid();

export const ContactRow = z.object({
  id: uuid, full_name: z.string(), phone: z.string().nullable(), email: z.string().nullable(), tags: z.array(z.string()),
  owner_id: uuid.nullable(), branch_id: uuid.nullable(), created_at: ts, updated_at: ts, owner_name: z.string().nullable(),
  custom: z.record(z.string(), z.unknown()), is_sample: z.boolean().optional(),
  source: z.string().nullable(), company_id: uuid.nullable(), company_name: z.string().nullable(),
  birthday: z.string().nullable(), gender: z.string().nullable(), address: z.string().nullable(),
});

export const ContactLookupRow = z.object({ id: uuid, full_name: z.string(), phone: z.string().nullable(), email: z.string().nullable() }).passthrough();

export const LeadRow = z.object({
  id: uuid, source: z.string(), status: z.enum(['new', 'working', 'qualified', 'disqualified', 'converted']), score: z.number().nullable(), score_reason: z.string().nullable(),
  temperature: z.enum(['hot', 'warm', 'cold']), need: z.string().nullable(), estimated_value_vnd: z.string().nullable(), inquiry_count: z.number(), last_inquiry_at: ts,
  first_contact_due_at: ts.nullable(), first_contacted_at: ts.nullable(), owner_id: uuid.nullable(), owner_name: z.string().nullable(),
  created_at: ts, updated_at: ts, full_name: z.string(), phone: z.string().nullable(), contact_id: uuid,
  custom: z.record(z.string(), z.unknown()).optional(),
});

export const OrderRow = z.object({
  id: uuid, code: z.string(), status: z.enum(['draft', 'confirmed', 'shipping', 'completed', 'cancelled']), payment_status: z.enum(['unpaid', 'partial', 'paid', 'overpaid']),
  total_vnd: z.string(), paid_vnd: z.string(), source: z.string(), cod: z.boolean(), created_by_type: z.string(), created_at: ts, confirmed_at: ts.nullable(),
  full_name: z.string(), phone: z.string().nullable(), contact_id: uuid, owner_name: z.string().nullable(), branch_name: z.string().nullable(), item_count: z.number(),
  custom: z.record(z.string(), z.unknown()).optional(),
});

export const QuoteRow = z.object({
  id: uuid, code: z.string(), version: z.number(), status: z.string(), display_status: z.enum(['draft', 'sent', 'accepted', 'rejected', 'superseded', 'expired']),
  valid_until: z.string(), total_vnd: z.string(), created_at: ts, sent_at: ts.nullable(), contact_id: uuid, full_name: z.string(), phone: z.string().nullable(),
  owner_name: z.string().nullable(), order_id: uuid.nullable(), order_code: z.string().nullable(),
});

export const ProductRow = z.object({
  id: uuid, sku: z.string(), name: z.string(), unit: z.string(), price_vnd: z.string(), cost_vnd: z.string().nullable().optional(), vat_rate: z.number(),
  track_stock: z.boolean(), active: z.boolean(), image_url: z.string().nullable(), category_id: uuid.nullable(), category_name: z.string().nullable(), updated_at: ts,
  on_hand: z.number(), reserved: z.number(), available: z.number(), stock_state: z.enum(['untracked', 'out', 'low', 'in']),
  custom: z.record(z.string(), z.unknown()).optional(),
});

export const Ok = z.object({ ok: z.literal(true) });

/** Tham số danh sách chuẩn kèm bộ lọc riêng của từng API (để mô tả query trong OpenAPI). */
export const listQueryWith = <T extends z.ZodRawShape>(shape: T) => ListQuery.extend(shape);

export const AuditRow = z.object({
  id: uuid, at: ts, actor_type: z.string(), actor_id: z.string(), actor_name: z.string().nullable(), action: z.string(),
  entity: z.string(), entity_id: z.string().nullable(), before: z.unknown(), after: z.unknown(),
});

export const CustomFieldRow = z.object({
  id: uuid, entity: z.enum(CustomEntities), key: z.string(), label: z.string(),
  type: z.enum(CustomFieldTypes), options: z.array(z.string()), required: z.boolean(), position: z.number(), sensitive: z.boolean(),
  group: z.string().nullable(), help: z.string().nullable(), defaultValue: z.unknown(), min: z.number().nullable(), max: z.number().nullable(), maxLength: z.number().nullable(),
  requiredAt: z.array(z.string()), viewRoles: z.array(z.string()), editRoles: z.array(z.string()), hidden: z.boolean(),
  refEntity: z.enum(RefEntities).nullable(), formula: z.string().nullable(), source: z.enum(['tenant', 'pack']),
  /** Người đang xem được sửa trường này (theo vai trò); chỉ có ở danh sách cho người dùng */
  editable: z.boolean().optional(),
});
export const CustomFieldMeta = z.object({
  entities: z.array(z.object({ key: z.enum(CustomEntities), label: z.string() })),
  types: z.array(z.object({ key: z.enum(CustomFieldTypes), label: z.string() })),
  refEntities: z.array(z.object({ key: z.enum(RefEntities), label: z.string() })),
  stages: z.record(z.string(), z.array(z.object({ key: z.string(), label: z.string() }))),
  roles: z.array(z.object({ key: z.string(), name: z.string(), canRead: z.array(z.string()) })),
  limit: z.number(),
});

export const AttachmentRow = z.object({
  id: uuid, entity: z.string(), entity_id: uuid, file_name: z.string(), content_type: z.string(), size_bytes: z.number(),
  uploaded_by: z.string(), uploaded_by_name: z.string().nullable(), created_at: ts,
});

export const ImportResultSchema = z.object({
  total: z.number(), created: z.number(), updated: z.number(), errors: z.number(), dryRun: z.boolean(),
  rows: z.array(z.object({ row: z.number(), action: z.enum(['create', 'update', 'error']), fullName: z.string().optional(), phone: z.string().nullable().optional(), message: z.string().optional() })),
});
