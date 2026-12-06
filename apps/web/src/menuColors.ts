// Tính màu menu bên trái (sidebar) từ lựa chọn của người dùng — không phụ thuộc React/antd để test được bằng node.

export const isHex = (s: unknown): s is string => typeof s === 'string' && /^#[0-9a-fA-F]{6}$/.test(s)

const rgb = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16))
const hex = (c: number[]) => '#' + c.map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('').toUpperCase()
/** Trộn màu a với b theo tỉ lệ t (0 = a, 1 = b). */
export const mix = (a: string, b: string, t: number) => { const x = rgb(a), y = rgb(b); return hex(x.map((v, i) => v + (y[i] - v) * t)) }
const lum = (h: string) => { const [r, g, b] = rgb(h).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 }); return 0.2126 * r + 0.7152 * g + 0.0722 * b }
/** Độ tương phản theo WCAG (1–21). */
export const contrast = (a: string, b: string) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05) }

const WHITE = '#FFFFFF'
const INK = '#102643'
/** Chuẩn WCAG AA cho chữ thường. */
export const MIN_TEXT_CONTRAST = 4.5

/** Chữ trắng hoặc chữ sẫm, cái nào dễ đọc hơn trên nền bg. */
export const bestTextOn = (bg: string) => contrast(WHITE, bg) >= contrast(INK, bg) ? WHITE : INK

/** Giữ tông màu c nhưng làm sáng/tối dần tới khi đủ tương phản trên nền bg; không được thì dùng trắng/sẫm. */
export function readableOn(c: string, bg: string, min = MIN_TEXT_CONTRAST) {
  if (contrast(c, bg) >= min) return c
  const toward = bestTextOn(bg)
  for (let t = 0.1; t <= 1.0001; t += 0.1) { const out = mix(c, toward, t); if (contrast(out, bg) >= min) return out }
  return toward
}

/** Màu menu người dùng chọn; null = theo giao diện chung. */
export type MenuChoice = { menu_bg: string | null; menu_text: string | null; menu_active: string | null }

/** Màu mặc định của menu lấy từ bộ màu chung (sáng/tối). */
export type MenuBase = { surface: string; nav: string; navIcon: string; subtle: string; hover: string; line: string; p: string; p100: string }

export type MenuPalette = {
  bg: string; text: string; icon: string; muted: string; hover: string; line: string
  /** Nền / chữ của mục đang chọn và vạch nhấn bên trái. */
  selBg: string; selText: string; bar: string
  /** true nếu màu chữ người dùng chọn quá nhạt/đậm so với nền và đã được tự chỉnh để đọc được. */
  textAdjusted: boolean
}

export function menuPalette(base: MenuBase, m: MenuChoice): MenuPalette {
  const customBg = isHex(m.menu_bg)
  const bg = customBg ? m.menu_bg!.toUpperCase() : base.surface
  let text = base.nav
  let textAdjusted = false
  if (isHex(m.menu_text)) {
    text = readableOn(m.menu_text.toUpperCase(), bg)
    textAdjusted = text !== m.menu_text.toUpperCase()
  } else if (customBg) {
    // Nền tối: chữ trắng dịu; nền sáng: giữ màu chữ menu chuẩn nếu đọc được
    text = bestTextOn(bg) === WHITE ? readableOn(mix(WHITE, bg, 0.1), bg) : readableOn(base.nav, bg)
  }
  const custom = customBg || isHex(m.menu_text)
  const icon = custom ? text : base.navIcon
  const muted = custom ? mix(text, bg, 0.3) : base.subtle
  const hover = customBg ? mix(bg, text, 0.08) : base.hover
  const line = customBg ? mix(bg, text, 0.14) : base.line
  let selBg: string, selText: string, bar: string
  if (isHex(m.menu_active)) {
    selBg = m.menu_active.toUpperCase(); selText = bestTextOn(selBg); bar = selBg
    // Nền mục chọn trùng màu nền menu thì vạch nhấn dùng màu chữ cho thấy rõ
    if (contrast(selBg, bg) < 1.5) bar = text
  } else if (custom) {
    selBg = mix(bg, text, 0.16); selText = readableOn(text, selBg); bar = text
  } else {
    selBg = base.p100; selText = base.p; bar = base.p
  }
  return { bg, text, icon, muted, hover, line, selBg, selText, bar, textAdjusted }
}
