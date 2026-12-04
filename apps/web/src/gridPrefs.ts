import { useSyncExternalStore } from 'react'
import { api } from './api'

/** Cấu hình cột của một bảng: thứ tự (mã cột) và các cột bị ẩn. Lưu theo từng tài khoản. */
export type GridPref = { order: string[]; hidden: string[] }
type Store = Record<string, GridPref>

const LS_KEY = 'crm_grids'
const read = (): Store => { try { const v = JSON.parse(localStorage.getItem(LS_KEY) || '{}'); return v && typeof v === 'object' ? v : {} } catch { return {} } }
const write = (s: Store) => { try { localStorage.setItem(LS_KEY, JSON.stringify(s)) } catch { /* bỏ qua */ } }

let store: Store = read()
const listeners = new Set<() => void>()
const emit = () => listeners.forEach((l) => l())
const timers: Record<string, ReturnType<typeof setTimeout>> = {}

/** Nạp cấu hình đã lưu của người dùng vừa đăng nhập (từ /auth/me). */
export function loadGridPrefs(p: any) {
  store = p && typeof p === 'object' ? p : {}
  write(store); emit()
}

export function useGridPref(key: string): GridPref | undefined {
  return useSyncExternalStore((l) => { listeners.add(l); return () => { listeners.delete(l) } }, () => store[key])
}

/** Đổi cấu hình: áp dụng ngay trên màn hình, gửi lên máy chủ sau một nhịp ngắn (gộp các thao tác liên tiếp). */
export function setGridPref(key: string, pref: GridPref | null) {
  const next = { ...store }
  if (pref) next[key] = pref; else delete next[key]
  store = next; write(store); emit()
  if (!localStorage.getItem('crm_token')) return
  clearTimeout(timers[key])
  timers[key] = setTimeout(() => {
    const req = pref ? api.put(`/auth/me/grid-prefs/${key}`, pref) : api.delete(`/auth/me/grid-prefs/${key}`)
    req.catch(() => { /* lưu máy chủ lỗi: vẫn giữ trên trình duyệt này */ })
  }, 600)
}
