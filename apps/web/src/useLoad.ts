import { useCallback, useEffect, useState } from 'react'
import { api, errorText } from './api'

/** Tải dữ liệu GET từ API, có `reload` để làm mới. `url = null` thì chưa tải. */
export function useLoad<T = any>(url: string | null, params?: Record<string, unknown>) {
  const [data, setData] = useState<T>()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string>()
  const key = url + JSON.stringify(params ?? {})
  const reload = useCallback(() => {
    if (!url) { setData(undefined); return Promise.resolve() }
    setLoading(true)
    return api.get(url, { params }).then((r) => { setData(r.data); setError(undefined) })
      .catch((e) => setError(errorText(e))).finally(() => setLoading(false))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])
  useEffect(() => { void reload() }, [reload])
  return { data, loading, error, reload }
}
