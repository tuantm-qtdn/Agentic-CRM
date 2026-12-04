/**
 * Cấu hình web: ưu tiên giá trị lúc chạy (window.__CRM_CONFIG__ do serve.mjs sinh từ biến CRM_*),
 * không có thì dùng giá trị VITE_* lúc build (dev, Render demo).
 */
type RuntimeConfig = Partial<Record<'apiUrl' | 'realtimeUrl' | 'oidcIssuer' | 'oidcClientId' | 'devLogin' | 'appEnv' | 'release', string>>

const rt: RuntimeConfig = (globalThis as { __CRM_CONFIG__?: RuntimeConfig }).__CRM_CONFIG__ ?? {}
const pick = (a?: string, b?: string) => (a && a.length ? a : b && b.length ? b : undefined)

export const config = {
  apiUrl: pick(rt.apiUrl, import.meta.env.VITE_API_URL) ?? 'http://localhost:4000',
  realtimeUrl: pick(rt.realtimeUrl, import.meta.env.VITE_REALTIME_URL),
  oidcIssuer: pick(rt.oidcIssuer, import.meta.env.VITE_OIDC_ISSUER),
  oidcClientId: pick(rt.oidcClientId, import.meta.env.VITE_OIDC_CLIENT_ID),
  devLogin: pick(rt.devLogin, import.meta.env.VITE_DEV_LOGIN) !== 'false',
  appEnv: pick(rt.appEnv, import.meta.env.VITE_APP_ENV) ?? 'dev',
  release: pick(rt.release, import.meta.env.VITE_RELEASE),
  version: import.meta.env.VITE_APP_VERSION ?? '0.0.0',
}
