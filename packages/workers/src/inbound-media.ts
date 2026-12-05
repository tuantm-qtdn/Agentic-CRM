import { MessageReceivedSchema, Topics, type EventEnvelope } from '@crm/contracts';
import { withTenant } from '@crm/db';
import { attachInboundMedia, dbFileStore, MEDIA_FAILED, pendingMedia, type FileStore, type MessageAttachment } from '@crm/domain';
import type { AdapterContext, MediaFile, MessagingProvider } from '@crm/integrations';
import { processOnce } from '@crm/kafka';
import { channelAdapter, messagingFor, resolveAdapter } from './adapters';
import type { WorkerDeps } from './deps';

const GROUP = 'worker-inbound-media';
const maxBytes = () => Number(process.env.ATTACHMENT_MAX_MB ?? 10) * 1024 * 1024;

/**
 * M12c: WhatsApp, Telegram gửi mã tệp chứ không gửi link. Khi có tin vào kèm tệp, tải tệp qua API của kênh (bằng token kênh,
 * chỉ ở worker) và lưu vào kho đính kèm của khách. Tải lỗi thì tin vẫn hiện, kèm "Không tải được tệp, thử lại".
 */
export async function startInboundMedia(d: WorkerDeps) {
  await d.bus.subscribe(GROUP, [Topics.MessageReceived], (ev) => handleInboundMedia(d, ev));
}

export async function handleInboundMedia(d: Pick<WorkerDeps, 'db' | 'integrations' | 'log' | 'fileStore'>, ev: EventEnvelope) {
  const data = MessageReceivedSchema.parse(ev.data);
  if (data.channel !== 'whatsapp' && data.channel !== 'telegram') return;
  await fetchInboundMedia(d, ev.tenantId, data.messageId, { event: ev });
}

/** Tải các tệp còn chờ của một tin (dùng cho consumer và nút "Thử lại"). Trả số tệp đã tải được. */
export async function fetchInboundMedia(d: Pick<WorkerDeps, 'db' | 'integrations' | 'log' | 'fileStore'>, tenantId: string, messageId: string, opts: { event?: EventEnvelope } = {}) {
  const store: FileStore = d.fileStore ?? dbFileStore;
  // Bước 1: đọc tin và adapter (transaction ngắn, không giữ khoá khi gọi mạng)
  const prep = await withTenant(d.db, tenantId, async (tx) => {
    const m = await tx.selectFrom('messages').innerJoin('conversations', 'conversations.id', 'messages.conversation_id')
      .select(['messages.attachments', 'conversations.channel', 'conversations.channel_account_id']).where('messages.id', '=', messageId).executeTakeFirst();
    if (!m) return null;
    const pending = pendingMedia((m.attachments ?? []) as unknown as MessageAttachment[]);
    if (!pending.length) return null;
    let adapter: MessagingProvider; let ctx: AdapterContext;
    try {
      ({ adapter, ctx } = m.channel_account_id
        ? await channelAdapter(tx, d.integrations, tenantId, m.channel_account_id)
        : await resolveAdapter<MessagingProvider>(tx, d.integrations, tenantId, 'messaging', messagingFor(m.channel)));
    } catch (e) { return { pending, error: `Kênh chưa sẵn sàng: ${(e as Error).message}` }; }
    return { pending, adapter, ctx };
  });
  if (!prep) return 0;
  // Bước 2: tải từng tệp
  const files: { i: number; file: MediaFile | { error: string } }[] = [];
  for (const { a, i } of prep.pending) {
    if ('error' in prep && prep.error) { files.push({ i, file: { error: `${MEDIA_FAILED}: ${prep.error}` } }); continue; }
    const { adapter, ctx } = prep as { adapter: MessagingProvider; ctx: AdapterContext };
    if (!adapter.downloadMedia) { files.push({ i, file: { error: `${MEDIA_FAILED}: kênh chưa hỗ trợ` } }); continue; }
    try { files.push({ i, file: await adapter.downloadMedia(ctx, a.mediaId!) }); }
    catch (e) {
      d.log.warn({ messageId, err: (e as Error).message }, 'không tải được tệp của kênh');
      files.push({ i, file: { error: `${MEDIA_FAILED}: ${(e as Error).message}` } });
    }
  }
  // Bước 3: lưu kho tệp và gắn vào tin (một lần cho mỗi sự kiện)
  return withTenant(d.db, tenantId, async (tx) => {
    let ok = 0;
    const save = async () => {
      for (const f of files) {
        const r = await attachInboundMedia(tx, tenantId, messageId, f.i, f.file, { store, maxBytes: maxBytes() });
        if (r?.attachmentId) ok++;
      }
    };
    if (opts.event) await processOnce(tx, GROUP, opts.event, save); else await save();
    return ok;
  });
}
