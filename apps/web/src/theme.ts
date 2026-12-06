import { theme as antdTheme, type ThemeConfig } from 'antd'
import { isHex, menuPalette, mix, contrast, type MenuChoice, type MenuPalette } from './menuColors'

export { isHex, mix } from './menuColors'

/** Cá nhân hóa giao diện (lưu theo từng người dùng ở máy chủ, xem PUT /api/auth/me/ui-prefs). */
export type UiPrefs = {
  mode: 'light' | 'dark' | 'system' | 'custom'
  base: 'light' | 'dark'          // nền khi mode = custom
  primary: string                 // màu chủ đạo khi mode = custom (#RRGGBB)
  font_size: 13 | 14 | 15 | 16
  compact: boolean
  radius: 'sharp' | 'normal' | 'round'
  /** Màu menu bên trái khi mode = custom (#RRGGBB); null = theo giao diện chung. */
  menu_bg: string | null
  menu_text: string | null
  menu_active: string | null
}

export const DEFAULT_PRIMARY = '#0755B7'
export const DEFAULT_PREFS: UiPrefs = { mode: 'light', base: 'light', primary: DEFAULT_PRIMARY, font_size: 14, compact: false, radius: 'normal', menu_bg: null, menu_text: null, menu_active: null }

/** Màu chủ đạo gợi ý (mặc định là xanh VNPT SME). */
export const PRESETS: { name: string; color: string }[] = [
  { name: 'Xanh VNPT', color: '#0755B7' },
  { name: 'Xanh trời', color: '#0284C7' },
  { name: 'Xanh ngọc', color: '#0E7490' },
  { name: 'Xanh lá', color: '#15803D' },
  { name: 'Tím', color: '#6D28D9' },
  { name: 'Hồng', color: '#BE185D' },
  { name: 'Cam', color: '#C2410C' },
  { name: 'Than chì', color: '#334155' },
]

/** Màu nền menu gợi ý (null = theo nền chung). */
export const MENU_PRESETS: { name: string; color: string | null }[] = [
  { name: 'Theo nền chung', color: null },
  { name: 'Xanh than', color: '#0F1E36' },
  { name: 'Xanh VNPT', color: '#0755B7' },
  { name: 'Xám đá', color: '#1E293B' },
  { name: 'Xanh rêu', color: '#14532D' },
  { name: 'Tím than', color: '#2E1065' },
  { name: 'Xám nhạt', color: '#EEF2F6' },
]

export function normalizePrefs(p: any): UiPrefs {
  const o = { ...DEFAULT_PREFS, ...(p && typeof p === 'object' ? p : {}) }
  if (!['light', 'dark', 'system', 'custom'].includes(o.mode)) o.mode = 'light'
  if (!['light', 'dark'].includes(o.base)) o.base = 'light'
  if (!isHex(o.primary)) o.primary = DEFAULT_PRIMARY
  if (![13, 14, 15, 16].includes(o.font_size)) o.font_size = 14
  if (!['sharp', 'normal', 'round'].includes(o.radius)) o.radius = 'normal'
  o.compact = !!o.compact
  for (const k of ['menu_bg', 'menu_text', 'menu_active'] as const) o[k] = isHex(o[k]) ? o[k].toUpperCase() : null
  return o
}

/** Nền sáng hay tối thực tế (mode = system dùng cài đặt của hệ điều hành). */
export function resolveDark(p: UiPrefs, systemDark: boolean) {
  return p.mode === 'dark' || (p.mode === 'system' && systemDark) || (p.mode === 'custom' && p.base === 'dark')
}

// ---------- Tính màu ----------
/** Làm sáng dần màu tới khi đủ tương phản (≥ min) trên nền bg — dùng cho chữ/đường viền màu chủ đạo ở nền tối. */
function legibleOn(c: string, bg: string, min: number) {
  let out = c
  for (let t = 0.08; contrast(out, bg) < min && t <= 0.8; t += 0.08) out = mix(c, '#FFFFFF', t)
  return out
}

export type Palette = {
  dark: boolean
  p: string; p2: string; p50: string; p100: string; p200: string
  bg: string; surface: string; surface2: string; hover: string; line: string; line2: string
  text: string; muted: string; subtle: string; nav: string; navIcon: string
  ok: string; warn: string; err: string; info: string; purple: string
  okBg: string; warnBg: string; errBg: string; infoBg: string; neutralBg: string; orangeBg: string; purpleBg: string
  kbCol: string; scrim: string
  menu: MenuPalette
}

