import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import { Spin } from 'antd'
import { api } from './api'
import { useAppearance } from './appearance'
import { loadGridPrefs, type GridPref } from './gridPrefs'
import { oidcLogout } from './oidc'

/** Người dùng đang đăng nhập (trả về từ GET /auth/me của server CRM). */
export type Me = {
  tenantId: string; userId: string; role: string; kind: 'user' | 'agent' | 'service'; email?: string
  full_name: string
  role_name?: string
  branch?: { id: string; name: string } | null
  dataScope?: 'all' | 'branch' | 'own'
  permissions: string[]
  tenant?: { id: string; name: string; slug: string }
  ui_prefs?: any
  grid_prefs?: Record<string, GridPref>
}
const Ctx = createContext<{ me: Me | null; reload: () => void; logout: () => void }>({ me: null, reload: () => {}, logout: () => {} })
export const useAuth = () => useContext(Ctx)

export function AuthProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<Me | null>(null)
  const [loading, setLoading] = useState(true)
  const { load } = useAppearance()
  const reload = () => {
    if (!localStorage.getItem('crm_token')) { setLoading(false); setMe(null); return }
    api.get('/auth/me')
      .then((r) => { setMe(r.data); if (r.data?.ui_prefs && Object.keys(r.data.ui_prefs).length) load(r.data.ui_prefs); loadGridPrefs(r.data?.grid_prefs) })
      .catch(() => setMe(null))
      .finally(() => setLoading(false))
  }
  useEffect(reload, [])
  const logout = () => { localStorage.removeItem('crm_token'); loadGridPrefs({}); setMe(null); void oidcLogout() }
  if (loading) return <Spin style={{ margin: 80 }} />
  return <Ctx.Provider value={{ me, reload, logout }}>{children}</Ctx.Provider>
}

/** Có quyền `perm` (mã quyền của @crm/auth, vd 'contact:read'). */
export const can = (me: Me | null, perm: string) => !!me?.permissions?.includes(perm)
