import { Alert } from 'antd'
import { Link } from 'react-router-dom'
import { can, useAuth } from '../auth'
import { useLoad } from '../useLoad'

/** Tên agent hiển thị trong lời nhắc bật agent */
const AGENT_NAME: Record<string, string> = { copilot: 'Trợ lý nhân viên', analytics: 'Hỏi đáp số liệu (Phân tích)' }

/**
 * Agent có đang bật không. Chưa tải xong coi như bật (không khóa nút nhầm); máy chủ vẫn kiểm lại khi gọi.
 */
export function useAgentOn(key: string): boolean {
  const { data } = useLoad<Record<string, boolean>>('/agents/enabled')
  return data ? data[key] !== false : true
}

/** Nội dung lời nhắc: nhân viên biết ai bật được; chủ (có quyền cấu hình agent) có link tới trang Agent AI. */
export function AiOffText({ agent, extra }: { agent: string; extra?: string }) {
  const { me } = useAuth()
  const name = AGENT_NAME[agent] ?? 'agent AI'
  return <span className="ai-off-text">Chủ cửa hàng bật {name} ở trang Agent AI{extra ? `. ${extra}` : ''}{can(me, 'agent:configure') && <> · <Link to="/ai/agents">Mở trang Agent AI</Link></>}</span>
}

/** Lời nhắc khi agent tắt (thay cho báo lỗi khi bấm nút AI) */
export function AiOffHint({ agent, extra }: { agent: string; extra?: string }) {
  return <Alert type="info" showIcon className="ai-off-hint" style={{ marginBottom: 12 }} title={<AiOffText agent={agent} extra={extra} />} />
}
