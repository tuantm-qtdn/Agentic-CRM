import { conversationKey, createEvent, Topics, type Actor } from '@crm/contracts';
import { enqueue } from '@crm/kafka';
import type { Tx } from '@crm/db';
import { addAttachment, type FileStore } from './attachments';
import type { MessageAttachment } from './conversations';
import { DomainError, notFound } from './errors';
import { json } from './json';

/** Đuôi tệp theo loại nội dung (kênh không luôn gửi tên tệp) */
const EXT: Record<string, string> = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'application/pdf': 'pdf', 'text/plain': 'txt', 'text/csv': 'csv',
  'application/msword': 'doc', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.ms-excel': 'xls', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx', 'application/zip': 'zip',
};

export const MEDIA_FAILED = 'Không tải được tệp';

/** Tin vào có tệp còn chờ tải (có mã tệp của kênh, chưa có trong kho CRM) */
export const pendingMedia = (atts: MessageAttachment[]) => atts.map((a, i) => ({ a, i })).filter(({ a }) => !!a.mediaId && !a.attachmentId);

/**
 * Lưu tệp đã tải từ kênh (WhatsApp, Telegram) vào kho đính kèm của khách (K3) và gắn vào tin.
 * Xem tệp đi qua API có kiểm quyền trên hồ sơ khách, không lộ token kênh.
 */
export async function attachInboundMedia(tx: Tx, tenantId: string, messageId: string, index: number,
  file: { data: Buffer; mime?: string; fileName?: string } | { error: string }, opts: { store: FileStore; maxBytes: number }) {
  const m = await tx.selectFrom('messages').innerJoin('conversations', 'conversations.id', 'messages.conversation_id')
    .select(['messages.id', 'messages.attachments', 'messages.conversation_id', 'conversations.contact_id', 'conversations.channel'])
    .where('messages.id', '=', messageId).forUpdate().executeTakeFirst();
  if (!m) throw notFound('tin nhắn');
  const atts = [...((m.attachments ?? []) as unknown as MessageAttachment[])];
  const cur = atts[index];
  if (!cur || cur.attachmentId) return cur ?? null;
  let next: MessageAttachment;
  if ('error' in file) next = { ...cur, error: file.error.slice(0, 200) };
  else {
    const mime = (file.mime ?? cur.mime ?? '').split(';')[0]!.trim().toLowerCase();
    const given = file.fileName ?? cur.name ?? '';
    const ext = EXT[mime] ?? (given.includes('.') ? given.split('.').pop()!.toLowerCase() : '');
    const base = (cur.name ?? given).replace(/\.[^.]*$/, '') || `${cur.type === 'image' ? 'anh' : 'tep'}-${m.channel}-${messageId.slice(-6)}`;
    const actor: Actor = { type: 'integration', id: m.channel };
    try {
      const a = await addAttachment(tx, tenantId, { entity: 'contact', entityId: m.contact_id, fileName: `${base}.${ext || 'bin'}`, data: file.data }, actor, opts);
      const { error: _e, ...rest } = cur;
      next = { ...rest, attachmentId: a.id, name: a.file_name, size: a.size_bytes, mime: a.content_type };
    } catch (e) {
      if (!(e instanceof DomainError)) throw e;
      next = { ...cur, error: e.message.slice(0, 200) };
    }
  }
  atts[index] = next;
  await tx.updateTable('messages').set({ attachments: json(atts) }).where('id', '=', messageId).execute();
  // Hộp thư đang mở thì làm mới để hiện ảnh/tệp vừa tải
  await enqueue(tx, Topics.ConversationUpdated, createEvent({
    type: Topics.ConversationUpdated, tenantId, actor: { type: 'integration', id: m.channel }, key: conversationKey(tenantId, m.conversation_id),
    data: { conversationId: m.conversation_id, contactId: m.contact_id, change: 'media', messageId },
  }));
  return next;
}
