// Máy chủ tĩnh tối giản cho bản build Vite (Render/Docker): phục vụ dist/, mọi đường dẫn khác trả index.html (SPA).
import { createReadStream, existsSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import { extname, join, normalize } from 'node:path'

const root = join(import.meta.dirname, 'dist')
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json', '.woff2': 'font/woff2' }

// Cấu hình lúc chạy từ biến CRM_* (một bản build cho nhiều môi trường). Không đặt biến nào thì dùng file tĩnh.
const RUNTIME = Object.fromEntries(Object.entries({
  apiUrl: process.env.CRM_API_URL, realtimeUrl: process.env.CRM_REALTIME_URL, oidcIssuer: process.env.CRM_OIDC_ISSUER,
  oidcClientId: process.env.CRM_OIDC_CLIENT_ID, devLogin: process.env.CRM_DEV_LOGIN, appEnv: process.env.CRM_APP_ENV, release: process.env.CRM_RELEASE,
}).filter(([, v]) => v))
const runtimeJs = `window.__CRM_CONFIG__ = ${JSON.stringify(RUNTIME).replace(/</g, '\\u003c')};\n`

createServer((req, res) => {
  if (Object.keys(RUNTIME).length && (req.url ?? '').split('?')[0] === '/runtime-config.js') {
    res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-cache' })
    res.end(runtimeJs)
    return
  }
  const path = normalize(decodeURIComponent((req.url ?? '/').split('?')[0])).replace(/^(\.\.[/\\])+/, '')
  let file = join(root, path)
  if (!file.startsWith(root) || !existsSync(file) || statSync(file).isDirectory()) file = join(root, 'index.html')
  const immutable = file.includes(`${join(root, 'assets')}`)
  res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream', 'cache-control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache' })
  createReadStream(file).pipe(res)
}).listen(Number(process.env.PORT ?? 3001), '0.0.0.0')
