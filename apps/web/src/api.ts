import axios from 'axios'
import { message } from './feedback'

const raw = import.meta.env.VITE_API_URL || 'http://localhost:4000'
/** Địa chỉ server CRM (Render chỉ truyền host thì tự thêm https://). */
export const API_URL = /^https?:\/\//.test(raw) ? raw : `https://${raw}`
export const api = axios.create({ baseURL: `${API_URL}/api/v1` })

api.interceptors.request.use((cfg) => {
  const t = localStorage.getItem('crm_token')
  if (t) cfg.headers.Authorization = `Bearer ${t}`
  return cfg
})

export function errorText(e: any): string {
  const d = e?.response?.data?.error ?? e?.response?.data?.detail
  if (!d) return e?.message || 'Có lỗi xảy ra'
  if (typeof d === 'string') return d
  if (d.message) return d.errors?.length ? `${d.message}: ${d.errors.join('; ')}` : d.message
  if (Array.isArray(d)) return d.map((x: any) => x.msg).join('; ')
  return JSON.stringify(d)
}

api.interceptors.response.use(
  (r) => r,
  (e) => {
    if (e?.response?.status === 401 && !location.pathname.startsWith('/login')) {
      // Lý do (tài khoản bị khóa, chưa được mời...) hiện ở trang đăng nhập.
      sessionStorage.setItem('crm_login_error', errorText(e))
      localStorage.removeItem('crm_token')
      location.href = '/login'
    }
    return Promise.reject(e)
  },
)

export async function call<T = any>(p: Promise<{ data: T }>, ok?: string): Promise<T | undefined> {
  try {
    const r = await p
    if (ok) message.success(ok)
    return r.data
  } catch (e) {
    message.error(errorText(e))
    return undefined
  }
}

export async function download(url: string, params: any, filename: string) {
  try {
    const r = await api.get(url, { params, responseType: 'blob' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(r.data)
    a.download = filename
    a.click()
    URL.revokeObjectURL(a.href)
  } catch (e: any) {
    let msg = 'Không tải được tệp'
    try { const d = JSON.parse(await e.response.data.text()); msg = d.error ?? d.detail ?? msg } catch { /* noop */ }
    message.error(msg)
  }
}
