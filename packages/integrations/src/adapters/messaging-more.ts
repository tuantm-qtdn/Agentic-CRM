import { createHmac, timingSafeEqual } from 'node:crypto';
import type {
  AdapterContext, Attachment, ConfigField, ConnectedAccount, InboundMessage, MessageKind, MessagingProvider, OAuthProvider, RawWebhookInput, SeenEvent, SendInput,
} from '../types';
import { MessengerMessaging, META_GRAPH_VERSION_FIELD, META_WEBHOOK_TOKEN_FIELD, metaGraph, metaGraphVersion, metaUserPages, metaWebhookTimestamp, readJsonBody, subscribeMetaPage, verifyMetaSignature } from './messaging';

const safeEq = (a: string, b: string) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };

// ===================== Instagram =====================

const IG_KIND: Record<string, MessageKind> = { image: 'image', video: 'video', audio: 'audio', file: 'file', ig_reel: 'video', reel: 'video', share: 'file', story_mention: 'image' };

/**
 * Instagram Direct qua Messenger Platform: tài khoản Instagram chuyên nghiệp liên kết với Fanpage, kết nối bằng Facebook Login
 * (cùng ứng dụng Meta với Messenger được). Gửi bằng token Fanpage; cửa sổ 24 giờ, nhân viên tới 7 ngày bằng thẻ HUMAN_AGENT.
 */
export class InstagramMessaging implements MessagingProvider {
  readonly kind = 'messaging' as const;
  readonly channel = 'instagram' as const;
  readonly id = 'instagram';
  readonly displayName = 'Instagram';
  readonly configFields: ConfigField[] = [
    { key: 'appId', label: 'App ID (ứng dụng Meta, dùng chung với Messenger được)', required: true },
    { key: 'appSecret', label: 'App Secret', secret: true, required: true },
    META_WEBHOOK_TOKEN_FIELD,
    META_GRAPH_VERSION_FIELD,
  ];
  /** Gửi tin và kiểm chữ ký giống hệt Messenger (Send API của Meta, token Fanpage) */
  private readonly meta = new MessengerMessaging();

  send(ctx: AdapterContext, p: SendInput) { return this.meta.send(ctx, p); }
  verifyWebhook(ctx: AdapterContext, req: RawWebhookInput) { return verifyMetaSignature(ctx, req); }

  private events(req: RawWebhookInput) {
    type Event = {
      sender?: { id: string }; recipient?: { id: string }; timestamp?: number; is_self?: boolean;
      message?: { mid: string; text?: string; is_echo?: boolean; is_self?: boolean; is_deleted?: boolean; is_unsupported?: boolean; attachments?: { type: string; payload?: { url?: string } }[] };
      read?: { mid?: string };
    };
    const b = req.body as { object?: string; entry?: {
      id?: string; messaging?: Event[]; changes?: { field: string; value?: Event }[];
    }[] };
    if (b?.object !== 'instagram') return [];
    return (b.entry ?? []).flatMap((entry) => {
      const changes = (entry.changes ?? []).flatMap((change) =>
        change.value && (change.field === 'messages' || change.field === 'messaging_seen') ? [change.value] : []);
      return [...(entry.messaging ?? []), ...changes].map((event) => ({
        ...event, accountExternalId: entry.id ?? event.recipient?.id, at: metaWebhookTimestamp(event.timestamp),
      }));
    });
  }

  parseWebhook(req: RawWebhookInput): InboundMessage[] {
    const out: InboundMessage[] = [];
    for (const { message, sender, accountExternalId, at, is_self } of this.events(req)) {
      if (!at || !sender?.id || sender.id === accountExternalId || is_self || !message?.mid || message.is_echo || message.is_self || message.is_deleted) continue;
      const attachments: Attachment[] = (message.attachments ?? []).map((a) => ({ type: IG_KIND[a.type] ?? 'file', url: a.payload?.url }));
      const text = message.text ?? (message.is_unsupported ? '[Tin Instagram chưa hỗ trợ hiển thị]' : '');
      if (!text && !attachments.length) continue;
      out.push({
        externalUserId: sender.id, accountExternalId, externalMessageId: message.mid, text,
        kind: attachments[0]?.type ?? 'text', attachments, at,
      });
    }
    return out;
  }

