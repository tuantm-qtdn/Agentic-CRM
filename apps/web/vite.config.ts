import { readFileSync } from 'node:fs'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// Phiên bản hiển thị lấy từ package.json gốc (tăng khi phát hành, xem docs/RELEASE.md).
const version = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version ?? '0.0.0'

export default defineConfig({
  plugins: [react()],
  server: { port: 3001 },
  build: { chunkSizeWarningLimit: 1500 },
  define: { 'import.meta.env.VITE_APP_VERSION': JSON.stringify(process.env.VITE_APP_VERSION ?? version) },
})
