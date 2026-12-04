import { config } from './runtimeConfig'
import { useEffect, useRef } from 'react'
import { io } from 'socket.io-client'
import { API_URL, currentTenant } from './api'

const RT_RAW = config.realtimeUrl || API_URL
const RT_URL = /^https?:\/\//.test(RT_RAW) ? RT_RAW : `https://${RT_RAW}`

/** Nghe sự kiện thời gian thực (tin nhắn mới, agent cần duyệt, thanh toán...) để tự làm mới màn hình. */
export function useRealtime(onEvent: (e: { type: string; data: unknown }) => void) {
  const cb = useRef(onEvent)
  cb.current = onEvent
  useEffect(() => {
    const token = localStorage.getItem('crm_token')
    if (!token) return
    const socket = io(RT_URL, { path: '/realtime', auth: { token, tenantId: currentTenant() }, transports: ['websocket'] })
    socket.on('event', (e) => cb.current(e))
    return () => { socket.disconnect() }
  }, [])
}