  /** Instagram báo đã xem theo mã tin (read.mid). */
  parseSeen(req: RawWebhookInput): SeenEvent[] {
    return this.events(req).flatMap(({ sender, read, accountExternalId, at }) => (
      at && sender?.id && sender.id !== accountExternalId && read?.mid
        ? [{ externalUserId: sender.id, accountExternalId, externalMessageIds: [read.mid], at }]
        : []
    ));
  }

  readonly oauth: OAuthProvider = {
    authorizeUrl: (ctx, p) => {
      const q = new URLSearchParams({
        client_id: String(ctx.settings.appId ?? ''), redirect_uri: p.redirectUri, state: p.state, response_type: 'code',
        scope: 'instagram_basic,instagram_manage_messages,pages_show_list,pages_manage_metadata,pages_read_engagement,pages_messaging',
      });
      return `https://www.facebook.com/${metaGraphVersion(ctx)}/dialog/oauth?${q}`;
    },
    exchange: async (ctx, p) => {
      const pages = await metaUserPages(ctx, p, 'id,name,access_token,instagram_business_account{id,username,profile_picture_url}');
      const out: ConnectedAccount[] = [];
      for (const pg of pages) {
        const ig = pg.instagram_business_account;
        if (!ig) continue;
        // Tin Instagram đi qua Fanpage liên kết: cài ứng dụng cho trang để nhận webhook
        await subscribeMetaPage(ctx, pg, 'messages,message_reads');
        out.push({ externalId: ig.id, name: ig.username ? `@${ig.username}` : `Instagram ${pg.name}`, avatarUrl: ig.profile_picture_url, secrets: { pageAccessToken: pg.access_token, pageId: pg.id } });
      }
      if (!out.length) throw new Error('Không có tài khoản Instagram chuyên nghiệp nào liên kết với Fanpage được cấp quyền');
      return out;
    },
  };
}

// ===================== WhatsApp Business (Cloud API) =====================

const WA_KIND: Record<string, MessageKind> = { image: 'image', sticker: 'sticker', document: 'file', audio: 'audio', voice: 'audio', video: 'video', location: 'location' };

/**
 * WhatsApp Business qua Cloud API của Meta. Chủ cửa hàng nhập token truy cập (System User) và mã số điện thoại ở trang Tích hợp,
 * khai báo địa chỉ webhook trong ứng dụng Meta. Chỉ trả lời được trong 24 giờ kể từ tin cuối của khách; ngoài 24 giờ phải dùng mẫu tin đã duyệt.
 */
export class WhatsAppMessaging implements MessagingProvider {
  readonly kind = 'messaging' as const;
  readonly channel = 'whatsapp' as const;
  readonly id = 'whatsapp';
  readonly displayName = 'WhatsApp Business';
  readonly configFields: ConfigField[] = [
    { key: 'phoneNumberId', label: 'Phone number ID (trong WhatsApp Manager)', required: true },
    { key: 'wabaId', label: 'WhatsApp Business Account ID (WABA ID)', required: true },
    { key: 'accessToken', label: 'System User access token (quyền nhắn tin và quản lý WhatsApp)', secret: true, required: true },
    { key: 'appSecret', label: 'App Secret (kiểm chữ ký webhook)', secret: true, required: true },
    META_WEBHOOK_TOKEN_FIELD,
    META_GRAPH_VERSION_FIELD,
  ];

