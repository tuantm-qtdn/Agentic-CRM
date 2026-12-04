import { config } from './runtimeConfig'
import { Component, type ReactNode } from 'react'
import { Button, Result } from 'antd'
import { API_URL } from './api'

const RELEASE = config.release ?? 'dev'
let sent = 0

/** Gửi lỗi giao diện về server (ghi log + đếm chỉ số). Tối đa 10 lỗi mỗi phiên, không gửi nội dung người dùng nhập. */
export function reportError(kind: 'error' | 'unhandledrejection' | 'react', err: unknown) {
  if (sent >= 10) return
  sent++
  const e = err instanceof Error ? err : new Error(typeof err === 'string' ? err : JSON.stringify(err))
  const body = JSON.stringify({ kind, message: e.message.slice(0, 2000), stack: e.stack?.slice(0, 8000), url: location.origin + location.pathname, release: RELEASE })
  try {
    // keepalive: vẫn gửi được khi người dùng rời trang.
    void fetch(`${API_URL}/api/v1/client-errors`, { method: 'POST', body, headers: { 'content-type': 'application/json' }, keepalive: true }).catch(() => undefined)
  } catch { /* bỏ qua */ }
}

export function installErrorReporting() {
  window.addEventListener('error', (ev) => reportError('error', ev.error ?? ev.message))
  window.addEventListener('unhandledrejection', (ev) => reportError('unhandledrejection', ev.reason))
}

/** Bắt lỗi khi vẽ giao diện: hiện trang thân thiện thay cho màn trắng, và báo lỗi về server. */
export class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  componentDidCatch(error: unknown) { reportError('react', error) }
  render() {
    if (!this.state.failed) return this.props.children
    return <Result status="error" title="Màn hình gặp lỗi" subTitle="Lỗi đã được ghi lại. Anh/chị tải lại trang để tiếp tục."
      extra={<Button type="primary" onClick={() => location.reload()}>Tải lại trang</Button>} />
  }
}
