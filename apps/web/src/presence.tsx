import { useEffect, useSyncExternalStore } from 'react'
import { Badge, Switch, Tooltip } from 'antd'
import { api, errorText } from './api'
import { message } from './feedback'

/** M12c: trạng thái trực của tôi. Web gửi tín hiệu mỗi phút khi đang mở ứng dụng; quá 10 phút không có thì coi là vắng. */
type State = { presence: 'on_duty' | 'away'; onDuty: boolean } | null
let state: State = null
const subs = new Set<() => void>()
const set = (s: State) => { state = s; subs.forEach((f) => f()) }
const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f) } }

/** Gọi một lần ở khung ứng dụng (người có hộp thư) */
export function usePresenceHeartbeat(enabled: boolean) {
  useEffect(() => {
    if (!enabled) return
    const beat = () => { api.post('/inbox/presence/heartbeat', {}).then((r) => set(r.data)).catch(() => undefined) }
    beat()
    const t = setInterval(beat, 60_000)
    return () => clearInterval(t)
  }, [enabled])
}

/** Nút Đang trực / Tạm vắng ở góc trên hộp thư */
export function PresenceToggle() {
  const s = useSyncExternalStore(subscribe, () => state)
  const on = s?.presence !== 'away'
  const change = async (v: boolean) => {
    try { set((await api.put('/inbox/presence', { presence: v ? 'on_duty' : 'away' })).data); message.success(v ? 'Đang trực: sẽ được chia hội thoại mới' : 'Tạm vắng: không nhận hội thoại mới') }
    catch (e) { message.error(errorText(e)) }
  }
  return (
    <Tooltip title="Chỉ người Đang trực mới được tự chia hội thoại mới">
      <span className="presence-toggle" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
        <Badge status={on ? 'success' : 'default'} />
        <Switch size="small" checked={on} onChange={change} checkedChildren="Đang trực" unCheckedChildren="Tạm vắng" aria-label="Trạng thái trực" />
      </span>
    </Tooltip>
  )
}

/** Chấm xanh cho người đang trực */
export const OnDutyDot = ({ on }: { on?: boolean }) => <Badge status={on ? 'success' : 'default'} title={on ? 'Đang trực' : 'Vắng'} />
