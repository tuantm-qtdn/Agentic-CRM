import { ZALO_PLATFORM_ADAPTER } from '../zalo-platform';
import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import type {
  AdapterContext, Attachment, ConfigField, ConnectedAccount, InboundMessage, MessageKind, MessagingProvider, OAuthProvider, RawWebhookInput, SeenEvent, SendInput,
} from '../types';

/** Zalo OA: tin tư vấn trong 7 ngày kể từ lần khách tương tác cuối (48 giờ đầu miễn phí). Cửa sổ theo kênh nằm ở `sendWindow` của domain. */
export const ZALO_OPENAPI_WINDOW_DAYS = 7;
export const ZALO_FREE_WINDOW_HOURS = 48;

export function canSendZaloConsultation(lastUserInteraction: Date, now = new Date()): { allowed: boolean; free: boolean } {
  const hours = (now.getTime() - lastUserInteraction.getTime()) / 3600_000;
  return { allowed: hours <= ZALO_OPENAPI_WINDOW_DAYS * 24, free: hours <= ZALO_FREE_WINDOW_HOURS };
}

/** PKCE: code_challenge = base64url(SHA-256(code_verifier)) */
export const pkceChallenge = (verifier: string) => createHash('sha256').update(verifier).digest('base64url');

const safeEq = (a: string, b: string) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };

async function readJson<T>(res: Response): Promise<T> {
  const text = await res.text();
  try { return JSON.parse(text) as T; } catch { throw new Error(`Phản hồi không phải JSON (${res.status}): ${text.slice(0, 200)}`); }
}

// ===================== Zalo OA =====================

const ZALO_KIND: Record<string, MessageKind> = { image: 'image', gif: 'image', file: 'file', sticker: 'sticker', location: 'location', video: 'video', audio: 'audio', voice: 'audio' };

/** Chữ ký webhook Zalo OA: X-ZEvent-Signature = "mac=" + SHA-256(appId + body + timestamp + OA secret key). */
export function zaloSignature(appId: string, rawBody: string, timestamp: string, oaSecretKey: string) {
  return createHash('sha256').update(appId + rawBody + timestamp + oaSecretKey).digest('hex');
}

/**
 * Zalo OA qua Official Account API: kết nối bằng OAuth v4 (PKCE), gửi tin tư vấn, nhận tin chữ, ảnh, tệp, sticker, vị trí.
 * Ứng dụng Zalo (App ID, App Secret, OA Secret Key) do cửa hàng tạo ở developers.zalo.me và nhập trong trang Tích hợp.
 * Đường dẫn API lấy từ settings được (oauthBase, apiBase) để chạy với môi trường thử hoặc khi Zalo đổi phiên bản.
 */
export class ZaloOaMessaging implements MessagingProvider {
  readonly kind = 'messaging' as const;
  readonly channel = 'zalo' as const;
  constructor(readonly id: string = 'zalo-oa') {}
  readonly displayName = 'Zalo OA';
  readonly configFields: ConfigField[] = [
    { key: 'appId', label: 'App ID (ứng dụng Zalo)', required: true },
    { key: 'appSecret', label: 'App Secret', secret: true, required: true },
    { key: 'oaSecretKey', label: 'OA Secret Key (dùng kiểm chữ ký webhook)', secret: true, required: true },
  ];

  private api(ctx: AdapterContext, path: string) { return `${String(ctx.settings.apiBase ?? 'https://openapi.zalo.me').replace(/\/$/, '')}${path}`; }
  private oauthUrl(ctx: AdapterContext, path: string) { return `${String(ctx.settings.oauthBase ?? 'https://oauth.zaloapp.com').replace(/\/$/, '')}${path}`; }

  async send(ctx: AdapterContext, p: SendInput) {
    const f = ctx.fetch ?? fetch;
    const image = p.attachments?.find((a) => a.type === 'image' && a.url);
    // Tệp (không phải ảnh) cần tải lên Zalo trước: MVP gửi kèm đường dẫn trong nội dung
    const links = (p.attachments ?? []).filter((a) => a !== image && a.url).map((a) => `${a.name ?? 'Tệp'}: ${a.url}`);
    const text = [p.text, ...links].filter(Boolean).join('\n');
    const message = image
      ? { ...(text ? { text } : {}), attachment: { type: 'template', payload: { template_type: 'media', elements: [{ media_type: 'image', url: image.url }] } } }
      : { text };
    const res = await f(this.api(ctx, String(ctx.settings.sendPath ?? '/v3.0/oa/message/cs')), {
      method: 'POST',
      headers: { 'content-type': 'application/json', access_token: ctx.secrets.accessToken ?? '' },
      body: JSON.stringify({ recipient: { user_id: p.to }, message }),
    });
    const body = await readJson<{ error?: number; message?: string; data?: { message_id?: string } }>(res);
    if (!res.ok || (body.error && body.error !== 0)) throw new Error(`Zalo OA lỗi ${body.error ?? res.status}: ${body.message ?? ''}`.trim());
    return { externalMessageId: body.data?.message_id ?? '' };
  }

