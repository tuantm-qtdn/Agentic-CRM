import { createHmac, timingSafeEqual } from 'node:crypto';
import type {
  AdapterContext, Attachment, ConfigField, ConnectedAccount, InboundMessage, MessageKind, MessagingProvider, OAuthProvider, RawWebhookInput, SeenEvent, SendInput,
} from '../types';
import { MessengerMessaging, metaGraph, metaUserPages, readJsonBody, verifyMetaSignature } from './messaging';

const safeEq = (a: string, b: string) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };
const isoFromSeconds = (s?: string | number) => (s ? new Date(Number(s) * 1000).toISOString() : new Date().toISOString());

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
  ];
  /** Gửi tin và kiểm chữ ký giống hệt Messenger (Send API của Meta, token Fanpage) */
  private readonly meta = new MessengerMessaging();

  send(ctx: AdapterContext, p: SendInput) { return this.meta.send(ctx, p); }
  verifyWebhook(ctx: AdapterContext, req: RawWebhookInput) { return verifyMetaSignature(ctx, req); }

  parseWebhook(req: RawWebhookInput): InboundMessage[] {
    type IgMsg = {
      sender: { id: string }; recipient?: { id: string }; timestamp: number;
      message?: { mid: string; text?: string; is_echo?: boolean; is_deleted?: boolean; is_unsupported?: boolean; attachments?: { type: string; payload?: { url?: string } }[] };
    };
    const b = req.body as { object?: string; entry?: { id?: string; messaging?: IgMsg[] }[] };
    if (b?.object !== 'instagram') return [];
    const out: InboundMessage[] = [];
    for (const e of b.entry ?? []) {
      for (const m of e.messaging ?? []) {
        const msg = m.message;
        if (!msg || msg.is_echo || msg.is_deleted) continue;
        const attachments: Attachment[] = (msg.attachments ?? []).map((a) => ({ type: IG_KIND[a.type] ?? 'file', url: a.payload?.url }));
        const text = msg.text ?? (msg.is_unsupported ? '[Tin Instagram chưa hỗ trợ hiển thị]' : '');
        if (!text && !attachments.length) continue;
        out.push({
          externalUserId: m.sender.id, accountExternalId: m.recipient?.id ?? e.id, externalMessageId: msg.mid, text,
          kind: attachments[0]?.type ?? 'text', attachments, at: new Date(m.timestamp).toISOString(),
        });
      }
    }
    return out;
  }

  /** Instagram báo đã xem theo mã tin (read.mid). */
  parseSeen(req: RawWebhookInput): SeenEvent[] {
    const b = req.body as { object?: string; entry?: { id?: string; messaging?: { sender: { id: string }; recipient?: { id: string }; timestamp?: number; read?: { mid?: string } }[] }[] };
    if (b?.object !== 'instagram') return [];
    const out: SeenEvent[] = [];
    for (const e of b.entry ?? []) for (const m of e.messaging ?? []) {
      if (m.read?.mid) out.push({ externalUserId: m.sender.id, accountExternalId: m.recipient?.id ?? e.id, externalMessageIds: [m.read.mid], at: new Date(m.timestamp ?? Date.now()).toISOString() });
    }
    return out;
  }

  readonly oauth: OAuthProvider = {
    authorizeUrl: (ctx, p) => {
      const q = new URLSearchParams({
        client_id: String(ctx.settings.appId ?? ''), redirect_uri: p.redirectUri, state: p.state, response_type: 'code',
        scope: 'instagram_basic,instagram_manage_messages,pages_show_list,pages_manage_metadata,pages_read_engagement',
      });
      return `https://www.facebook.com/${String(ctx.settings.graphVersion ?? 'v23.0')}/dialog/oauth?${q}`;
    },
    exchange: async (ctx, p) => {
      const f = ctx.fetch ?? fetch;
      const pages = await metaUserPages(ctx, p, 'id,name,access_token,instagram_business_account{id,username,profile_picture_url}');
      const out: ConnectedAccount[] = [];
      for (const pg of pages) {
        const ig = pg.instagram_business_account;
        if (!ig) continue;
        // Tin Instagram đi qua Fanpage liên kết: cài ứng dụng cho trang để nhận webhook
        const res = await f(metaGraph(ctx, `/${pg.id}/subscribed_apps?${new URLSearchParams({ subscribed_fields: 'messages', access_token: pg.access_token })}`), { method: 'POST' });
        if (!res.ok) throw new Error(`Không đăng ký được webhook cho trang ${pg.name}`);
        out.push({ externalId: ig.id, name: ig.username ? `@${ig.username}` : `Instagram ${pg.name}`, avatarUrl: ig.profile_picture_url, secrets: { pageAccessToken: pg.access_token } });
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
    { key: 'wabaId', label: 'WhatsApp Business Account ID (để tự đăng ký webhook)' },
    { key: 'accessToken', label: 'Token truy cập (System User, quyền whatsapp_business_messaging)', secret: true, required: true },
    { key: 'appSecret', label: 'App Secret (kiểm chữ ký webhook)', secret: true, required: true },
  ];

  private async call<T>(ctx: AdapterContext, path: string, init?: { method: string; body?: unknown }) {
    const f = ctx.fetch ?? fetch;
    const res = await f(metaGraph(ctx, path), {
      method: init?.method ?? 'GET',
      headers: { authorization: `Bearer ${ctx.secrets.accessToken ?? ''}`, ...(init?.body ? { 'content-type': 'application/json' } : {}) },
      ...(init?.body ? { body: JSON.stringify(init.body) } : {}),
    });
    const b = await readJsonBody<T & { error?: { message: string; code?: number } }>(res);
    if (!res.ok || b.error) throw new Error(`WhatsApp lỗi ${b.error?.code ?? res.status}: ${b.error?.message ?? ''}`.trim());
    return b;
  }

  /** Mã số điện thoại gửi: lưu theo tài khoản kênh khi kết nối, không có thì lấy ở cấu hình chung */
  private phoneId(ctx: AdapterContext) { return ctx.secrets.phoneNumberId || String(ctx.settings.phoneNumberId ?? ''); }

  async connect(ctx: AdapterContext): Promise<ConnectedAccount[]> {
    const id = String(ctx.settings.phoneNumberId ?? '').trim();
    if (!id) throw new Error('Nhập Phone number ID ở trang Tích hợp');
    const info = await this.call<{ id: string; display_phone_number?: string; verified_name?: string }>(ctx, `/${encodeURIComponent(id)}?fields=display_phone_number,verified_name`);
    const waba = String(ctx.settings.wabaId ?? '').trim();
    if (waba) await this.call(ctx, `/${encodeURIComponent(waba)}/subscribed_apps`, { method: 'POST' });
    const name = [info.verified_name, info.display_phone_number].filter(Boolean).join(' · ') || `WhatsApp ${id}`;
    return [{ externalId: info.id ?? id, name, secrets: { phoneNumberId: info.id ?? id } }];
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
    const path = `/${encodeURIComponent(this.phoneId(ctx))}/messages`;
    const base = { messaging_product: 'whatsapp', recipient_type: 'individual', to: p.to };
    let id = '';
    // Mỗi tệp là một tin; chú thích đi kèm ảnh đầu tiên nếu chỉ có một ảnh
    const files = (p.attachments ?? []).filter((a) => a.url);
    const captionOnImage = files.length === 1 && files[0]!.type === 'image' && !!p.text;
    for (const a of files) {
      const body = a.type === 'image'
        ? { type: 'image', image: { link: a.url, ...(captionOnImage ? { caption: p.text } : {}) } }
        : a.type === 'video' ? { type: 'video', video: { link: a.url } }
        : a.type === 'audio' ? { type: 'audio', audio: { link: a.url } }
        : { type: 'document', document: { link: a.url, filename: a.name ?? 'tep' } };
      const r = await this.call<{ messages?: { id: string }[] }>(ctx, path, { method: 'POST', body: { ...base, ...body } });
      id = r.messages?.[0]?.id ?? id;
    }
    if (p.text && !captionOnImage) {
      const r = await this.call<{ messages?: { id: string }[] }>(ctx, path, { method: 'POST', body: { ...base, type: 'text', text: { body: p.text, preview_url: false } } });
      id = r.messages?.[0]?.id ?? id;
    }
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
          kind: attachments[0]?.type ?? 'text', attachments, at: isoFromSeconds(m.timestamp), phone: `+${m.from}`,
        });
      }
    }
    return out;
  }

  parseSeen(req: RawWebhookInput): SeenEvent[] {
    return this.values(req).flatMap((v) => (v.statuses ?? []).filter((s) => s.status === 'read').map((s) => ({
      externalUserId: s.recipient_id, accountExternalId: v.metadata?.phone_number_id, externalMessageIds: [s.id], at: isoFromSeconds(s.timestamp),
    })));
  }
}

// ===================== Telegram =====================

/** Khóa bí mật Telegram gửi kèm mỗi webhook (X-Telegram-Bot-Api-Secret-Token): suy ra từ mã bot, không cần lưu thêm. */
export const telegramWebhookSecret = (botToken: string) => createHmac('sha256', botToken).update('crm-telegram-webhook').digest('hex');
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
