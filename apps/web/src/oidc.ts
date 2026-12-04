import { UserManager, WebStorageStateStore, type User } from 'oidc-client-ts'

/**
 * Đăng nhập Keycloak (OIDC, Authorization Code + PKCE). Bật khi build có VITE_OIDC_ISSUER và VITE_OIDC_CLIENT_ID.
 * Không cấu hình thì web dùng đăng nhập demo (POST /auth/dev-login).
 */
const issuer = import.meta.env.VITE_OIDC_ISSUER
const clientId = import.meta.env.VITE_OIDC_CLIENT_ID
export const oidcEnabled = !!(issuer && clientId)
/** Ẩn đăng nhập demo trên môi trường thật (VITE_DEV_LOGIN=false). */
export const devLoginEnabled = import.meta.env.VITE_DEV_LOGIN !== 'false'

const mgr = oidcEnabled ? new UserManager({
  authority: issuer!, client_id: clientId!,
  redirect_uri: `${location.origin}/auth/callback`, post_logout_redirect_uri: `${location.origin}/login`,
  scope: 'openid profile email', automaticSilentRenew: true,
  userStore: new WebStorageStateStore({ store: localStorage }),
}) : null

// Token mới sau khi gia hạn ngầm: cập nhật cho axios (đọc từ crm_token).
const keep = (u: User | null) => { if (u?.access_token) localStorage.setItem('crm_token', u.access_token) }
mgr?.events.addUserLoaded(keep)
mgr?.events.addAccessTokenExpired(() => localStorage.removeItem('crm_token'))
void mgr?.getUser().then(keep)

export const oidcLogin = () => mgr?.signinRedirect()

export async function oidcCallback(): Promise<void> {
  if (!mgr) throw new Error('Chưa cấu hình đăng nhập OIDC')
  keep(await mgr.signinRedirectCallback())
}

export async function oidcLogout(): Promise<void> {
  if (mgr && (await mgr.getUser())) { await mgr.removeUser(); await mgr.signoutRedirect(); return }
  location.href = '/login'
}
