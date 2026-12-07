import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import type { TablePaginationConfig, TableProps } from 'antd'
import { api, errorText } from '../api'

/** Trang kết quả chuẩn của API danh sách. */
export interface Page<T> { items: T[]; total: number; page: number; pageSize: number }

const BASE = ['page', 'pageSize', 'sort', 'q']

/**
 * Danh sách phân trang/sắp xếp/tìm kiếm phía server, trạng thái nằm trên URL (?page=&pageSize=&sort=&q=&<bộ lọc>)
 * để F5, quay lại, gửi link đều giữ đúng trang đang xem.
 */
export function useServerList<T = any>(url: string, opts: { filters?: string[]; pageSize?: number; timeout?: number } = {}) {
  const [sp, setSp] = useSearchParams()
  const keys = useMemo(() => [...BASE, ...(opts.filters ?? [])], [opts.filters])
  const params = useMemo(() => {
    const o: Record<string, string> = {}
    for (const k of keys) { const v = sp.get(k); if (v) o[k] = v }
    if (!o.pageSize && opts.pageSize) o.pageSize = String(opts.pageSize)
    return o
  }, [sp, keys, opts.pageSize])
  const [data, setData] = useState<Page<T>>()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string>()
  const paramKey = JSON.stringify(params)

  // Chỉ nhận kết quả của lần gọi mới nhất: lần tải cũ về sau (ví dụ tải lại khi vừa gõ tìm kiếm) không được ghi đè
  const seq = useRef(0)
  const reload = useCallback(() => {
    const mine = ++seq.current
    setLoading(true)
    setError(undefined)
    return api.get<Page<T>>(url, {
      params, timeout: opts.timeout,
      timeoutErrorMessage: 'Máy chủ phản hồi quá lâu. Vui lòng thử lại.',
    }).then((r) => { if (mine === seq.current) { setData(r.data); setError(undefined) } })
      .catch((e) => { if (mine === seq.current) setError(errorText(e)) }).finally(() => { if (mine === seq.current) setLoading(false) })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url, paramKey, opts.timeout])
  useEffect(() => { void reload() }, [reload])

  /** Đổi tham số trên URL; đổi bộ lọc/tìm kiếm thì về trang 1. */
  const set = useCallback((patch: Record<string, string | undefined | null>, keepPage = false) => {
    setSp((prev) => {
      const n = new URLSearchParams(prev)
      for (const [k, v] of Object.entries(patch)) { if (v == null || v === '') n.delete(k); else n.set(k, v) }
      if (!keepPage) n.delete('page')
      return n
    }, { replace: true })
  }, [setSp])

  const [sortField, sortDir] = (params.sort ?? '').split(':')
  const tableProps: Pick<TableProps<T>, 'dataSource' | 'loading' | 'pagination' | 'onChange'> & { sortOrderOf: (key: string) => 'ascend' | 'descend' | null } = {
    dataSource: data?.items,
    loading,
    pagination: {
      current: data?.page ?? Number(params.page ?? 1), pageSize: data?.pageSize ?? Number(params.pageSize ?? 50),
      total: data?.total ?? 0, showSizeChanger: true, pageSizeOptions: [20, 50, 100, 200],
      showTotal: (t) => `${t.toLocaleString('vi-VN')} bản ghi`,
    } satisfies TablePaginationConfig,
    onChange: (pg, _f, sorter) => {
      const s = Array.isArray(sorter) ? sorter[0] : sorter
      const key = (s?.columnKey ?? s?.field) as string | undefined
      const sort = key && s?.order ? `${key}:${s.order === 'ascend' ? 'asc' : 'desc'}` : undefined
      const sortChanged = (sort ?? '') !== (params.sort ?? '')
      set({ page: sortChanged ? undefined : String(pg.current ?? 1), pageSize: String(pg.pageSize ?? 50), sort }, !sortChanged)
    },
    sortOrderOf: (key) => (sortField === key ? (sortDir === 'asc' ? 'ascend' : 'descend') : null),
  }
  return { data, loading, error, reload, params, set, tableProps }
}
