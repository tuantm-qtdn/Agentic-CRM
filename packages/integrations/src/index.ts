export * from './types';
export * from './registry';
export * from './adapters/mock';
export * from './adapters/vietqr';
export * from './adapters/vnpay';
export * from './adapters/tingee';
export * from './secrets';
export * from './adapters/generic';
export * from './adapters/messaging';

import { IntegrationRegistry } from './registry';
import { MockEmail, MockMessaging, MockPayment, MockSms, MockVoice } from './adapters/mock';
import { VietQrPayment } from './adapters/vietqr';
import { VnpayPayment } from './adapters/vnpay';
import { TingeePayment } from './adapters/tingee';
import { GenericHttpSms, GenericWebhookVoice, SmtpEmail } from './adapters/generic';
import { MessengerMessaging, WebchatMessaging, ZaloOaMessaging } from './adapters/messaging';

/** Registry mặc định với toàn bộ adapter có trong MVP. */
export function createDefaultRegistry(): IntegrationRegistry {
  return new IntegrationRegistry()
    .register(new MockMessaging('zalo'))
    .register(new MockMessaging('messenger'))
    .register(new WebchatMessaging())
    .register(new ZaloOaMessaging())
    .register(new MessengerMessaging())
    .register(new MockVoice())
    .register(new GenericWebhookVoice())
    .register(new MockSms())
    .register(new GenericHttpSms())
    .register(new MockEmail())
    .register(new SmtpEmail())
    .register(new MockPayment())
    .register(new VietQrPayment())
    .register(new VnpayPayment())
    .register(new TingeePayment());
}