  verifyWebhook(ctx: AdapterContext, req: RawWebhookInput): boolean {
    const sig = req.headers['x-zevent-signature'];
    const key = ctx.secrets.oaSecretKey;
    if (!sig || !req.rawBody || !key) return false;
    const b = req.body as { app_id?: string; timestamp?: string | number };
    const appId = String(ctx.settings.appId ?? b?.app_id ?? '');
    return safeEq(sig.replace(/^mac=/, ''), zaloSignature(appId, req.rawBody, String(b?.timestamp ?? ''), key));
  }

  parseWebhook(req: RawWebhookInput): InboundMessage[] {
    const b = req.body as {
      event_name?: string; timestamp?: string; sender?: { id: string }; recipient?: { id: string };
      message?: { msg_id: string; text?: string; attachments?: { type: string; payload?: { url?: string; thumbnail?: string; name?: string; size?: string | number; id?: string; coordinates?: { latitude?: string | number; longitude?: string | number } } }[] };
    };
    // Chỉ tin khách gửi tới OA (bỏ tin OA tự gửi oa_send_*, sự kiện nhóm, ẩn danh)
    if (!b?.event_name?.startsWith('user_send_') || b.event_name.startsWith('user_send_group') || !b.sender || !b.message) return [];
    const attachments: Attachment[] = (b.message.attachments ?? []).map((a) => {
      const type = ZALO_KIND[a.type] ?? 'file';
      const pl = a.payload ?? {};
      return {
        type, url: pl.url, thumbnail: pl.thumbnail, name: pl.name, size: pl.size !== undefined ? Number(pl.size) : undefined,
        ...(type === 'location' && pl.coordinates ? { lat: Number(pl.coordinates.latitude), lng: Number(pl.coordinates.longitude) } : {}),
      };
    }).filter((a) => a.url || a.type === 'location');
    const kind: MessageKind = attachments[0]?.type ?? 'text';
    return [{
      externalUserId: b.sender.id, accountExternalId: b.recipient?.id, externalMessageId: b.message.msg_id, text: b.message.text ?? '', kind, attachments,
      at: b.timestamp ? new Date(Number(b.timestamp)).toISOString() : new Date().toISOString(),
    }];
  }

  parseSeen(req: RawWebhookInput): SeenEvent[] {
    const b = req.body as { event_name?: string; timestamp?: string; sender?: { id: string }; recipient?: { id: string }; message?: { msg_ids?: string[] } };
    if (b?.event_name !== 'user_seen_message' || !b.sender) return [];
    return [{ externalUserId: b.sender.id, accountExternalId: b.recipient?.id, externalMessageIds: b.message?.msg_ids ?? [], at: b.timestamp ? new Date(Number(b.timestamp)).toISOString() : new Date().toISOString() }];
  }

  readonly oauth: OAuthProvider = {
    authorizeUrl: (ctx, p) => {
      const q = new URLSearchParams({ app_id: String(ctx.settings.appId ?? ''), redirect_uri: p.redirectUri, code_challenge: p.codeChallenge, state: p.state });
      return this.oauthUrl(ctx, `/v4/oa/permission?${q}`);
    },
    exchange: async (ctx, p) => {
      const tokens = await this.token(ctx, { code: p.code, grant_type: 'authorization_code', code_verifier: p.codeVerifier });
      const f = ctx.fetch ?? fetch;
      const res = await f(this.api(ctx, '/v2.0/oa/getoa'), { headers: { access_token: tokens.secrets.accessToken! } });
      const info = await readJson<{ error?: number; message?: string; data?: { oa_id?: string; name?: string; avatar?: string } }>(res);
      const verified = res.ok && !info.error ? info.data?.oa_id : undefined;
      const oaId = verified ?? (this.id === ZALO_PLATFORM_ADAPTER ? undefined : p.query.oa_id);
      if (this.id === ZALO_PLATFORM_ADAPTER && verified && p.query.oa_id && String(verified) !== p.query.oa_id) {
        throw new Error('OA trong thông tin cấp quyền không khớp tài khoản đã xác minh');
      }
      if (!oaId) throw new Error(`Không đọc được thông tin OA: ${info.message ?? res.status}`);
      const acc: ConnectedAccount = { externalId: String(oaId), name: info.data?.name ?? `Zalo OA ${oaId}`, avatarUrl: info.data?.avatar, ...tokens };
      return [acc];
    },
    refresh: (ctx, secrets) => this.token(ctx, { refresh_token: secrets.refreshToken ?? '', grant_type: 'refresh_token' }),
  };

