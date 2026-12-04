import { z } from 'zod';
import { ListQuery } from '@crm/domain';

/**
 * Schema phản hồi cho OpenAPI (và kiểu TypeScript sinh ra cho web).
 * Ngày giờ trả về dạng chuỗi ISO; số tiền VND (numeric) trả về dạng chuỗi để không mất chính xác.
 */
const ts = z.string().describe('ISO 8601');
const uuid = z.string().uuid();

export const ContactRow = z.object({
  id: uuid, full_name: z.string(), phone: z.string().nullable(), email: z.string().nullable(), tags: z.array(z.string()),
  owner_id: uuid.nullable(), branch_id: uuid.nullable(), created_at: ts, updated_at: ts, owner_name: z.string().nullable(),
});

export const ContactLookupRow = z.object({ id: uuid, full_name: z.string(), phone: z.string().nullable(), email: z.string().nullable() }).passthrough();

export const LeadRow = z.object({
  id: uuid, source: z.string(), status: z.string(), score: z.number().nullable(), score_reason: z.string().nullable(),
  created_at: ts, full_name: z.string(), contact_id: uuid,
});

export const OrderRow = z.object({
  id: uuid, code: z.string(), status: z.string(), total_vnd: z.string(), created_by_type: z.string(),
  created_at: ts, full_name: z.string(), contact_id: uuid,
});

export const Ok = z.object({ ok: z.literal(true) });

/** Tham số danh sách chuẩn kèm bộ lọc riêng của từng API (để mô tả query trong OpenAPI). */
export const listQueryWith = <T extends z.ZodRawShape>(shape: T) => ListQuery.extend(shape);
