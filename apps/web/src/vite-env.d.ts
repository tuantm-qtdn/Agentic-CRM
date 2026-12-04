/// <reference types="vite/client" />
interface ImportMetaEnv {
  readonly VITE_API_URL?: string
  /** Phiên bản phát hành (mã commit), gắn vào báo lỗi giao diện. */
  readonly VITE_RELEASE?: string
  /** Phiên bản ứng dụng (lấy từ package.json khi build). */
  readonly VITE_APP_VERSION?: string
  /** dev | demo | staging | production: hiện nhãn môi trường (production không hiện). */
  readonly VITE_APP_ENV?: string
  readonly VITE_REALTIME_URL?: string
  /** Keycloak realm, vd https://sso.example.vn/realms/crm */
  readonly VITE_OIDC_ISSUER?: string
  readonly VITE_OIDC_CLIENT_ID?: string
  /** 'false' để ẩn đăng nhập demo */
  readonly VITE_DEV_LOGIN?: string
}