/** Bộ màu đầy đủ theo design system SME HRM; nền tối là bản phái sinh cùng tông xanh than. */
export function palette(p: UiPrefs, systemDark: boolean): Palette {
  const c = basePalette(p, systemDark)
  const choice: MenuChoice = p.mode === 'custom' ? p : { menu_bg: null, menu_text: null, menu_active: null }
  return { ...c, menu: menuPalette(c, choice) }
}

function basePalette(p: UiPrefs, systemDark: boolean): Omit<Palette, 'menu'> {
  const dark = resolveDark(p, systemDark)
  const primary = p.mode === 'custom' ? p.primary : DEFAULT_PRIMARY
  if (!dark) {
    const def = primary.toUpperCase() === DEFAULT_PRIMARY
    return {
      dark,
      p: primary, p2: def ? '#0863CE' : mix(primary, '#FFFFFF', 0.1),
      p50: def ? '#EFF7FF' : mix(primary, '#FFFFFF', 0.94), p100: def ? '#E3F0FF' : mix(primary, '#FFFFFF', 0.89),
      p200: def ? '#BDDAFA' : mix(primary, '#FFFFFF', 0.72),
      bg: '#F2F7FD', surface: '#FFFFFF', surface2: '#F7FAFE', hover: '#F5F9FE', line: '#D9E5F2', line2: '#E9F0F7',
      text: '#102643', muted: '#4D637E', subtle: '#637991', nav: '#304964', navIcon: '#425B76',
      ok: '#047857', warn: '#93450A', err: '#BB252F', info: '#1D4ED8', purple: '#7C3AED',
      okBg: '#ECFDF5', warnBg: '#FFFBEB', errBg: '#FEF2F2', infoBg: '#EFF6FF', neutralBg: '#F1F4F8', orangeBg: '#FFF7ED', purpleBg: '#F3EEFF',
      kbCol: '#EAF1F9', scrim: 'rgba(16, 38, 67, .35)',
    }
  }
  const surface = '#111C2D'
  const pp = legibleOn(primary, surface, 4.2)
  return {
    dark,
    p: pp, p2: mix(pp, '#FFFFFF', 0.12),
    p50: mix(primary, surface, 0.84), p100: mix(primary, surface, 0.74), p200: mix(primary, surface, 0.5),
    bg: '#0A1321', surface, surface2: '#152236', hover: '#18263B', line: '#263852', line2: '#1D2C42',
    text: '#E4ECF6', muted: '#A6B5C8', subtle: '#8798AE', nav: '#C4D0DE', navIcon: '#A6B5C8',
    ok: '#34D399', warn: '#FBBF24', err: '#F87171', info: '#60A5FA', purple: '#A78BFA',
    okBg: '#0F2E26', warnBg: '#33270E', errBg: '#3A1A1E', infoBg: '#14264A', neutralBg: '#1B283B', orangeBg: '#35210F', purpleBg: '#261D45',
    kbCol: '#0E1828', scrim: 'rgba(0, 0, 0, .55)',
  }
}

/** Ghi bộ màu vào biến CSS trên <html> (styles.css và style nội tuyến dùng var(--...)). */
export function applyCssVars(c: Palette, p: UiPrefs) {
  const r = document.documentElement
  const solid = p.mode === 'custom' ? p.primary : DEFAULT_PRIMARY   // nền đặc có chữ trắng (avatar, logo, bong bóng chat)
  const v: Record<string, string> = {
    p: c.p, p2: c.p2, p50: c.p50, p100: c.p100, p200: c.p200, bg: c.bg, surface: c.surface, surface2: c.surface2, hover: c.hover,
    line: c.line, line2: c.line2, text: c.text, muted: c.muted, subtle: c.subtle, nav: c.nav, 'nav-icon': c.navIcon,
    ok: c.ok, warn: c.warn, err: c.err, info: c.info, purple: c.purple,
    'ok-bg': c.okBg, 'warn-bg': c.warnBg, 'err-bg': c.errBg, 'info-bg': c.infoBg, 'neutral-bg': c.neutralBg, 'orange-bg': c.orangeBg, 'purple-bg': c.purpleBg,
    'kb-col': c.kbCol, scrim: c.scrim,
    'menu-bg': c.menu.bg, 'menu-text': c.menu.text, 'menu-icon': c.menu.icon, 'menu-muted': c.menu.muted, 'menu-hover': c.menu.hover,
    'menu-line': c.menu.line, 'menu-sel-bg': c.menu.selBg, 'menu-sel-text': c.menu.selText, 'menu-bar': c.menu.bar, 'p-solid': solid, 'logo-a': mix(solid, '#000000', 0.08), 'logo-b': mix(solid, '#FFFFFF', 0.08),
  }
  for (const [k, val] of Object.entries(v)) r.style.setProperty(`--${k}`, val)
  r.dataset.theme = c.dark ? 'dark' : 'light'
  r.style.colorScheme = c.dark ? 'dark' : 'light'
  r.style.background = c.bg
  r.style.fontSize = `${p.font_size}px`
  const meta = document.querySelector('meta[name="theme-color"]')
  if (meta) meta.setAttribute('content', c.surface)
}

