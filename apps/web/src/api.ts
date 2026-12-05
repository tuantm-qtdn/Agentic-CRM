import { config } from './runtimeConfig'
import axios from 'axios'
import { message } from './feedback'

const raw = config.apiUrl
/** Địa chỉ server CRM (Render chỉ truyền host thì tự thêm https://). */
export const API_URL = /^https?:\/\//.test(raw) ? raw : `https://${raw}`
export const api = axios.create({ baseURL: `${API_URL}/api/v1` })

/** Cửa hàng đang làm việc (một tài khoản có thể thuộc nhiều cửa hàng); gửi kèm mọi request. */
export const TENANT_KEY = 'crm_tenant'
export const currentTenant = () => localStorage.getItem(TENANT_KEY) || undefined
export function switchTenant(tenantId: string | null) {
  if (tenantId) localStorage.setItem(TENANT_KEY, tenantId)
  else localStorage.removeItem(TENANT_KEY)
}

api.interceptors.request.use((cfg) => {
  const t = localStorage.getItem('crm_token')
  if (t) cfg.headers.Authorization = `Bearer ${t}`
  const tenant = currentTenant()
  if (tenant) cfg.headers['X-Tenant-Id'] = tenant
  return cfg
})

export function errorText(e: any): string {
  // K9: không có quyền xem (GET) thì nói rõ cần hỏi ai; thao tác bị chặn vẫn hiện lý do cụ thể của máy chủ
  if (e?.response?.status === 403 && (e.config?.method ?? 'get').toLowerCase() === 'get') return 'Bạn chưa có quyền xem mục này, hỏi chủ cửa hàng'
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
    // Cửa hàng đã nhớ không còn dùng được (nghỉ việc, bị khóa ở đó): bỏ nhớ rồi thử lại để chọn cửa hàng khác
    if (e?.response?.status === 401 && e.config?.headers?.['X-Tenant-Id'] && !e.config.__retried) {
      switchTenant(null)
      return api.request({ ...e.config, __retried: true, headers: { ...e.config.headers, 'X-Tenant-Id': undefined } })
    }
    if (e?.response?.status === 401 && !location.pathname.startsWith('/login')) {
      // Lý do (tài khoản bị khóa, chưa được mời...) hiện ở trang đăng nhập.
      sessionStorage.setItem('crm_login_error', errorText(e))
      localStorage.removeItem('crm_token')
      switchTenant(null)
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
