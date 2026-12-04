/// <reference types="vite/client" />
interface ImportMetaEnv {
  readonly VITE_API_URL?: string
  readonly VITE_REALTIME_URL?: string
  /** Keycloak realm, vd https://sso.example.vn/realms/crm */
  readonly VITE_OIDC_ISSUER?: string
  readonly VITE_OIDC_CLIENT_ID?: string
  /** 'false' để ẩn đăng nhập demo */
  readonly VITE_DEV_LOGIN?: string
}