  private async call<T>(ctx: AdapterContext, path: string, init?: { method: string; body?: unknown }) {
    const token = ctx.secrets.accessToken;
    if (!token) throw new Error('Thiếu WhatsApp access token');
    const res = await (ctx.fetch ?? fetch)(metaGraph(ctx, path), {
      method: init?.method ?? 'GET', signal: AbortSignal.timeout(15_000),
      headers: { authorization: `Bearer ${token}`, ...(init?.body ? { 'content-type': 'application/json' } : {}) },
      ...(init?.body ? { body: JSON.stringify(init.body) } : {}),
    });
    const b = await res.json().catch(() => null) as (T & { error?: { code?: number } }) | null;
    if (!res.ok || !b || b.error) throw new Error(`WhatsApp Cloud API từ chối yêu cầu (mã ${b?.error?.code ?? res.status})`);
    return b;
  }

  /** Mã số điện thoại gửi: lưu theo tài khoản kênh khi kết nối, không có thì lấy ở cấu hình chung */
  private phoneId(ctx: AdapterContext) { return ctx.secrets.phoneNumberId || String(ctx.settings.phoneNumberId ?? ''); }

  async connect(ctx: AdapterContext, { webhookUrl }: { webhookUrl: string }): Promise<ConnectedAccount[]> {
    const id = String(ctx.settings.phoneNumberId ?? '').trim();
    const waba = String(ctx.settings.wabaId ?? '').trim();
    if (!/^\d+$/.test(id) || !/^\d+$/.test(waba)) throw new Error('Nhập Phone number ID và WABA ID hợp lệ');
    if (!ctx.secrets.verifyToken || !ctx.secrets.appSecret) throw new Error('Nhập Webhook Verify Token và App Secret trước khi kết nối WhatsApp');

    type Phone = { id: string; display_phone_number?: string; verified_name?: string };
    let info: Phone | undefined;
    let after: string | undefined;
    do {
      const query = new URLSearchParams({ fields: 'id,display_phone_number,verified_name', ...(after ? { after } : {}) });
      const page = await this.call<{ data?: Phone[]; paging?: { next?: string; cursors?: { after?: string } } }>(ctx, `/${waba}/phone_numbers?${query}`);
      info = page.data?.find((phone) => phone.id === id);
      const next = page.paging?.next ? page.paging.cursors?.after : undefined;
      if (info || !next || next === after) break;
      after = next;
    } while (after);
    if (!info) throw new Error('Phone number ID không thuộc WhatsApp Business Account đã nhập');

    const sub = await this.call<{ success?: boolean }>(ctx, `/${waba}/subscribed_apps`, {
      method: 'POST', body: { override_callback_uri: webhookUrl, verify_token: ctx.secrets.verifyToken },
    });
    if (sub.success !== true) throw new Error('WhatsApp chưa xác nhận đăng ký webhook cho WABA');
    const name = [info.verified_name, info.display_phone_number].filter(Boolean).join(' · ') || `WhatsApp ${id}`;
    return [{ externalId: id, name, secrets: { phoneNumberId: id } }];
  }

  async completeSignup(ctx: AdapterContext, input: { code: string; phoneId: string; wabaId: string; pin: string }) {
    const query = new URLSearchParams({ client_id: String(ctx.settings.appId), client_secret: ctx.secrets.appSecret ?? '', code: input.code });
    const res = await (ctx.fetch ?? fetch)(metaGraph(ctx, `/oauth/access_token?${query}`), { signal: AbortSignal.timeout(15_000) });
    const credentials = await res.json().catch(() => null) as { access_token?: string; error?: { code?: number }; expires_in?: number } | null;
    if (!res.ok || !credentials?.access_token || credentials.error) throw new Error('Meta không cấp quyền WhatsApp. Vui lòng bắt đầu kết nối lại.');
    const scoped = { ...ctx, secrets: { ...ctx.secrets, accessToken: credentials.access_token } };
    type Phone = { id: string; status?: string; display_phone_number?: string; verified_name?: string };
    let info: Phone | undefined;
    let after: string | undefined;
    do {
      const query = new URLSearchParams({ fields: 'id,status,display_phone_number,verified_name', ...(after ? { after } : {}) });
      const page = await this.call<{ data?: Phone[]; paging?: { next?: string; cursors?: { after?: string } } }>(scoped, `/${input.wabaId}/phone_numbers?${query}`);
      info = page.data?.find((phone) => phone.id === input.phoneId);
      const next = page.paging?.next ? page.paging.cursors?.after : undefined;
      if (info || !next || next === after) break;
      after = next;
    } while (after);
    if (!info) throw new Error('Meta không trả số điện thoại được cấp quyền trong tài khoản WhatsApp Business');
    const subscription = await this.call<{ success?: boolean }>(scoped, `/${input.wabaId}/subscribed_apps`, { method: 'POST' });
    if (subscription.success !== true) throw new Error('Meta chưa xác nhận đăng ký webhook WhatsApp');
    if (info.status !== 'CONNECTED') {
      const registration = await this.call<{ success?: boolean }>(scoped, `/${input.phoneId}/register`, {
        method: 'POST', body: { messaging_product: 'whatsapp', pin: input.pin },
      });
      if (registration.success !== true) throw new Error('Meta chưa hoàn tất đăng ký số WhatsApp');
    }
    const name = [info.verified_name, info.display_phone_number].filter(Boolean).join(' · ') || `WhatsApp ${info.id}`;
    return { name, secrets: { accessToken: credentials.access_token, phoneNumberId: info.id, wabaId: input.wabaId },
      expiresAt: credentials.expires_in ? new Date(Date.now() + credentials.expires_in * 1000).toISOString() : null };
  }

