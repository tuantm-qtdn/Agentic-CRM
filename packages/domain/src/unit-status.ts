import { z } from 'zod';
import { invalid } from './errors';

/**
 * Trạng thái căn cấu hình được (BĐS 2, B1). Mỗi căn có một "pha" tính tự động từ tồn và giữ chỗ:
 * open (còn trong giỏ), held (đang giữ chỗ), deposited (đơn đã xác nhận, tồn bị giữ), sold (đã xuất kho).
 * Trạng thái hiển thị là trạng thái chủ sàn đặt tay nếu nó thuộc đúng pha hiện tại, không thì là trạng thái mặc định của pha.
 * Ví dụ "Chưa mở bán", "CĐT khoá" (pha open, không bán được), "Booking" (pha held), "Đã ký HĐMB" (pha deposited hoặc sold).
 */
export const UNIT_PHASES = ['open', 'held', 'deposited', 'sold'] as const;
export type UnitPhase = (typeof UNIT_PHASES)[number];
export const UNIT_PHASE_LABEL: Record<UnitPhase, string> = { open: 'Còn trong giỏ', held: 'Đang giữ chỗ', deposited: 'Đã cọc', sold: 'Đã bán (xuất kho)' };
/** Trạng thái mặc định của từng pha: không xoá được, chỉ đổi nhãn và màu */
export const SYSTEM_UNIT_STATUS: Record<UnitPhase, string> = { open: 'available', held: 'held', deposited: 'deposited', sold: 'contract' };
const SYSTEM_KEYS = new Set(Object.values(SYSTEM_UNIT_STATUS));

export const UnitStatusDef = z.object({
  key: z.string().regex(/^[a-z][a-z0-9_]{0,29}$/, 'Mã trạng thái chỉ gồm chữ thường không dấu, số, gạch dưới'),
  label: z.string().trim().min(1, 'Nhập tên trạng thái').max(40),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Màu dạng #RRGGBB'),
  /** Pha mà trạng thái này dùng được */
  phases: z.array(z.enum(UNIT_PHASES)).min(1, 'Chọn ít nhất một pha'),
  /** Chỉ ý nghĩa với pha open: false thì không giữ chỗ, không lên đơn được (Chưa mở bán, CĐT khoá) */
  sellable: z.boolean().default(true),
});
export type UnitStatusDef = z.infer<typeof UnitStatusDef>;

export const DEFAULT_UNIT_STATUSES: UnitStatusDef[] = [
  { key: 'not_open', label: 'Chưa mở bán', color: '#8c8c8c', phases: ['open'], sellable: false },
  { key: 'available', label: 'Còn', color: '#52c41a', phases: ['open'], sellable: true },
  { key: 'held', label: 'Đang giữ chỗ', color: '#faad14', phases: ['held'], sellable: true },
  { key: 'booking', label: 'Booking', color: '#fa541c', phases: ['held'], sellable: true },
  { key: 'deposited', label: 'Đã cọc', color: '#1677ff', phases: ['deposited'], sellable: true },
  { key: 'contract', label: 'Đã ký HĐMB', color: '#722ed1', phases: ['deposited', 'sold'], sellable: true },
  { key: 'handed_over', label: 'Đã bàn giao', color: '#08979c', phases: ['sold'], sellable: true },
  { key: 'locked', label: 'Chủ đầu tư khoá', color: '#cf1322', phases: ['open'], sellable: false },
];

/** Kiểm và chuẩn hoá danh sách trạng thái: mã không trùng, đủ trạng thái mặc định của từng pha (đúng pha). */
export function normalizeUnitStatuses(list: UnitStatusDef[]): UnitStatusDef[] {
  const out: UnitStatusDef[] = [];
  const seen = new Set<string>();
  for (const s of list) {
    if (seen.has(s.key)) throw invalid(`Mã trạng thái "${s.key}" bị trùng`);
    seen.add(s.key);
    out.push({ ...s, phases: [...new Set(s.phases)] });
  }
  for (const [phase, key] of Object.entries(SYSTEM_UNIT_STATUS) as [UnitPhase, string][]) {
    const s = out.find((x) => x.key === key);
    if (!s) out.push(DEFAULT_UNIT_STATUSES.find((d) => d.key === key)!);
    else if (!s.phases.includes(phase)) s.phases.push(phase);
  }
  // Trạng thái mặc định của pha open luôn bán được
  const avail = out.find((x) => x.key === SYSTEM_UNIT_STATUS.open)!;
  avail.sellable = true;
  return out;
}

export const isSystemUnitStatus = (key: string) => SYSTEM_KEYS.has(key);

/** Pha từ trạng thái tồn, giữ chỗ (unitStates): available → open. */
export const phaseOf = (state: 'available' | 'held' | 'deposited' | 'sold'): UnitPhase => (state === 'available' ? 'open' : state);

/** Trạng thái hiển thị: trạng thái đặt tay nếu dùng được ở pha hiện tại, không thì mặc định của pha. */
export function effectiveUnitStatus(list: UnitStatusDef[], phase: UnitPhase, stored: string | null | undefined): UnitStatusDef {
  const manual = stored ? list.find((s) => s.key === stored && s.phases.includes(phase)) : undefined;
  return manual ?? list.find((s) => s.key === SYSTEM_UNIT_STATUS[phase]) ?? DEFAULT_UNIT_STATUSES.find((s) => s.key === SYSTEM_UNIT_STATUS[phase])!;
}
