import { App, message as staticMessage } from 'antd'
import type { MessageInstance } from 'antd/es/message/interface'

/**
 * Thông báo nhanh dùng được ngoài component (api.ts, template). Lấy từ <App> của antd để theo đúng theme sáng/tối;
 * trước khi <FeedbackBinder/> chạy thì tạm dùng bản tĩnh.
 */
export let message: MessageInstance = staticMessage

export function FeedbackBinder() {
  message = App.useApp().message
  return null
}