  /** Access token sống khoảng 25 giờ; refresh token dùng một lần, mỗi lần làm mới trả cặp mới. */
  private async token(ctx: AdapterContext, form: Record<string, string>) {
    const f = ctx.fetch ?? fetch;
    const res = await f(this.oauthUrl(ctx, '/v4/oa/access_token'), {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', secret_key: ctx.secrets.appSecret ?? '' },
      body: new URLSearchParams({ app_id: String(ctx.settings.appId ?? ''), ...form }).toString(),
    });
    const b = await readJson<{ access_token?: string; refresh_token?: string; expires_in?: string | number; error?: number; error_name?: string; error_description?: string; message?: string }>(res);
    if (!b.access_token) throw new Error(`Zalo không cấp token: ${b.error_description ?? b.error_name ?? b.message ?? res.status}`);
    const expiresIn = Number(b.expires_in ?? 90_000);
    return { secrets: { accessToken: b.access_token, refreshToken: b.refresh_token ?? '' }, expiresAt: new Date(Date.now() + expiresIn * 1000).toISOString() };
  }
}

// ===================== Facebook Messenger =====================

export const META_ADAPTERS = ['facebook', 'instagram', 'whatsapp'] as const;
export type MetaAdapter = (typeof META_ADAPTERS)[number];
export const isMetaAdapter = (id: string): id is MetaAdapter => META_ADAPTERS.some((adapter) => adapter === id);

export function metaAdapterForWebhook(body: unknown): MetaAdapter | undefined {
  const object = (body as { object?: unknown } | null)?.object;
  if (object === 'page') return 'facebook';
  if (object === 'instagram') return 'instagram';
  if (object === 'whatsapp_business_account') return 'whatsapp';
}

export const META_WEBHOOK_TOKEN_FIELD: ConfigField = {
  key: 'verifyToken', label: 'Webhook Verify Token (tự tạo, nhập giống trên Meta)', required: true, secret: true,
};

export function metaGraphVersion(ctx: AdapterContext) {
  const version = String(ctx.settings.graphVersion || 'v23.0');
  if (!/^v\d+\.\d+$/.test(version)) throw new Error('Phiên bản Graph API phải có dạng v23.0');
  return version;
}
export const metaGraph = (ctx: AdapterContext, path: string) => `https://graph.facebook.com/${metaGraphVersion(ctx)}${path}`;
export const META_GRAPH_VERSION_FIELD: ConfigField = { key: 'graphVersion', label: 'Phiên bản Graph API', placeholder: 'v23.0' };

export function metaWebhookTimestamp(value: unknown, unit = 1): string | undefined {
  if (typeof value !== 'string' && typeof value !== 'number') return;
  const ms = Number(value) * unit;
  if (ms > 0 && ms <= 8.64e15) return new Date(ms).toISOString();
}

export async function subscribeMetaPage(ctx: AdapterContext, page: { id: string; name: string; access_token: string }, fields: string) {
  const query = new URLSearchParams({ subscribed_fields: fields });
  const res = await (ctx.fetch ?? fetch)(metaGraph(ctx, `/${encodeURIComponent(page.id)}/subscribed_apps?${query}`), {
    method: 'POST', headers: { authorization: `Bearer ${page.access_token}` }, signal: AbortSignal.timeout(10_000),
  });
  const body = await res.json().catch(() => null) as { success?: boolean; error?: { code?: number } } | null;
  if (!res.ok || body?.success !== true) throw new Error(`Meta không đăng ký được webhook cho trang ${page.name} (mã ${body?.error?.code ?? res.status})`);
}

