import { useEffect, useRef, useState } from 'react'
import { Button, Tooltip } from 'antd'
import { api, errorText } from '../api'
import { BrandLogo } from '../components/BrandLogo'
import { message } from '../feedback'

export type WhatsAppConfig = { appId: string; version: string; configId: string }
type LoginResponse = { authResponse?: { code?: string } }
type FacebookSdk = {
  init: (options: { appId: string; version: string; xfbml: boolean }) => void
  login: (callback: (response: LoginResponse) => void, options: {
    config_id: string; response_type: 'code'; override_default_response_type: boolean; extras: Record<string, never>
  }) => void
}
type SignupEvent = { type?: string; event?: string; data?: { phone_number_id?: string; waba_id?: string } }
type SignupAttempt = {
  code?: string
  assets?: { phoneId: string; wabaId: string }
  cleanup: () => void
}

let sdkPromise: Promise<FacebookSdk> | undefined
function loadFacebookSdk() {
  const win = window as Window & { FB?: FacebookSdk; fbAsyncInit?: () => void }
  if (win.FB) return Promise.resolve(win.FB)
  sdkPromise ??= new Promise<FacebookSdk>((resolve, reject) => {
    const script = document.createElement('script')
    script.src = 'https://connect.facebook.net/en_US/sdk.js'
    script.async = true
    const fail = () => {
      clearTimeout(timeout)
      script.remove()
      sdkPromise = undefined
      reject(new Error('Không tải được cửa sổ kết nối của Meta'))
    }
    const timeout = window.setTimeout(fail, 15_000)
    win.fbAsyncInit = () => {
      if (!win.FB) { fail(); return }
      clearTimeout(timeout)
      resolve(win.FB)
    }
    script.onerror = fail
    document.head.append(script)
  })
  return sdkPromise
}

export default function WhatsAppSignup({ config, onConnected, disabled }: {
  config: WhatsAppConfig; onConnected: () => void; disabled: boolean
}) {
  const [sdk, setSdk] = useState<FacebookSdk>()
  const [busy, setBusy] = useState(false)
  const [sdkError, setSdkError] = useState(false)
  const [retry, setRetry] = useState(0)
  const attempt = useRef<SignupAttempt | null>(null)

  useEffect(() => {
    let active = true
    setSdk(undefined)
    setSdkError(false)
    void loadFacebookSdk().then((fb) => {
      if (!active) return
      fb.init({ appId: config.appId, version: config.version, xfbml: false })
      setSdk(fb)
    }).catch(() => { if (active) setSdkError(true) })
    return () => {
      active = false
      attempt.current?.cleanup()
      attempt.current = null
    }
  }, [config.appId, config.version, config.configId, retry])

  const start = () => {
    if (!sdk || attempt.current || busy) return
    setBusy(true)
    const finish = (notice?: string) => {
      current.cleanup()
      if (attempt.current !== current) return
      attempt.current = null
      setBusy(false)
      if (notice) message.info(notice)
    }
    const submit = () => {
      if (attempt.current !== current || !current.code || !current.assets) return
      const body = { code: current.code, ...current.assets }
      current.cleanup()
      current.code = undefined
      void api.post<{ name: string }>('/channels/connect/whatsapp/complete', body).then(({ data }) => {
        if (attempt.current !== current) return
        message.success(`Đã kết nối ${data.name}`)
        onConnected()
      }).catch((e) => {
        if (attempt.current === current) message.error(errorText(e))
      }).finally(() => finish())
    }
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== 'https://www.facebook.com' && event.origin !== 'https://web.facebook.com') return
      let data: SignupEvent
      try { data = typeof event.data === 'string' ? JSON.parse(event.data) : event.data } catch { return }
      if (data?.type !== 'WA_EMBEDDED_SIGNUP') return
      if (data.event === 'CANCEL' || data.event === 'ERROR') {
        finish(data.event === 'CANCEL' ? 'Bạn đã dừng cấp quyền trên Meta' : 'Meta chưa hoàn thành cấp quyền WhatsApp')
        return
      }
      if (data.event !== 'FINISH' && data.event !== 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING') return
      const phoneId = data.data?.phone_number_id
      const wabaId = data.data?.waba_id
      if (!phoneId || !wabaId) { finish('Meta chưa trả số điện thoại WhatsApp'); return }
      current.assets = { phoneId, wabaId }
      submit()
    }
    const timeout = window.setTimeout(() => finish('Phiên cấp quyền WhatsApp đã hết hạn'), 10 * 60_000)
    const current: SignupAttempt = {
      cleanup: () => {
        window.clearTimeout(timeout)
        window.removeEventListener('message', onMessage)
      },
    }
    attempt.current = current
    window.addEventListener('message', onMessage)
    try {
      sdk.login((response) => {
        if (attempt.current !== current) return
        const code = response.authResponse?.code
        if (!code) { finish('Meta chưa cấp quyền cho CRM'); return }
        current.code = code
        submit()
      }, { config_id: config.configId, response_type: 'code', override_default_response_type: true, extras: {} })
    } catch {
      finish('Không mở được cửa sổ kết nối của Meta')
    }
  }

  return <Tooltip title={sdkError ? 'Bấm để tải lại kết nối Meta' : ''}>
    <Button size="small" icon={<BrandLogo id="whatsapp" size={14} />} loading={busy || (!sdk && !sdkError)}
      disabled={disabled} onClick={sdkError ? () => setRetry((value) => value + 1) : start}>
      Kết nối WhatsApp
    </Button>
  </Tooltip>
}