  async check(ctx: AdapterContext) {
    const id = this.phoneId(ctx).trim();
    if (!id) throw new Error('Chưa nhập Phone number ID');
    const info = await this.call<{ display_phone_number?: string; verified_name?: string }>(ctx, `/${encodeURIComponent(id)}?fields=display_phone_number,verified_name`);
    return `Kết nối tốt: số ${info.display_phone_number ?? id}${info.verified_name ? ` (${info.verified_name})` : ''}`;
  }

  /** Lấy URL tạm theo mã media rồi tải bằng token (URL chỉ sống vài phút) */
  async downloadMedia(ctx: AdapterContext, mediaId: string) {
    const meta = await this.call<{ url?: string; mime_type?: string }>(ctx, `/${encodeURIComponent(mediaId)}`);
    if (!meta.url) throw new Error('WhatsApp không trả link tệp');
    const f = ctx.fetch ?? fetch;
    const res = await f(meta.url, { headers: { authorization: `Bearer ${ctx.secrets.accessToken ?? ''}` } });
    if (!res.ok) throw new Error(`WhatsApp tải tệp lỗi ${res.status}`);
    return { data: Buffer.from(await res.arrayBuffer()), mime: meta.mime_type };
  }

  async send(ctx: AdapterContext, p: SendInput) {
    const phoneId = this.phoneId(ctx);
    if (!/^\d+$/.test(phoneId)) throw new Error('Thiếu Phone number ID của tài khoản WhatsApp');
    const path = `/${phoneId}/messages`;
    const base = { messaging_product: 'whatsapp', recipient_type: 'individual', to: p.to };
    let id = '';
    // Mỗi tệp là một tin; chú thích đi kèm ảnh đầu tiên nếu chỉ có một ảnh
    const files = (p.attachments ?? []).filter((a) => a.url);
    const captionOnImage = files.length === 1 && files[0]!.type === 'image' && !!p.text && p.text.length <= 1024;
    const send = async (body: object) => {
      const result = await this.call<{ messages?: { id: string }[] }>(ctx, path, { method: 'POST', body: { ...base, ...body } });
      const messageId = result.messages?.[0]?.id;
      if (!messageId) throw new Error('WhatsApp không trả mã tin nhắn');
      return messageId;
    };
    for (const a of files) {
      const body = a.type === 'image'
        ? { type: 'image', image: { link: a.url, ...(captionOnImage ? { caption: p.text } : {}) } }
        : a.type === 'video' ? { type: 'video', video: { link: a.url } }
        : a.type === 'audio' ? { type: 'audio', audio: { link: a.url } }
        : { type: 'document', document: { link: a.url, filename: a.name ?? 'tep' } };
      id = await send(body);
    }
    if (p.text && !captionOnImage) {
      id = await send({ type: 'text', text: { body: p.text, preview_url: false } });
    }
    if (!id) throw new Error('Tin WhatsApp không có nội dung gửi được');
    return { externalMessageId: id };
  }

