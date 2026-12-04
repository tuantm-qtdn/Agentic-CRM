import { createContext, useContext, useEffect } from 'react'

/** Trang chi tiết (dự án, kế hoạch…) đặt nhãn cuối của breadcrumb, ví dụ mã + tên dự án đang xem. */
export const CrumbCtx = createContext<(label: string | undefined) => void>(() => {})

export function useCrumbTail(label: string | undefined) {
  const set = useContext(CrumbCtx)
  useEffect(() => { set(label); return () => set(undefined) }, [label])
}