const RADIUS = { sharp: [4, 4, 6], normal: [9, 8, 14], round: [14, 12, 20] } as const

export function buildTheme(p: UiPrefs, systemDark: boolean): ThemeConfig {
  const c = palette(p, systemDark)
  const [r, rs, rl] = RADIUS[p.radius]
  const solid = p.mode === 'custom' ? p.primary : DEFAULT_PRIMARY
  const algorithm = [c.dark ? antdTheme.darkAlgorithm : antdTheme.defaultAlgorithm, ...(p.compact ? [antdTheme.compactAlgorithm] : [])]
  return {
    algorithm,
    token: {
      colorPrimary: c.dark ? mix(solid, '#FFFFFF', 0.15) : c.p,   // nút đặc chữ trắng: giữ đậm để đủ tương phản
      colorInfo: c.info,
      colorSuccess: c.dark ? '#10B981' : c.ok,
      colorWarning: c.dark ? '#F59E0B' : '#B45309',
      colorError: c.dark ? '#EF4444' : c.err,
      colorLink: c.p2,
      colorText: c.text,
      colorTextSecondary: c.muted,
      colorTextTertiary: c.subtle,
      colorBorder: c.line,
      colorBorderSecondary: c.line2,
      colorBgLayout: c.bg,
      colorBgContainer: c.surface,
      colorBgElevated: c.dark ? '#16243A' : '#FFFFFF',
      colorFillAlter: c.surface2,
      borderRadius: r,
      borderRadiusSM: rs,
      borderRadiusLG: rl,
      controlHeight: p.compact ? 30 : 36,
      controlOutline: c.p100,
      controlOutlineWidth: 3,
      fontFamily: "'Be Vietnam Pro', system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif",
      fontSize: p.font_size,
      lineHeight: 1.45,
      boxShadowSecondary: c.dark ? '0 12px 32px rgba(0,0,0,.5)' : '0 12px 32px rgba(17,24,39,.14)',
    },
    components: {
      Layout: { headerBg: c.surface, siderBg: c.menu.bg, lightSiderBg: c.menu.bg, bodyBg: c.bg, headerHeight: 60, headerPadding: '0 16px 0 12px' },
      Menu: {
        itemBg: 'transparent', subMenuItemBg: 'transparent', itemBorderRadius: r, itemMarginInline: 10, itemMarginBlock: 2,
        itemHeight: p.compact ? 36 : 42, itemColor: c.menu.text, itemHoverBg: c.menu.hover, itemHoverColor: c.menu.text,
        itemSelectedBg: c.menu.selBg, itemSelectedColor: c.menu.selText, iconSize: 18, activeBarBorderWidth: 0, fontSize: p.font_size,
        popupBg: c.dark ? '#16243A' : '#FFFFFF',
      },
      Card: { headerFontSize: p.font_size + 2, headerHeight: p.compact ? 44 : 52, paddingLG: p.compact ? 14 : 18 },
      Table: { headerBg: c.surface2, headerColor: c.nav, rowHoverBg: c.hover, borderColor: c.line2, headerSplitColor: 'transparent', cellPaddingBlock: p.compact ? 6 : 10, cellPaddingInline: 10 },
      Button: { primaryShadow: 'none', defaultShadow: 'none', fontWeight: 600, defaultHoverBg: c.p50, defaultHoverBorderColor: c.p200, defaultHoverColor: c.text },
      Tabs: { itemColor: c.muted, itemSelectedColor: c.p, itemHoverColor: c.text, titleFontSize: p.font_size - 1, inkBarColor: c.p },
      Segmented: { itemSelectedColor: c.p, trackBg: c.neutralBg, itemSelectedBg: c.dark ? '#22324A' : '#FFFFFF' },
      Input: { hoverBorderColor: c.p200, activeBorderColor: c.p2 },
      Select: { hoverBorderColor: c.p200, activeBorderColor: c.p2, optionSelectedBg: c.p50 },
      DatePicker: { hoverBorderColor: c.p200, activeBorderColor: c.p2 },
      Statistic: { contentFontSize: 24 },
      Tag: { defaultBg: c.neutralBg, defaultColor: c.muted },
      Modal: { borderRadiusLG: rl },
    },
  }
}
