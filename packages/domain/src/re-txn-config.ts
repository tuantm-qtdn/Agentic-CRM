import { z } from 'zod';
import { invalid } from './errors';

/**
 * Cấu hình giao dịch căn (BĐS 4, phần B3): danh sách mốc, giấy tờ cần có ở từng mốc, số tiền booking và cọc,
 * hạn hoàn booking, thời gian xác nhận khi tới lượt ráp căn. Cửa hàng có mặc định; mỗi dự án đặt riêng được.
 *
 * Mỗi mốc thuộc một "pha" của căn: held (còn giữ chỗ, chưa đụng tồn), deposited (đã cọc, tồn bị giữ),
 * sold (đã bàn giao, xuất kho). Pha các mốc không được đi lùi theo thứ tự.
 */
export const TXN_PHASES = ['held', 'deposited', 'sold'] as const;
export type TxnPhase = (typeof TXN_PHASES)[number];
export const TXN_PHASE_LABEL: Record<TxnPhase, string> = { held: 'Giữ chỗ (chưa cọc)', deposited: 'Đã cọc (giữ căn)', sold: 'Đã bàn giao (xuất căn)' };
const PHASE_ORDER: Record<TxnPhase, number> = { held: 0, deposited: 1, sold: 2 };

const keyRe = /^[a-z][a-z0-9_]{0,39}$/;
const keyMsg = 'Mã chỉ gồm chữ thường không dấu, số, gạch dưới, bắt đầu bằng chữ';

export const TxnDocDef = z.object({
  key: z.string().regex(keyRe, keyMsg),
  label: z.string().trim().min(1, 'Nhập tên giấy tờ').max(120),
  required: z.boolean().default(true),
});
export type TxnDocDef = z.infer<typeof TxnDocDef>;

export const TxnMilestoneDef = z.object({
  key: z.string().regex(keyRe, keyMsg),
  label: z.string().trim().min(1, 'Nhập tên mốc').max(60),
  phase: z.enum(TXN_PHASES),
  /** Trạng thái căn (BĐS 2) đặt khi giao dịch tới mốc này; trống thì dùng trạng thái mặc định của pha */
  unitStatus: z.string().regex(/^[a-z][a-z0-9_]{0,29}$/).nullable().default(null),
  /** Mốc thu tiền: booking hoặc cọc. Chuyển tới mốc này cần đã thu đủ số tiền tương ứng (quản lý cho qua được) */
  money: z.enum(['booking', 'deposit']).nullable().default(null),
  docs: z.array(TxnDocDef).max(15).default([]),
});
export type TxnMilestoneDef = z.infer<typeof TxnMilestoneDef>;

export const DEFAULT_TXN_MILESTONES: TxnMilestoneDef[] = [
  { key: 'hold', label: 'Giữ chỗ', phase: 'held', unitStatus: 'held', money: null, docs: [] },
  { key: 'booking', label: 'Booking', phase: 'held', unitStatus: 'booking', money: 'booking', docs: [
    { key: 'phieu_thu_booking', label: 'Phiếu thu tiền booking', required: true },
  ] },
  { key: 'deposit', label: 'Đặt cọc', phase: 'deposited', unitStatus: 'deposited', money: 'deposit', docs: [
    { key: 'cccd_nguoi_mua', label: 'CCCD người mua (hai mặt)', required: true },
    { key: 'phieu_thu_coc', label: 'Phiếu thu tiền cọc', required: true },
    { key: 'hd_dat_coc', label: 'Hợp đồng đặt cọc đã ký', required: true },
  ] },
  { key: 'contract', label: 'Ký HĐMB', phase: 'deposited', unitStatus: 'contract', money: null, docs: [
    { key: 'hdmb', label: 'HĐMB hoặc hợp đồng góp vốn đã ký', required: true },
    { key: 'xac_nhan_dot_1', label: 'Xác nhận thanh toán đợt 1', required: false },
  ] },
  { key: 'installments', label: 'Thanh toán theo đợt', phase: 'deposited', unitStatus: 'contract', money: null, docs: [] },
  { key: 'handover', label: 'Bàn giao', phase: 'sold', unitStatus: 'handed_over', money: null, docs: [
    { key: 'bien_ban_ban_giao', label: 'Biên bản bàn giao căn', required: true },
  ] },
  { key: 'title', label: 'Ra sổ', phase: 'sold', unitStatus: 'handed_over', money: null, docs: [
    { key: 'so_hong', label: 'Sổ hồng (bản chụp)', required: true },
  ] },
];

export const ReTxnSettings = z.object({
  milestones: z.array(TxnMilestoneDef).min(2).max(12).default(DEFAULT_TXN_MILESTONES),
  /** Tiền booking mặc định (₫) */
  bookingVnd: z.number().int().min(0).max(100_000_000_000).default(50_000_000),
  /** Tiền cọc mặc định theo % tổng giá (nếu không đặt số tiền cố định) */
  depositPct: z.number().min(0).max(100).default(10),
  /** Tiền cọc cố định (₫), ưu tiên hơn % */
  depositVnd: z.number().int().min(0).max(100_000_000_000).nullable().default(null),
  /** Booking hoàn lại 100% nếu khách không cọc trong số ngày này */
  bookingRefundDays: z.number().int().min(0).max(90).default(7),
  /** Ráp căn: người kế tiếp có số giờ này để xác nhận khi căn được trả */
  queueConfirmHours: z.number().int().min(1).max(72).default(2),
});
export type ReTxnSettings = z.infer<typeof ReTxnSettings>;
export const DEFAULT_RE_TXN_SETTINGS: ReTxnSettings = ReTxnSettings.parse({});

/** Kiểm danh sách mốc: mã không trùng, pha không đi lùi, có ít nhất một mốc cọc trở lên, giấy tờ không trùng mã trong mốc. */
export function normalizeMilestones(list: TxnMilestoneDef[]): TxnMilestoneDef[] {
  const seen = new Set<string>();
  let prev = -1;
  for (const m of list) {
    if (seen.has(m.key)) throw invalid(`Mã mốc "${m.key}" bị trùng`);
    seen.add(m.key);
    const o = PHASE_ORDER[m.phase];
    if (o < prev) throw invalid(`Mốc "${m.label}" thuộc pha "${TXN_PHASE_LABEL[m.phase]}" không được đứng sau mốc của pha muộn hơn`);
    prev = o;
    const docKeys = new Set<string>();
    for (const d of m.docs) {
      if (docKeys.has(d.key)) throw invalid(`Giấy tờ "${d.label}" của mốc "${m.label}" bị trùng mã`);
      docKeys.add(d.key);
    }
  }
  if (!list.some((m) => m.phase !== 'held')) throw invalid('Cần ít nhất một mốc từ Đặt cọc trở đi');
  if (list.filter((m) => m.money === 'booking').length > 1 || list.filter((m) => m.money === 'deposit').length > 1) throw invalid('Mỗi loại thu tiền (booking, cọc) chỉ gắn một mốc');
  return list;
}

/** Sinh mã mốc, mã giấy tờ từ tên (bỏ dấu) cho người dùng không phải tự gõ mã */
export function slugKey(label: string, fallback = 'muc'): string {
  const s = label.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase()
    .replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40);
  return /^[a-z]/.test(s) ? s : `${fallback}_${s}`.slice(0, 40);
}

export const phaseRank = (p: TxnPhase) => PHASE_ORDER[p];
