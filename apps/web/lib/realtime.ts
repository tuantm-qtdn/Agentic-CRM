'use client';
import { useEffect } from 'react';
import { io } from 'socket.io-client';
import { API_URL, getToken } from './api';

/** Nghe sự kiện thời gian thực (tin nhắn mới, agent cần duyệt, thanh toán...) để tự làm mới màn hình. */
export function useRealtime(onEvent: (e: { type: string; data: unknown }) => void) {
  useEffect(() => {
    const token = getToken();
    if (!token) return;
    const socket = io(process.env.NEXT_PUBLIC_REALTIME_URL || API_URL, { path: '/realtime', auth: { token }, transports: ['websocket'] });
    socket.on('event', onEvent);
    return () => { socket.disconnect(); };
  }, [onEvent]);
}
