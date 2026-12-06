/**
 * Định dạng bộ dữ liệu mẫu của một ngành. Ngày giờ luôn tương đối: `day` = số ngày so với ngày nạp (âm là quá khứ),
 * `time` = giờ địa phương HH:mm. `ref` để các mục trỏ tới nhau (khách, nhân viên, chi nhánh, lead, cơ hội).
 */
type Ref = string;
type Items = { sku: string; quantity: number; discountPct?: number }[];

export interface SampleFile {
  story: string;
  contactCount: number;
  roleRule?: string; amountRule?: string; quantityNote?: string;
  branches: { ref: Ref; name: string; city: string }[];
  users: { ref: Ref; fullName: string; role: string; branch: Ref | null; note?: string }[];
  products?: { sku: string; name: string; category: string; unit: string; priceVnd: number; costVnd?: number | null; stock?: Record<Ref, number>; trackStock?: boolean; durationMin?: number; sessions?: number; serviceSku?: string }[];
  productsGenerator?: {
    note?: string; skuNote?: string; namePattern: string; skuPattern: string; directionFactor: Record<string, number>; statusMix?: Record<string, number>;
    projects: { category: string; code: string; blocks: string[]; floors: number[]; pricePerM2Vnd: number; unitsPerFloor: { no: string; type: string; areaM2: number; direction: string }[] }[];
  };
  contacts: { ref: Ref; fullName: string; gender?: string; phone?: string; email?: string; branch?: Ref; owner?: Ref | null; custom?: Record<string, unknown>; note?: string }[];
  leads?: {
    ref: Ref; contact?: Ref | null; newContact?: { fullName: string; phone?: string }; source: string; need?: string; estimatedValueVnd?: number | null;
    day: number; time?: string; owner?: Ref | null; status?: string; custom?: Record<string, unknown>; note?: string; referrer?: string; firstContactOverdue?: boolean;
    /** Căn khách hỏi: điền vào trường liên kết tới sản phẩm của lead */
    unitSku?: string;
  }[];
  deals?: {
    ref: Ref; contact?: Ref | null; fromLead?: Ref; title: string; stage: string; amountVnd?: number | null; owner?: Ref | null; day: number; expectedCloseDay?: number;
    items?: Items; custom?: Record<string, unknown>; unitSku?: string; holdExpiresInHours?: number; depositVnd?: number;
  }[];
  quotes?: { ref: Ref; contact?: Ref | null; deal?: Ref; day: number; items: Items; status?: string; validDays?: number; version?: number; note?: string; rejectNote?: string }[];
  orders?: {
    ref: Ref; contact?: Ref | null; deal?: Ref; branch?: Ref; day: number; status: string; paid?: string; paidPct?: number; paidAmountVnd?: number;
    source?: string; items: Items; note?: string; cancelReason?: string; custom?: Record<string, unknown>; paymentRequest?: unknown;
  }[];
  generatedOrders?: { count: number; daysBack: number; itemsPerOrder: [number, number]; paidMix: Record<string, number> };
  tasks?: { type?: string; contact?: Ref | null; deal?: Ref; lead?: Ref; title: string; owner?: Ref | null; day: number; time?: string; overdue?: boolean; done?: boolean; outcome?: string }[];
  appointments?: { type: string; contact?: Ref | null; fromLead?: Ref; staff?: Ref; branch?: Ref; day: number; time: string; services?: string[]; status?: string; note?: string; location?: string }[];
  generatedAppointments?: { count: number; daysRange: [number, number]; perStaffPerDayMax: number; workHours: [string, string]; noShowShare: number };
  conversations?: {
    contact?: Ref | null; newContactFromLead?: Ref; channel: string; handledBy: 'ai' | 'human' | 'staff_pending'; owner?: Ref | null; label?: string; handoffReason?: string; handoffSummary?: string; note?: string;
    messages: { from: 'customer' | 'ai' | 'staff'; minAgo: number; text: string }[];
  }[];
}
