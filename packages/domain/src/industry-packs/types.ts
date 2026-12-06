import { z } from 'zod';
import { Permissions } from '@crm/auth';
import { CustomEntities, CustomFieldTypes, RefEntities } from '../custom-fields';

/** Mã ngành trong danh mục cố định (khớp CHECK của tenants.industry, migration 020). */
export const INDUSTRY_KEYS = ['retail', 'spa', 'real_estate', 'furniture', 'clinic'] as const;
export const IndustryKey = z.enum(INDUSTRY_KEYS);
export type IndustryKey = z.infer<typeof IndustryKey>;

const Stage = z.object({ name: z.string().min(1).max(60), probability: z.number().int().min(0).max(100), kind: z.enum(['open', 'won', 'lost']), rotDays: z.number().int().positive().optional() });

/**
 * Định dạng một gói ngành (tệp khai báo, không phải code). Mục nào module chưa có bảng (loại việc M7, báo cáo M9)
 * thì giữ trong gói để module đó dùng khi làm xong; khi áp chỉ ghi những mục đã có bảng.
 */
const HoursDay = z.tuple([z.string().regex(/^\d{2}:\d{2}$/), z.string().regex(/^\d{2}:\d{2}$/)]).optional();
export const IndustryPack = z.object({
  key: IndustryKey,
  name: z.string().min(1).max(60),
  version: z.number().int().positive(),
  description: z.string().max(300),
  /** Đổi tên gọi trên giao diện, ví dụ products -> "Căn, lô" */
  labels: z.partialRecord(z.enum(['products', 'deals', 'orders', 'contacts', 'leads']), z.string().min(1).max(40)),
  ui: z.object({ home: z.enum(['inbox', 'calendar', 'pipeline', 'tasks']), calendarColumns: z.enum(['staff']).optional() }),
  pipeline: z.object({ name: z.string().min(1).max(60), stages: z.array(Stage).min(2) })
    .refine((p) => p.stages.filter((s) => s.kind === 'won').length === 1 && p.stages.filter((s) => s.kind === 'lost').length === 1, 'Pipeline cần đúng một bước thắng và một bước thua'),
  salesReasons: z.object({
    deal_lost: z.array(z.string().min(1).max(100)).min(1),
    lead_disqualified: z.array(z.string().min(1).max(100)).min(1),
    order_cancelled: z.array(z.string().min(1).max(100)).min(1),
  }),
  leadSources: z.array(z.object({ code: z.string().regex(/^[a-z][a-z0-9_]{0,29}$/), label: z.string().min(1).max(60) })),
  productCategories: z.array(z.string().min(1).max(100)),
  productKind: z.string(),
  customFields: z.array(z.object({
    entity: z.enum(CustomEntities), key: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/), label: z.string().min(1).max(100), type: z.enum(CustomFieldTypes),
    options: z.array(z.string().min(1).max(100)).optional(), required: z.boolean().optional(), sensitive: z.boolean().optional(),
    /** BĐS 1: nhóm hiển thị, gợi ý, giới hạn, bắt buộc từ bước (tên giai đoạn pipeline với cơ hội, mã trạng thái với đối tượng khác) */
    group: z.string().min(1).max(60).optional(), help: z.string().max(300).optional(),
    min: z.number().optional(), max: z.number().optional(), maxLength: z.number().int().positive().optional(),
    requiredAt: z.array(z.string().min(1).max(60)).optional(), viewRoles: z.array(z.string()).optional(), editRoles: z.array(z.string()).optional(),
    refEntity: z.enum(RefEntities).optional(), formula: z.string().max(300).optional(), defaultValue: z.unknown().optional(),
  })),
  taskTypes: z.array(z.object({
    key: z.string().min(1).max(40), name: z.string().min(1).max(60), appointment: z.boolean(), durationMin: z.number().int().positive().optional(),
    outcomes: z.array(z.string().min(1)), remindBeforeMin: z.array(z.number().int().nonnegative()),
  })),
  conversationLabels: z.array(z.string().min(1).max(40)),
  cannedResponses: z.array(z.object({ shortcut: z.string().regex(/^[\p{L}\p{N}_-]{1,30}$/u), title: z.string().min(1).max(100), content: z.string().min(1).max(4000) })),
  knowledgeDocs: z.array(z.object({ title: z.string().min(1).max(200), content: z.string().min(1) })),
  workflowTemplates: z.array(z.string()),
  reports: z.array(z.string()),
  /** Ghi chú riêng tư và quy tắc cho AI (phòng khám: không chẩn đoán, không khuyên thuốc) */
  privacy: z.object({
    note: z.string(), aiRule: z.string(),
    /** Vai trò được cấp thêm quyền xem trường nhạy cảm ngoài chủ, quản lý (phòng khám: bác sĩ dùng vai trò sales; lễ tân support thì không) */
    sensitiveRoles: z.array(z.enum(['sales', 'support', 'accountant'])).optional(),
  }).optional(),
  /** Quyền cấp thêm cho vai trò hệ thống theo ngành (chỉ thêm, không bớt). BĐS: kế toán xem giao dịch để điền trường được giao (K1) */
  extraPermissions: z.partialRecord(z.enum(['sales', 'support', 'accountant']), z.array(z.enum(Permissions)).min(1)).optional(),
  /** Bất động sản: khách đã có sale phụ trách trong N ngày thì lead trùng giao thẳng cho sale đó */
  leadOwnershipProtection: z.object({ enabled: z.boolean(), days: z.number().int().positive(), note: z.string() }).optional(),
  /** Bất động sản: giữ chỗ căn, lô có hạn (Q2), dùng ở bước gói bất động sản */
  unitHold: z.object({ defaultHoldHours: z.number().int().positive(), maxHoldsPerSales: z.number().int().positive(), autoReleaseOnExpire: z.boolean() }).optional(),
  /** Số chữ số thập phân của số lượng theo đơn vị tính (nội thất: md, m² lấy 2 chữ số); áp vào cấu hình bán hàng */
  quantityDecimals: z.object({
    default: z.literal(0),
    byUnit: z.record(z.string().min(1).max(30), z.number().int().min(0).max(3)),
    note: z.string().optional(),
  }).optional(),
  /** Giờ mở cửa mặc định của ngành (giờ VN), áp khi cửa hàng chưa tự cài; chủ sửa ở Thông tin cửa hàng */
  /** Cách hiện trang sản phẩm theo ngành. units: mỗi sản phẩm là một căn, lô (ẩn cột kho, hiện trạng thái căn và thuộc tính) */
  productView: z.object({
    mode: z.literal('units'),
    /** Từ gọi một sản phẩm: "căn" */
    unitWord: z.string().min(1).max(20),
    /** Cột thuộc tính: lấy từ tên danh mục, hoặc tách từ mô tả theo biểu thức (nhóm 1) */
    attributes: z.array(z.object({
      key: z.string().regex(/^[a-z][a-z0-9_]{0,29}$/), label: z.string().min(1).max(40),
      /** BĐS 2: lấy từ dự án, block, tầng của căn hoặc một trường tùy chỉnh sản phẩm (field), kèm hậu tố đơn vị (" m²") */
      from: z.enum(['category', 'description', 'project', 'block', 'floor', 'custom']), pattern: z.string().max(200).optional(),
      field: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/).optional(), suffix: z.string().max(10).optional(),
    })).max(8),
  }).optional(),
  businessHours: z.object({ mon: HoursDay, tue: HoursDay, wed: HoursDay, thu: HoursDay, fri: HoursDay, sat: HoursDay, sun: HoursDay }).optional(),
});
export type IndustryPack = z.infer<typeof IndustryPack>;
/** Kiểu cho tệp gói viết tay (kiểm chặt bằng `IndustryPack.parse` khi nạp). */
export type IndustryPackFile = z.input<typeof IndustryPack>;
