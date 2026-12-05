import { useEffect, useState } from 'react'
import { api } from './api'

/** Số chữ số thập phân của số lượng theo đơn vị tính (cấu hình bán hàng). Đơn vị không cấu hình: 0. */
export type UnitDecimals = Record<string, number>
export type UnitHoldConfig = { enabled: boolean; defaultHoldHours: number; maxHoldsPerSales: number; autoReleaseOnExpire: boolean }
type CommerceFlags = { quantityDecimals: UnitDecimals; unitHold?: UnitHoldConfig }

let cache: Promise<CommerceFlags> | null = null
const load = () => (cache ??= api.get<Partial<CommerceFlags>>('/commerce/settings')
  .then((r) => ({ quantityDecimals: r.data.quantityDecimals ?? {}, unitHold: r.data.unitHold }))
  .catch(() => { cache = null; return { quantityDecimals: {} } }))
/** Gọi sau khi lưu cấu hình để màn khác đọc lại */
export const resetUnitDecimals = () => { cache = null }

/** Cấu hình bán hàng dùng chung cho nhiều màn (tải một lần) */
export function useCommerceFlags() {
  const [flags, setFlags] = useState<CommerceFlags>({ quantityDecimals: {} })
  useEffect(() => { let live = true; void load().then((m) => { if (live) setFlags(m) }); return () => { live = false } }, [])
  return flags
}

/** Hàm tra số chữ số thập phân cho một sản phẩm; hàng theo dõi tồn kho luôn là số nguyên. */
export function useQuantityDecimals() {
  const { quantityDecimals: map } = useCommerceFlags()
  return (unit?: string | null, trackStock?: boolean | null) => (trackStock ? 0 : map[(unit ?? '').trim().toLowerCase()] ?? 0)
}

/** Bước nhỏ nhất cho ô nhập số lượng: 1, 0,1, 0,01... */
export const qtyStep = (digits: number) => 1 / 10 ** digits
