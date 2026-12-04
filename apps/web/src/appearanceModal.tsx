// Hộp thoại Tùy chỉnh giao diện: tách riêng và tải khi mở (ColorPicker khá nặng, ít khi dùng)
import { useEffect, useState, type ReactNode } from 'react'
import { Button, ColorPicker, Modal, Segmented, Tooltip, Typography } from 'antd'
import { CheckOutlined, DesktopOutlined, MoonOutlined, SkinOutlined, SunOutlined } from '@ant-design/icons'
import { DEFAULT_PREFS, palette, PRESETS, resolveDark, type UiPrefs } from './theme'
import { applied, useAppearance, useSystemDark } from './appearance'

/** Ảnh thu nhỏ của giao diện (thanh trên, menu, thẻ) theo bộ màu tương ứng. */
function Thumb({ p, systemDark, split }: { p: UiPrefs; systemDark: boolean; split?: boolean }) {
  const one = (dk: boolean) => {
    const c = palette({ ...applied(p), mode: p.mode === 'system' ? (dk ? 'dark' : 'light') : p.mode }, dk)
    return (
      <div className="thm" style={{ background: c.bg }}>
        <div className="thm-top" style={{ background: c.surface, borderColor: c.line }}><i style={{ background: c.p }} /></div>
        <div className="thm-side" style={{ background: c.surface, borderColor: c.line }}>
          <b style={{ background: c.p100 }} /><b style={{ background: c.line2 }} /><b style={{ background: c.line2 }} />
        </div>
        <div className="thm-card" style={{ background: c.surface, borderColor: c.line }}>
          <b style={{ background: c.text, opacity: .8 }} /><b style={{ background: c.subtle, width: '50%' }} /><i style={{ background: c.p }} />
        </div>
      </div>
    )
  }
  if (!split) return one(resolveDark(applied(p), systemDark))
  return <div className="thm-split"><div>{one(false)}</div><div>{one(true)}</div></div>
}

const MODES: { key: UiPrefs['mode']; label: string; icon: ReactNode; hint: string }[] = [
  { key: 'light', label: 'Sáng', icon: <SunOutlined />, hint: 'Giao diện chuẩn SME HRM' },
  { key: 'dark', label: 'Tối', icon: <MoonOutlined />, hint: 'Dịu mắt khi làm việc tối' },
  { key: 'system', label: 'Theo hệ thống', icon: <DesktopOutlined />, hint: 'Tự đổi theo máy tính' },
  { key: 'custom', label: 'Tùy chỉnh', icon: <SkinOutlined />, hint: 'Chọn màu, cỡ chữ, mật độ' },
]

function Row({ label, children }: { label: string; children: ReactNode }) {
  return <div className="ap-row"><div className="ap-l">{label}</div><div className="ap-c">{children}</div></div>
}

export default function AppearanceModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { prefs, preview, save } = useAppearance()
  const systemDark = useSystemDark()
  const [v, setV] = useState<UiPrefs>(prefs)
  const [busy, setBusy] = useState(false)
  useEffect(() => { if (open) setV(prefs) }, [open])
  const upd = (patch: Partial<UiPrefs>) => { const n = { ...v, ...patch }; setV(n); preview(n) }
  const close = () => { preview(null); onClose() }
  const ok = async () => {
    setBusy(true)
    try { await save(v); onClose() } catch { Modal.error({ title: 'Chưa lưu được giao diện', content: 'Vui lòng thử lại sau.' }) } finally { setBusy(false) }
  }
  const presetHit = PRESETS.some((x) => x.color.toUpperCase() === v.primary.toUpperCase())
  return (
    <Modal title="Giao diện" open={open} onCancel={close} width={640} destroyOnHidden
      footer={<div style={{ display: 'flex', gap: 8 }}>
        <Button onClick={() => upd(DEFAULT_PREFS)}>Khôi phục mặc định</Button>
        <span style={{ flex: 1 }} />
        <Button onClick={close}>Hủy</Button>
        <Button type="primary" loading={busy} onClick={ok}>Lưu</Button>
      </div>}>
      <Typography.Paragraph type="secondary" style={{ marginTop: -4 }}>
        Giao diện được lưu theo tài khoản của bạn và áp dụng trên mọi máy bạn đăng nhập. Thay đổi hiển thị ngay để xem trước.
      </Typography.Paragraph>
      <div className="ap-modes" role="radiogroup" aria-label="Chế độ giao diện">
        {MODES.map((m) => (
          <button key={m.key} role="radio" aria-checked={v.mode === m.key} className={`ap-mode ${v.mode === m.key ? 'on' : ''}`} onClick={() => upd({ mode: m.key })}>
            <Thumb p={{ ...v, mode: m.key }} systemDark={systemDark} split={m.key === 'system'} />
            <span className="ap-mode-l">{m.icon}<b>{m.label}</b>{v.mode === m.key && <CheckOutlined className="ap-tick" />}</span>
            <small>{m.hint}</small>
          </button>
        ))}
      </div>
      {v.mode === 'custom' && (
        <div className="ap-custom">
          <Row label="Nền">
            <Segmented value={v.base} onChange={(x) => upd({ base: x as UiPrefs['base'] })}
              options={[{ value: 'light', label: 'Sáng', icon: <SunOutlined /> }, { value: 'dark', label: 'Tối', icon: <MoonOutlined /> }]} />
          </Row>
          <Row label="Màu chủ đạo">
            <div className="ap-swatches">
              {PRESETS.map((x) => (
                <Tooltip key={x.color} title={x.name}>
                  <button className={`ap-sw ${x.color.toUpperCase() === v.primary.toUpperCase() ? 'on' : ''}`} style={{ background: x.color }}
                    aria-label={x.name} onClick={() => upd({ primary: x.color })}>
                    {x.color.toUpperCase() === v.primary.toUpperCase() && <CheckOutlined />}
                  </button>
                </Tooltip>
              ))}
              <ColorPicker value={v.primary} disabledAlpha format="hex" onChangeComplete={(c) => upd({ primary: c.toHexString().toUpperCase() })}>
                <Button size="small" className={!presetHit ? 'ap-own on' : 'ap-own'}>
                  <span className="ap-own-dot" style={{ background: v.primary }} />{presetHit ? 'Màu khác…' : v.primary}
                </Button>
              </ColorPicker>
            </div>
          </Row>
          <Row label="Cỡ chữ">
            <Segmented value={v.font_size} onChange={(x) => upd({ font_size: x as UiPrefs['font_size'] })}
              options={[{ value: 13, label: 'Nhỏ' }, { value: 14, label: 'Vừa' }, { value: 15, label: 'Lớn' }, { value: 16, label: 'Rất lớn' }]} />
          </Row>
          <Row label="Mật độ">
            <Segmented value={v.compact ? 'c' : 'n'} onChange={(x) => upd({ compact: x === 'c' })}
              options={[{ value: 'n', label: 'Thoải mái' }, { value: 'c', label: 'Gọn (hiện nhiều dòng hơn)' }]} />
          </Row>
          <Row label="Bo góc">
            <Segmented value={v.radius} onChange={(x) => upd({ radius: x as UiPrefs['radius'] })}
              options={[{ value: 'sharp', label: 'Vuông' }, { value: 'normal', label: 'Vừa' }, { value: 'round', label: 'Tròn' }]} />
          </Row>
        </div>
      )}
    </Modal>
  )
}
