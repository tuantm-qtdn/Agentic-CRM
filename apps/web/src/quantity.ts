import { useEffect, useState } from 'react'
import { api } from './api'

/** Số chữ số thập phân của số lượng theo đơn vị tính (cấu hình bán hàng). Đơn vị không cấu hình: 0. */
export type UnitDecimals = Record<string, number>

let cache: Promise<UnitDecimals> | null = null
const load = () => (cache ??= api.get<{ quantityDecimals?: UnitDecimals }>('/commerce/settings')
  .then((r) => r.data.quantityDecimals ?? {})
  .catch(() => { cache = null; return {} }))
/** Gọi sau khi lưu cấu hình để màn khác đọc lại */
export const resetUnitDecimals = () => { cache = null }

/** Hàm tra số chữ số thập phân cho một sản phẩm; hàng theo dõi tồn kho luôn là số nguyên. */
export function useQuantityDecimals() {
  const [map, setMap] = useState<UnitDecimals>({})
  useEffect(() => { let live = true; void load().then((m) => { if (live) setMap(m) }); return () => { live = false } }, [])
  return (unit?: string | null, trackStock?: boolean | null) => (trackStock ? 0 : map[(unit ?? '').trim().toLowerCase()] ?? 0)
}

/** Bước nhỏ nhất cho ô nhập số lượng: 1, 0,1, 0,01... */
export const qtyStep = (digits: number) => 1 / 10 ** digits
