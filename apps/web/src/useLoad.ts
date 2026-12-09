import { useCallback, useEffect, useRef, useState } from 'react'
import { api, errorText } from './api'

/** Tải dữ liệu GET từ API, có `reload` để làm mới. `url = null` thì chưa tải. */
export function useLoad<T = any>(url: string | null, params?: Record<string, unknown>, timeout?: number) {
  const [data, setData] = useState<T>()
  const [loading, setLoading] = useState(!!url)
  const [error, setError] = useState<string>()
  const key = url + JSON.stringify(params ?? {})
  const request = useRef<AbortController | null>(null)
  const reload = useCallback(() => {
    request.current?.abort()
    setError(undefined)
    if (!url) {
      setData(undefined)
      setLoading(false)
      return Promise.resolve()
    }
    const controller = new AbortController()
    request.current = controller
    setLoading(true)
    return api.get<T>(url, {
      params, signal: controller.signal, timeout,
      timeoutErrorMessage: 'Máy chủ phản hồi quá lâu. Vui lòng thử lại.',
    }).then((r) => { if (!controller.signal.aborted) setData(r.data) })
      .catch((e) => { if (!controller.signal.aborted) setError(errorText(e)) })
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, timeout])
  useEffect(() => {
    void reload()
    return () => request.current?.abort()
  }, [reload])
  return { data, loading, error, reload }
}
