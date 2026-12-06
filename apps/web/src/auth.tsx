import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import { Button, Card, List, Spin } from 'antd'
import { ShopOutlined } from '@ant-design/icons'
import { api, currentTenant, switchTenant } from './api'
import { setTenantTimezone } from './format'
import { useAppearance } from './appearance'
import { loadGridPrefs, type GridPref } from './gridPrefs'
import { oidcLogout } from './oidc'

/** Người dùng đang đăng nhập (trả về từ GET /auth/me của server CRM). */
export type Me = {
  tenantId: string; userId: string; role: string; kind: 'user' | 'agent' | 'service'; email?: string
  full_name: string
  role_name?: string
  branch?: { id: string; name: string } | null
  dataScope?: 'all' | 'branch' | 'team' | 'own'
  teamId?: string | null
  accountId?: string | null
  permissions: string[]
  tenant?: { id: string; name: string; slug: string; timezone?: string }
  ui_prefs?: any
  grid_prefs?: Record<string, GridPref>
}
/** Một cửa hàng mà tài khoản đang là thành viên (GET /auth/memberships). */
export type Membership = { tenantId: string; tenantName: string; tenantSlug: string; userId: string; role: string; status: string }

const Ctx = createContext<{ me: Me | null; reload: () => void; logout: () => void }>({ me: null, reload: () => {}, logout: () => {} })
export const useAuth = () => useContext(Ctx)

export function AuthProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<Me | null>(null)
  const [loading, setLoading] = useState(true)
  // Tài khoản thuộc nhiều cửa hàng mà chưa chọn (server trả 409): hiện màn chọn cửa hàng
  const [stores, setStores] = useState<Membership[] | null>(null)
  const { load } = useAppearance()
  const reload = () => {
    if (!localStorage.getItem('crm_token')) { setLoading(false); setMe(null); return }
    api.get('/auth/me')
      .then((r) => {
        setTenantTimezone(r.data?.tenant?.timezone); setMe(r.data); setStores(null)
        // Ghi nhớ cửa hàng đang dùng để các tab và lần mở sau đi đúng cửa hàng
        if (r.data?.tenantId && !currentTenant()) switchTenant(r.data.tenantId)
        if (r.data?.ui_prefs && Object.keys(r.data.ui_prefs).length) load(r.data.ui_prefs); loadGridPrefs(r.data?.grid_prefs)
      })
      .catch(async (e) => {
        setMe(null)
        if (e?.response?.status === 409) setStores(await api.get('/auth/memberships').then((r) => r.data).catch(() => []))
      })
      .finally(() => setLoading(false))
  }
  useEffect(reload, [])
  const logout = () => { localStorage.removeItem('crm_token'); switchTenant(null); loadGridPrefs({}); setMe(null); void oidcLogout() }
  if (loading) return <Spin style={{ margin: 80 }} />
  if (stores) return <StorePicker stores={stores} onPick={(id) => { switchTenant(id); setLoading(true); reload() }} onLogout={logout} />
  return <Ctx.Provider value={{ me, reload, logout }}>{children}</Ctx.Provider>
}

/** Có quyền `perm` (mã quyền của @crm/auth, vd 'contact:read'). */
export const can = (me: Me | null, perm: string) => !!me?.permissions?.includes(perm)

/** Chọn cửa hàng khi tài khoản thuộc nhiều cửa hàng (sau đăng nhập hoặc khi cửa hàng đã nhớ không còn dùng được). */
function StorePicker({ stores, onPick, onLogout }: { stores: Membership[]; onPick: (tenantId: string) => void; onLogout: () => void }) {
  return (
    <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', padding: 16 }}>
      <Card title="Chọn cửa hàng" style={{ width: 420, maxWidth: '100%' }} extra={<Button type="link" onClick={onLogout}>Đăng xuất</Button>}>
        <List dataSource={stores} locale={{ emptyText: 'Tài khoản chưa thuộc cửa hàng nào' }}
          renderItem={(m) => (
            <List.Item style={{ cursor: 'pointer' }} onClick={() => onPick(m.tenantId)} actions={[<Button key="go" type="primary" size="small">Vào</Button>]}>
              <List.Item.Meta avatar={<ShopOutlined style={{ fontSize: 20 }} />} title={m.tenantName} description={m.status === 'invited' ? 'Lời mời mới, sẽ kích hoạt khi vào' : undefined} />
            </List.Item>
          )} />
      </Card>
    </div>
  )
}
