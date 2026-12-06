import type { ReactNode } from 'react'
import { ApiOutlined, BankOutlined, CommentOutlined, ExperimentOutlined, FileTextOutlined, MailOutlined, MessageOutlined, PhoneOutlined, RobotOutlined, ShopOutlined, UserOutlined } from '@ant-design/icons'
import { BRAND_PATHS } from './brandPaths'

/** Logo dạng chữ cho thương hiệu Việt chưa có trong Simple Icons: ô bo góc màu nhận diện + chữ viết tắt. */
type Badge = { title: string; text: string; bg: string; fg?: string }
const BADGES: Record<string, Badge> = {
  vnpay: { title: 'VNPay', text: 'VNPAY', bg: '#005BAA' },
  vnpt: { title: 'VNPT', text: 'VNPT', bg: '#0755B7' },
  vietqr: { title: 'VietQR', text: 'QR', bg: '#E31E25' },
  tingee: { title: 'Tingee', text: 'T', bg: '#00A86B' },
  openai: { title: 'OpenAI', text: 'AI', bg: '#10A37F' },
}
/** Hệ thống không có thương hiệu riêng (chuẩn chung, giả lập, nhập tay): dùng icon chung. */
const GENERIC: Record<string, [ReactNode, string]> = {
  webchat: [<CommentOutlined />, '#13A8A8'],
  email: [<MailOutlined />, '#597EF7'],
  sms: [<MessageOutlined />, '#FA8C16'],
  voice: [<PhoneOutlined />, '#52C41A'],
  api: [<ApiOutlined />, '#8C8C8C'],
  ai: [<RobotOutlined />, '#722ED1'],
  bank: [<BankOutlined />, '#1677FF'],
  person: [<UserOutlined />, '#8C8C8C'],
  shop: [<ShopOutlined />, '#FA541C'],
  invoice: [<FileTextOutlined />, '#2F54EB'],
  mock: [<ExperimentOutlined />, '#8C8C8C'],
}

/** Logo vẽ dạng ô vuông nền màu (logo gốc là chữ, thu nhỏ khó đọc). */
const TILE = new Set(['zalo'])

/** Đổi mã kênh/adapter/nguồn trong CRM về một khóa logo. */
const ALIAS: Record<string, string> = {
  'zalo-oa': 'zalo', 'zalo-oa-shared': 'zalo', zns: 'zalo', zalo_oa: 'zalo',
  'tiktok-shop': 'tiktok', tiktok_shop: 'tiktok',
  web: 'webchat', web_form: 'webchat', smtp: 'email', 'generic-http': 'sms', 'generic-sip-webhook': 'voice', call: 'voice', phone: 'voice',
  'vnpt-invoice': 'vnpt', transfer: 'bank', chat: 'ai', manual: 'person',
  // loại tích hợp (kind) dùng làm logo dự phòng
  messaging: 'webchat', payment: 'bank', commerce: 'shop', invoice: 'invoice',
}
export function brandKey(id?: string | null): string | null {
  if (!id) return null
  const k = id.toLowerCase()
  if (k === 'mock' || k === 'demo') return 'mock'
  // Adapter giả lập của một kênh (mock-zalo, mock-shopee) vẫn hiện logo kênh đó
  if (k.startsWith('mock-')) { const inner = brandKey(k.slice(5)); return inner && known(inner) ? inner : 'mock' }
  return ALIAS[k] ?? k
}
const known = (k: string) => k in BRAND_PATHS || k in BADGES || k in GENERIC
export const hasBrandLogo = (id?: string | null) => {
  const k = brandKey(id)
  return !!k && known(k)
}

/**
 * Logo hệ thống tích hợp (Zalo, Messenger, Shopee, VNPay...). `id` là mã kênh, mã adapter hoặc nguồn đơn;
 * `fallback` là mã dùng khi `id` không có logo (vd loại tích hợp `sms`, `voice`). Không có gì khớp thì không vẽ.
 */
export function BrandLogo({ id, fallback, size = 16, title, style }: { id?: string | null; fallback?: string; size?: number; title?: string; style?: React.CSSProperties }) {
  const k = hasBrandLogo(id) ? brandKey(id)! : hasBrandLogo(fallback) ? brandKey(fallback)! : null
  if (!k) return null
  const label = title ?? BRAND_PATHS[k]?.title ?? BADGES[k]?.title ?? k
  // Bọc trong .anticon để Tag, Button của antd căn lề và khoảng cách như icon thường
  const wrap = (inner: ReactNode, color?: string) => (
    <span className="anticon brand-logo" data-brand={k} role="img" aria-label={label} title={label}
      style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flex: 'none', width: size, height: size, fontSize: size, lineHeight: 0, color, verticalAlign: '-0.125em', ...style }}>{inner}</span>
  )
  const si = BRAND_PATHS[k]
  if (si && TILE.has(k)) {
    // Logo chữ (Zalo) nhỏ quá khó đọc: vẽ như icon ứng dụng, chữ trắng trên nền màu thương hiệu
    return wrap(<svg viewBox="0 0 24 24" width={size} height={size} aria-hidden>
      <rect width="24" height="24" rx="5.5" fill={si.hex} /><path d={si.path} fill="#fff" transform="translate(2.4 2.4) scale(0.8)" />
    </svg>)
  }
  if (si) {
    // TikTok có màu đen: theo màu chữ để thấy được ở giao diện tối
    return wrap(<svg viewBox="0 0 24 24" width={size} height={size} aria-hidden fill={si.hex === '#000000' ? 'currentColor' : si.hex}><path d={si.path} /></svg>)
  }
  const b = BADGES[k]
  if (b) {
    const w = Math.min(20, 6 + b.text.length * 4.2)
    return wrap(<svg viewBox="0 0 24 24" width={size} height={size} aria-hidden>
      <rect width="24" height="24" rx="5" fill={b.bg} />
      <text x="12" y="12.5" textAnchor="middle" dominantBaseline="middle" fill={b.fg ?? '#fff'} fontSize={b.text.length > 2 ? 9 : 13} fontWeight={800}
        fontFamily="Arial, Helvetica, sans-serif" textLength={b.text.length > 1 ? w : undefined} lengthAdjust="spacingAndGlyphs">{b.text}</text>
    </svg>)
  }
  const [icon, color] = GENERIC[k]
  return wrap(icon, color)
}

/** Logo + tên, căn hàng ngang; dùng thay cho chữ trơn ở bảng, thẻ, ô chọn. */
export function BrandLabel({ id, fallback, children, size = 16, gap = 6 }: { id?: string | null; fallback?: string; children: ReactNode; size?: number; gap?: number }) {
  return (
    <span className="brand-label" style={{ display: 'inline-flex', alignItems: 'center', gap, minWidth: 0 }}>
      <BrandLogo id={id} fallback={fallback} size={size} /><span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>{children}</span>
    </span>
  )
}