/** Đăng nhập Facebook: đổi mã lấy token người dùng dài hạn rồi đọc các Fanpage người đó quản lý (token Fanpage không hết hạn). */
export async function metaUserPages(ctx: AdapterContext, p: { code: string; redirectUri: string }, fields: string) {
  const f = ctx.fetch ?? fetch;
  const appId = String(ctx.settings.appId ?? ''), secret = ctx.secrets.appSecret ?? '';
  if (!appId || !secret) throw new Error('Nhập App ID và App Secret của Meta trước khi kết nối');
  const get = async <T>(path: string, token?: string) => {
    const res = await f(metaGraph(ctx, path), {
      ...(token ? { headers: { authorization: `Bearer ${token}` } } : {}), signal: AbortSignal.timeout(10_000),
    });
    const b = await res.json().catch(() => null) as (T & { error?: { code?: number } }) | null;
    if (!res.ok || !b || b.error) throw new Error(`Facebook từ chối cấp quyền hoặc đọc Fanpage (mã ${b?.error?.code ?? res.status})`);
    return b;
  };
  const short = await get<{ access_token: string }>(`/oauth/access_token?${new URLSearchParams({ client_id: appId, client_secret: secret, redirect_uri: p.redirectUri, code: p.code })}`);
  if (!short.access_token) throw new Error('Facebook không trả access token');
  const long = await get<{ access_token: string }>(`/oauth/access_token?${new URLSearchParams({ grant_type: 'fb_exchange_token', client_id: appId, client_secret: secret, fb_exchange_token: short.access_token })}`);
  type Page = { id: string; name: string; access_token: string; picture?: { data?: { url?: string } }; instagram_business_account?: { id: string; username?: string; profile_picture_url?: string } };
  if (!long.access_token) throw new Error('Facebook không trả access token dài hạn');
  const pages: Page[] = [];
  let after: string | undefined;
  do {
    const query = new URLSearchParams({ fields, ...(after ? { after } : {}) });
    const response = await get<{ data?: Page[]; paging?: { next?: string; cursors?: { after?: string } } }>(`/me/accounts?${query}`, long.access_token);
    pages.push(...(response.data ?? []).filter((page) => page.id && page.access_token));
    const next = response.paging?.next ? response.paging.cursors?.after : undefined;
    if (!next || next === after) break;
    after = next;
  } while (after);
  return pages;
}

/** Chữ ký webhook của Meta (Messenger, Instagram, WhatsApp): X-Hub-Signature-256 = sha256=HMAC(appSecret, rawBody). */
export function verifyMetaSignature(ctx: AdapterContext, req: RawWebhookInput) {
  const sig = req.headers['x-hub-signature-256'];
  if (!sig || !req.rawBody || !ctx.secrets.appSecret) return false;
  return safeEq(sig, 'sha256=' + createHmac('sha256', ctx.secrets.appSecret).update(req.rawBody).digest('hex'));
}

export async function readJsonBody<T>(res: Response): Promise<T> { return readJson<T>(res); }

const FB_KIND: Record<string, MessageKind> = { image: 'image', video: 'video', audio: 'audio', file: 'file', location: 'location' };

/** Facebook Messenger qua Graph API: kết nối Fanpage bằng Facebook Login, đăng ký webhook cho trang, gửi qua Send API. */
export class MessengerMessaging implements MessagingProvider {
  readonly kind = 'messaging' as const;
  readonly channel = 'messenger' as const;
  readonly id = 'facebook';
  readonly displayName = 'Facebook Messenger';
  readonly configFields: ConfigField[] = [
    { key: 'appId', label: 'App ID (ứng dụng Meta)', required: true },
    { key: 'appSecret', label: 'App Secret', secret: true, required: true },
    META_WEBHOOK_TOKEN_FIELD,
    META_GRAPH_VERSION_FIELD,
  ];

  private graph(ctx: AdapterContext, path: string) { return metaGraph(ctx, path); }

