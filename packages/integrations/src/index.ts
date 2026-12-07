export * from './types';
export * from './registry';
export * from './adapters/mock';
export * from './adapters/vietqr';
export * from './adapters/vnpay';
export * from './adapters/tingee';
export * from './secrets';
export * from './safe-equal';
export * from './adapters/generic';
export * from './adapters/messaging';
export * from './zalo-platform';
export * from './meta-platform';
export * from './marketplace-platform';
export * from './adapters/messaging-more';
export * from './adapters/commerce';
export * from './adapters/invoice';

import { IntegrationRegistry } from './registry';
import { MockEmail, MockMessaging, MockPayment, MockSms, MockVoice } from './adapters/mock';
import { VietQrPayment } from './adapters/vietqr';
import { VnpayPayment } from './adapters/vnpay';
import { TingeePayment } from './adapters/tingee';
import { GenericHttpSms, GenericWebhookVoice, SmtpEmail } from './adapters/generic';
import { ZALO_PLATFORM_ADAPTER } from './zalo-platform';
import { MessengerMessaging, WebchatMessaging, ZaloOaMessaging } from './adapters/messaging';
import { InstagramMessaging, TelegramMessaging, WhatsAppMessaging } from './adapters/messaging-more';
import { MockMarketplace, ShopeeMarketplace, TiktokShopMarketplace } from './adapters/commerce';
import { MockInvoice, VnptInvoice } from './adapters/invoice';

/** Registry mặc định với toàn bộ adapter có trong MVP. */
export function createDefaultRegistry(): IntegrationRegistry {
  return new IntegrationRegistry()
    .register(new MockMessaging('zalo'))
    .register(new MockMessaging('messenger'))
    .register(new WebchatMessaging())
    .register(new ZaloOaMessaging())
    .register(new ZaloOaMessaging(ZALO_PLATFORM_ADAPTER))
    .register(new MessengerMessaging())
    .register(new MockMessaging('instagram'))
    .register(new MockMessaging('whatsapp'))
    .register(new MockMessaging('telegram'))
    .register(new InstagramMessaging())
    .register(new WhatsAppMessaging())
    .register(new TelegramMessaging())
    .register(new MockVoice())
    .register(new GenericWebhookVoice())
    .register(new MockSms())
    .register(new GenericHttpSms())
    .register(new MockEmail())
    .register(new SmtpEmail())
    .register(new MockPayment())
    .register(new VietQrPayment())
    .register(new VnpayPayment())
    .register(new TingeePayment())
    .register(new MockMarketplace('shopee'))
    .register(new MockMarketplace('tiktok_shop'))
    .register(new ShopeeMarketplace())
    .register(new TiktokShopMarketplace())
    .register(new MockInvoice())
    .register(new VnptInvoice());
}
