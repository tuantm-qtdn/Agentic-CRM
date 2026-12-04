import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useState, type ReactNode } from 'react'
import { ConfigProvider, Tooltip } from 'antd'
import { MoonOutlined, SunOutlined } from '@ant-design/icons'
import { api } from './api'
import { applyCssVars, buildTheme, DEFAULT_PREFS, normalizePrefs, palette, resolveDark, type UiPrefs } from './theme'

const LS_KEY = 'crm_ui'
const readCache = (): UiPrefs => { try { return normalizePrefs(JSON.parse(localStorage.getItem(LS_KEY) || 'null')) } catch { return DEFAULT_PREFS } }
const writeCache = (p: UiPrefs) => { try { localStorage.setItem(LS_KEY, JSON.stringify(p)) } catch { /* bỏ qua */ } }
/** Cỡ chữ, mật độ, bo góc chỉ áp dụng ở chế độ Tùy chỉnh; Sáng/Tối/Theo hệ thống dùng mặc định của design system. */
export const applied = (p: UiPrefs): UiPrefs => p.mode === 'custom' ? p : { ...DEFAULT_PREFS, mode: p.mode }

type Ctx = {
  prefs: UiPrefs
  dark: boolean
  /** Xem trước (chưa lưu); null = bỏ xem trước. */
  preview: (p: UiPrefs | null) => void
  save: (p: UiPrefs) => Promise<void>
  /** Nạp giao diện đã lưu của người dùng vừa đăng nhập. */
  load: (p: any) => void
}
const AppearanceCtx = createContext<Ctx>({ prefs: DEFAULT_PREFS, dark: false, preview: () => {}, save: async () => {}, load: () => {} })
export const useAppearance = () => useContext(AppearanceCtx)

export function useSystemDark() {
  const mq = typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null
  const [d, setD] = useState(!!mq?.matches)
  useEffect(() => {
    if (!mq) return
    const h = (e: MediaQueryListEvent) => setD(e.matches)
    mq.addEventListener('change', h); return () => mq.removeEventListener('change', h)
  }, [])
  return d
}

export function AppearanceProvider({ children, locale }: { children: ReactNode; locale: any }) {
  const [prefs, setPrefs] = useState<UiPrefs>(readCache)
  const [draft, setDraft] = useState<UiPrefs | null>(null)
  const systemDark = useSystemDark()
  const eff = applied(draft ?? prefs)
  const dark = resolveDark(eff, systemDark)
  const theme = useMemo(() => buildTheme(eff, systemDark), [JSON.stringify(eff), systemDark])
  useLayoutEffect(() => { applyCssVars(palette(eff, systemDark), eff) }, [JSON.stringify(eff), systemDark])

  const load = useCallback((p: any) => { const n = normalizePrefs(p); setPrefs(n); writeCache(n) }, [])
  const save = useCallback(async (p: UiPrefs) => {
    const n = normalizePrefs(p)
    setPrefs(n); setDraft(null); writeCache(n)
    if (localStorage.getItem('crm_token')) await api.put('/auth/me/ui-prefs', n)
  }, [])
  const ctx = useMemo(() => ({ prefs, dark, preview: setDraft, save, load }), [prefs, dark, save, load])
  return (
    <AppearanceCtx.Provider value={ctx}>
      <ConfigProvider locale={locale} theme={theme}>{children}</ConfigProvider>
    </AppearanceCtx.Provider>
  )
}

/** Nút đổi nhanh sáng/tối trên thanh trên cùng (giữ nguyên các tùy chỉnh khác). */
export function ThemeToggle() {
  const { prefs, dark, save } = useAppearance()
  const flip = () => save(prefs.mode === 'custom' ? { ...prefs, base: dark ? 'light' : 'dark' } : { ...prefs, mode: dark ? 'light' : 'dark' }).catch(() => {})
  return (
    <Tooltip title={dark ? 'Chuyển sang giao diện sáng' : 'Chuyển sang giao diện tối'}>
      <button className="icon-btn" aria-label={dark ? 'Giao diện sáng' : 'Giao diện tối'} onClick={flip}>
        {dark ? <SunOutlined style={{ fontSize: 18 }} /> : <MoonOutlined style={{ fontSize: 18 }} />}
      </button>
    </Tooltip>
  )
}