  async send(ctx: AdapterContext, p: SendInput) {
    const f = ctx.fetch ?? fetch;
    const token = ctx.secrets.pageAccessToken;
    if (!token) throw new Error('Thiếu Page access token, hãy kết nối lại tài khoản Meta');
    const page = ctx.secrets.pageId;
    const path = `/${page ? encodeURIComponent(page) : 'me'}/messages`;
    const tag = p.humanAgent ? { messaging_type: 'MESSAGE_TAG', tag: 'HUMAN_AGENT' } : { messaging_type: 'RESPONSE' };
    const post = async (message: unknown) => {
      const res = await f(this.graph(ctx, path), {
        method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15_000), body: JSON.stringify({ recipient: { id: p.to }, ...tag, message }),
      });
      const body = await res.json().catch(() => null) as { message_id?: string; error?: { code?: number; error_subcode?: number } } | null;
      if (!res.ok || body?.error || !body?.message_id) throw new Error(`Meta Send API từ chối tin nhắn (mã ${body?.error?.code ?? res.status}${body?.error?.error_subcode ? `/${body.error.error_subcode}` : ''})`);
      return body.message_id;
    };
    // Messenger gửi chữ và tệp thành các tin riêng; trả mã của tin cuối
    let id = '';
    for (const a of p.attachments ?? []) {
      if (!a.url) continue;
      id = await post({ attachment: { type: a.type === 'image' || a.type === 'video' || a.type === 'audio' ? a.type : 'file', payload: { url: a.url, is_reusable: true } } });
    }
    if (p.text) id = await post({ text: p.text });
    if (!id) throw new Error('Tin Meta không có nội dung gửi được');
    return { externalMessageId: id };
  }

  /** X-Hub-Signature-256 = sha256=HMAC(appSecret, rawBody). */
  verifyWebhook(ctx: AdapterContext, req: RawWebhookInput): boolean { return verifyMetaSignature(ctx, req); }

  parseWebhook(req: RawWebhookInput): InboundMessage[] {
    type FbMsg = { sender: { id: string }; recipient?: { id: string }; timestamp: number; message?: { mid: string; text?: string; is_echo?: boolean; sticker_id?: number; attachments?: { type: string; payload?: { url?: string; coordinates?: { lat: number; long: number } } }[] } };
    const b = req.body as { object?: string; entry?: { id?: string; messaging?: FbMsg[] }[] };
    const out: InboundMessage[] = [];
    if (b?.object !== 'page') return [];
    for (const e of b.entry ?? []) {
      for (const m of e.messaging ?? []) {
        const at = metaWebhookTimestamp(m.timestamp);
        if (!at || !m.sender?.id || !m.message?.mid || m.message.is_echo) continue;
        const attachments: Attachment[] = (m.message.attachments ?? []).map((a) => {
          const type: MessageKind = m.message!.sticker_id ? 'sticker' : FB_KIND[a.type] ?? 'file';
          return { type, url: a.payload?.url, ...(a.payload?.coordinates ? { lat: a.payload.coordinates.lat, lng: a.payload.coordinates.long } : {}) };
        });
        if (!m.message.text && attachments.length === 0) continue;
        out.push({
          externalUserId: m.sender.id, accountExternalId: m.recipient?.id ?? e.id, externalMessageId: m.message.mid, text: m.message.text ?? '',
          kind: attachments[0]?.type ?? 'text', attachments, at,
        });
      }
    }
    return out;
  }

  /** Messenger báo "đã xem" bằng mốc thời gian: mọi tin gửi trước mốc đó coi là đã xem. */
  parseSeen(req: RawWebhookInput): SeenEvent[] {
    const b = req.body as { object?: string; entry?: { id?: string; messaging?: { sender: { id: string }; recipient?: { id: string }; read?: { watermark: number } }[] }[] };
    const out: SeenEvent[] = [];
    if (b?.object !== 'page') return [];
    for (const e of b.entry ?? []) for (const m of e.messaging ?? []) {
      const at = metaWebhookTimestamp(m.read?.watermark);
      if (at && m.sender?.id) out.push({ externalUserId: m.sender.id, accountExternalId: m.recipient?.id ?? e.id, externalMessageIds: [], at });
    }
    return out;
  }

  readonly oauth: OAuthProvider = {
    authorizeUrl: (ctx, p) => {
      const q = new URLSearchParams({
        client_id: String(ctx.settings.appId ?? ''), redirect_uri: p.redirectUri, state: p.state, response_type: 'code',
        scope: 'pages_show_list,pages_messaging,pages_manage_metadata,pages_read_engagement',
      });
      return `https://www.facebook.com/${metaGraphVersion(ctx)}/dialog/oauth?${q}`;
    },
    exchange: async (ctx, p) => {
      const pages = await metaUserPages(ctx, p, 'id,name,access_token,picture');
      const out: ConnectedAccount[] = [];
      for (const pg of pages) {
        // Đăng ký nhận webhook tin nhắn của trang cho ứng dụng
        await subscribeMetaPage(ctx, pg, 'messages,message_reads');
        out.push({ externalId: pg.id, name: pg.name, avatarUrl: pg.picture?.data?.url, secrets: { pageAccessToken: pg.access_token, pageId: pg.id } });
      }
      if (!out.length) throw new Error('Tài khoản Facebook này không quản lý Fanpage nào, hoặc chưa cấp quyền cho trang');
      return out;
    },
  };
}

// ===================== Webchat =====================

/** Webchat nhúng trên web của cửa hàng: tin đi lưu ngay trong CRM, widget tự tải về; không gọi dịch vụ ngoài. */
export class WebchatMessaging implements MessagingProvider {
  readonly kind = 'messaging' as const;
  readonly channel = 'webchat' as const;
  readonly id = 'webchat';
  readonly displayName = 'Webchat';
  async send() { return { externalMessageId: randomUUID() }; }
  verifyWebhook(): boolean { return false; }
  parseWebhook(): InboundMessage[] { return []; }
}
