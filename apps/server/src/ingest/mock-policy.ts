import type { AppConfig } from '@crm/nest-common';
/**
 * Adapter giả lập (mock*) không có chữ ký thật. Chỉ môi trường dev (máy lập trình viên, CI) mới nhận webhook giả lập
 * khi cửa hàng chưa bật tích hợp; demo/staging phải bật tích hợp giả lập như mọi tích hợp khác; production không nhận.
 */
export function mockWebhookPolicy(env: AppConfig['APP_ENV'], adapterId: string, configured: boolean): 'allow' | 'not_found' | 'not_enabled' {
  if (!adapterId.startsWith('mock')) return configured ? 'allow' : 'not_enabled';
  if (env === 'production') return 'not_found';
  if (env === 'dev') return 'allow';
  return configured ? 'allow' : 'not_enabled';
}