  verifyWebhook(ctx: AdapterContext, req: RawWebhookInput) { return verifyMetaSignature(ctx, req); }

  private values(req: RawWebhookInput) {
    type Value = {
      metadata?: { phone_number_id?: string };
      contacts?: { wa_id: string; profile?: { name?: string } }[];
      messages?: {
        from: string; id: string; timestamp?: string; type: string; text?: { body?: string };
        image?: { id?: string; caption?: string; mime_type?: string }; video?: { id?: string; caption?: string; mime_type?: string }; document?: { id?: string; caption?: string; filename?: string; mime_type?: string };
        audio?: { id?: string; mime_type?: string }; voice?: { id?: string; mime_type?: string }; sticker?: { id?: string; mime_type?: string };
        location?: { latitude: number; longitude: number; name?: string }; button?: { text?: string };
        interactive?: { button_reply?: { title?: string }; list_reply?: { title?: string } };
      }[];
      statuses?: { id: string; status: string; timestamp?: string; recipient_id: string }[];
    };
    const b = req.body as { object?: string; entry?: { changes?: { field?: string; value?: Value }[] }[] };
    if (b?.object !== 'whatsapp_business_account') return [];
    return (b.entry ?? []).flatMap((e) => (e.changes ?? []).filter((c) => c.field === 'messages' && c.value).map((c) => c.value!));
  }

  parseWebhook(req: RawWebhookInput): InboundMessage[] {
    const out: InboundMessage[] = [];
    for (const v of this.values(req)) {
      for (const m of v.messages ?? []) {
        const at = metaWebhookTimestamp(m.timestamp, 1000);
        if (!at || !m.from || !m.id || !m.type) continue;
        if (m.type === 'reaction' || m.type === 'system' || m.type === 'unsupported') continue;
        const name = v.contacts?.find((c) => c.wa_id === m.from)?.profile?.name;
        const kind = WA_KIND[m.type];
        // Ảnh, tệp của WhatsApp chỉ tải được bằng token: giữ mã media để worker tải về kho tệp CRM (M12c)
        const media = (m as Record<string, unknown>)[m.type] as { id?: string; mime_type?: string } | undefined;
        const attachments: Attachment[] = kind
          ? [kind === 'location' && m.location
            ? { type: 'location', lat: m.location.latitude, lng: m.location.longitude, name: m.location.name }
            : { type: kind, name: m.document?.filename, mime: media?.mime_type, ...(media?.id ? { mediaId: media.id } : {}) }]
          : [];
        const text = m.text?.body ?? m.image?.caption ?? m.video?.caption ?? m.document?.caption ?? m.button?.text
          ?? m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title ?? '';
        if (!text && !attachments.length) continue;
        out.push({
          externalUserId: m.from, accountExternalId: v.metadata?.phone_number_id, externalMessageId: m.id, text, displayName: name,
          kind: attachments[0]?.type ?? 'text', attachments, at, phone: /^\d{8,15}$/.test(m.from) ? `+${m.from}` : undefined,
        });
      }
    }
    return out;
  }

  parseSeen(req: RawWebhookInput): SeenEvent[] {
    return this.values(req).flatMap((v) => (v.statuses ?? []).flatMap((s) => {
      const at = metaWebhookTimestamp(s.timestamp, 1000);
      return s.status === 'read' && at && s.id && s.recipient_id
        ? [{ externalUserId: s.recipient_id, accountExternalId: v.metadata?.phone_number_id, externalMessageIds: [s.id], at }]
        : [];
    }));
  }
}

// ===================== Telegram =====================

/** Khóa bí mật Telegram gửi kèm mỗi webhook (X-Telegram-Bot-Api-Secret-Token): suy ra từ mã bot, không cần lưu thêm. */
export const telegramWebhookSecret = (botToken: string) => createHmac('sha256', botToken).update('crm-telegram-webhook').digest('hex');
const isoFromSeconds = (s?: string | number) => (s ? new Date(Number(s) * 1000).toISOString() : new Date().toISOString());
const botIdOf = (botToken?: string) => (botToken ?? '').split(':')[0] ?? '';

/**
 * Telegram Bot: chủ cửa hàng tạo bot với @BotFather, dán mã bot ở trang Tích hợp, bấm kết nối là CRM tự đăng ký webhook.
 * Không giới hạn thời gian trả lời. Chỉ nhận chat riêng với bot (bỏ nhóm, kênh).
 */
export class TelegramMessaging implements MessagingProvider {
  readonly kind = 'messaging' as const;
  readonly channel = 'telegram' as const;
  readonly id = 'telegram';
  readonly displayName = 'Telegram Bot';
  readonly configFields: ConfigField[] = [
    { key: 'botToken', label: 'Mã bot (từ @BotFather, dạng 123456:ABC...)', secret: true, required: true },
  ];

  private async call<T>(ctx: AdapterContext, method: string, body?: Record<string, unknown>) {
    const f = ctx.fetch ?? fetch;
    const base = String(ctx.settings.apiBase ?? 'https://api.telegram.org').replace(/\/$/, '');
    const res = await f(`${base}/bot${ctx.secrets.botToken ?? ''}/${method}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}),
    });
    const b = await readJsonBody<{ ok: boolean; result?: T; description?: string; error_code?: number }>(res);
    if (!b.ok) throw new Error(`Telegram lỗi ${b.error_code ?? res.status}: ${b.description ?? ''}`.trim());
    return b.result as T;
  }

  async connect(ctx: AdapterContext, p: { webhookUrl: string }): Promise<ConnectedAccount[]> {
    if (!ctx.secrets.botToken) throw new Error('Nhập mã bot Telegram ở trang Tích hợp');
    const me = await this.call<{ id: number; username?: string; first_name?: string }>(ctx, 'getMe');
    await this.call(ctx, 'setWebhook', {
      url: p.webhookUrl, secret_token: telegramWebhookSecret(ctx.secrets.botToken), allowed_updates: ['message'], drop_pending_updates: false,
    });
    return [{ externalId: String(me.id), name: me.username ? `@${me.username}` : me.first_name ?? `Bot ${me.id}`, secrets: {} }];
  }

  async check(ctx: AdapterContext) {
    if (!ctx.secrets.botToken) throw new Error('Chưa nhập mã bot Telegram');
    let me: { id: number; username?: string };
    try { me = await this.call<{ id: number; username?: string }>(ctx, 'getMe'); }
    catch (e) { throw new Error(/401|Unauthorized|404/.test(String(e)) ? 'Mã bot Telegram sai hoặc đã bị thu hồi (tạo lại ở @BotFather)' : String(e instanceof Error ? e.message : e)); }
    const hook = await this.call<{ url?: string; pending_update_count?: number; last_error_message?: string }>(ctx, 'getWebhookInfo');
    if (!hook.url) return `Bot @${me.username ?? me.id} hoạt động nhưng chưa đăng ký webhook: bấm Kết nối lại`;
    return `Kết nối tốt: bot @${me.username ?? me.id}${hook.last_error_message ? `; Telegram báo lỗi gửi webhook gần đây: ${hook.last_error_message}` : ''}`;
  }

  /** getFile lấy đường dẫn rồi tải (bot chỉ tải được tệp tới 20 MB) */
  async downloadMedia(ctx: AdapterContext, mediaId: string) {
    const file = await this.call<{ file_path?: string; file_size?: number }>(ctx, 'getFile', { file_id: mediaId });
    if (!file.file_path) throw new Error('Telegram không trả đường dẫn tệp (tệp quá 20 MB?)');
    const base = String(ctx.settings.apiBase ?? 'https://api.telegram.org').replace(/\/$/, '');
    const res = await (ctx.fetch ?? fetch)(`${base}/file/bot${ctx.secrets.botToken ?? ''}/${file.file_path}`);
    if (!res.ok) throw new Error(`Telegram tải tệp lỗi ${res.status}`);
    return { data: Buffer.from(await res.arrayBuffer()), fileName: file.file_path.split('/').pop() };
  }

  async send(ctx: AdapterContext, p: SendInput) {
    let id = '';
    const files = (p.attachments ?? []).filter((a) => a.url);
    const captionOnImage = files.length === 1 && files[0]!.type === 'image' && !!p.text && p.text.length <= 1024;
    for (const a of files) {
      const r = a.type === 'image'
        ? await this.call<{ message_id: number }>(ctx, 'sendPhoto', { chat_id: p.to, photo: a.url, ...(captionOnImage ? { caption: p.text } : {}) })
        : await this.call<{ message_id: number }>(ctx, 'sendDocument', { chat_id: p.to, document: a.url });
      id = String(r.message_id);
    }
    if (p.text && !captionOnImage) id = String((await this.call<{ message_id: number }>(ctx, 'sendMessage', { chat_id: p.to, text: p.text })).message_id);
    return { externalMessageId: id };
  }

  verifyWebhook(ctx: AdapterContext, req: RawWebhookInput) {
    const got = req.headers['x-telegram-bot-api-secret-token'];
    return !!got && !!ctx.secrets.botToken && safeEq(got, telegramWebhookSecret(ctx.secrets.botToken));
  }

  parseWebhook(req: RawWebhookInput, ctx?: AdapterContext): InboundMessage[] {
    type TgMsg = {
      message_id: number; date: number; chat: { id: number; type: string }; from?: { id: number; first_name?: string; last_name?: string; username?: string; is_bot?: boolean };
      text?: string; caption?: string; photo?: { file_id: string; width?: number }[]; document?: { file_id?: string; file_name?: string; mime_type?: string }; sticker?: { emoji?: string };
      voice?: { file_id?: string; mime_type?: string }; audio?: { file_id?: string; file_name?: string; mime_type?: string }; video?: { file_id?: string; mime_type?: string };
      location?: { latitude: number; longitude: number };
    };
    const m = (req.body as { message?: TgMsg })?.message;
    if (!m || m.chat.type !== 'private' || !m.from || m.from.is_bot) return [];
    const botId = botIdOf(ctx?.secrets.botToken);
    // Telegram gửi file_id (không có link): giữ lại để worker tải về kho tệp CRM (M12c). Ảnh lấy bản lớn nhất.
    const fid = (id?: string) => (id ? { mediaId: id } : {});
    const attachments: Attachment[] = m.photo ? [{ type: 'image', mime: 'image/jpeg', ...fid(m.photo[m.photo.length - 1]?.file_id) }]
      : m.document ? [{ type: 'file', name: m.document.file_name, mime: m.document.mime_type, ...fid(m.document.file_id) }]
      : m.sticker ? [{ type: 'sticker' }]
      : m.voice || m.audio ? [{ type: 'audio', name: m.audio?.file_name, mime: (m.audio ?? m.voice)?.mime_type, ...fid((m.audio ?? m.voice)?.file_id) }]
      : m.video ? [{ type: 'video', mime: m.video.mime_type, ...fid(m.video.file_id) }]
      : m.location ? [{ type: 'location', lat: m.location.latitude, lng: m.location.longitude }] : [];
    const text = m.text ?? m.caption ?? (m.sticker?.emoji ?? '');
    if (!text && !attachments.length) return [];
    const name = [m.from.first_name, m.from.last_name].filter(Boolean).join(' ') || (m.from.username ? `@${m.from.username}` : undefined);
    return [{
      externalUserId: String(m.chat.id), accountExternalId: botId || undefined, externalMessageId: `tg-${botId}-${m.chat.id}-${m.message_id}`, text, displayName: name,
      kind: attachments[0]?.type ?? 'text', attachments, at: isoFromSeconds(m.date),
    }];
  }
}
