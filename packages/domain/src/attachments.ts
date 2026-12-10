import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { Actor } from '@crm/contracts';
import { newId, type Tx } from '@crm/db';
import { audit } from './audit';
import { invalid, notFound } from './errors';

export const AttachmentEntities = ['contact', 'company', 'lead', 'deal', 'order', 'task', 'conversation', 'product', 'ticket', 'appointment', 'project', 'transaction', 'contract_template'] as const;
export type AttachmentEntity = (typeof AttachmentEntities)[number];

/** Kho tệp. 'db' lưu trong Postgres (demo, tệp nhỏ); 's3' (S3/MinIO/Supabase Storage) dùng cho staging/production. */
export interface FileStore {
  readonly kind: 'db' | 's3';
  put(tx: Tx, tenantId: string, key: string, data: Buffer, contentType: string): Promise<void>;
  get(tx: Tx, tenantId: string, key: string): Promise<Buffer | null>;
  remove(tx: Tx, tenantId: string, key: string): Promise<void>;
}

export const dbFileStore: FileStore = {
  kind: 'db',
  async put(tx, tenantId, key, data) { await tx.insertInto('attachment_blobs').values({ tenant_id: tenantId, key, data }).execute(); },
  async get(tx, _tenantId, key) { return (await tx.selectFrom('attachment_blobs').select('data').where('key', '=', key).executeTakeFirst())?.data ?? null; },
  async remove(tx, _tenantId, key) { await tx.deleteFrom('attachment_blobs').where('key', '=', key).execute(); },
};

/** Loại tệp cho phép (theo đuôi) và loại nội dung tương ứng. Chặn tệp chạy được (exe, js, html...). */
const ALLOWED: Record<string, string> = {
  pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif',
  txt: 'text/plain', csv: 'text/csv',
  doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  zip: 'application/zip',
};
export const ATTACHMENT_EXTENSIONS = Object.keys(ALLOWED);

export interface AttachmentInput { entity: AttachmentEntity; entityId: string; fileName: string; data: Buffer }

/** Lưu tệp đính kèm: kiểm loại và dung lượng, ghi kho tệp và nhật ký thao tác. */
export async function addAttachment(tx: Tx, tenantId: string, input: AttachmentInput, actor: Actor, opts: { store: FileStore; maxBytes: number }) {
  const fileName = input.fileName.replace(/[\\/\u0000-\u001f]/g, '_').slice(0, 200) || 'tep';
  const ext = fileName.includes('.') ? fileName.split('.').pop()!.toLowerCase() : '';
  const contentType = ALLOWED[ext];
  if (!contentType) throw invalid(`Không nhận tệp .${ext || '?'}; cho phép: ${ATTACHMENT_EXTENSIONS.join(', ')}`);
  if (!input.data.length) throw invalid('Tệp rỗng');
  if (input.data.length > opts.maxBytes) throw invalid(`Tệp quá lớn (tối đa ${Math.round(opts.maxBytes / 1024 / 1024)} MB)`);
  const id = newId();
  const key = `${input.entity}/${input.entityId}/${id}`;
  await opts.store.put(tx, tenantId, key, input.data, contentType);
  const row = await tx.insertInto('attachments').values({
    tenant_id: tenantId, id, entity: input.entity, entity_id: input.entityId, file_name: fileName, content_type: contentType,
    size_bytes: input.data.length, sha256: createHash('sha256').update(input.data).digest('hex'),
    storage: opts.store.kind, storage_key: key, uploaded_by: actor.id,
  }).returningAll().executeTakeFirstOrThrow();
  const out = toAttachment(row);
  await audit(tx, tenantId, actor, 'attachment.add', input.entity, input.entityId, null, out);
  return out;
}

const toAttachment = (r: Record<string, unknown>) => ({
  id: r.id as string, entity: r.entity as string, entity_id: r.entity_id as string, file_name: r.file_name as string,
  content_type: r.content_type as string, size_bytes: Number(r.size_bytes), uploaded_by: r.uploaded_by as string, created_at: r.created_at as Date,
});

export async function listAttachments(tx: Tx, entity: AttachmentEntity, entityId: string) {
  const rows = await tx.selectFrom('attachments').selectAll().where('entity', '=', entity).where('entity_id', '=', entityId)
    .where('deleted_at', 'is', null).orderBy('created_at', 'desc').execute();
  const names = new Map((await tx.selectFrom('users').select(['id', 'full_name']).execute()).map((u) => [u.id, u.full_name]));
  return rows.map((r) => ({ ...toAttachment(r), uploaded_by_name: names.get(r.uploaded_by) ?? null }));
}

/** Lấy siêu dữ liệu của tệp (để controller kiểm quyền trên bản ghi cha trước khi trả nội dung). */
export async function getAttachment(tx: Tx, id: string) {
  const r = await tx.selectFrom('attachments').selectAll().where('id', '=', id).where('deleted_at', 'is', null).executeTakeFirst();
  if (!r) throw notFound('tệp đính kèm');
  return r;
}

export async function readAttachment(tx: Tx, id: string, store: FileStore) {
  const r = await getAttachment(tx, id);
  const data = await store.get(tx, r.tenant_id, r.storage_key);
  if (!data) throw notFound('nội dung tệp');
  return { meta: toAttachment(r), data };
}

/**
 * Link tải tệp công khai có chữ ký và hạn dùng: Zalo, Facebook tải ảnh/tệp nhân viên gửi cho khách qua link này (M4).
 * Mã hóa: tenantId.attachmentId.hạn(giây) + 16 byte HMAC-SHA256.
 */
export function fileLinkToken(secret: string, tenantId: string, attachmentId: string, expiresAt: Date) {
  const body = `${tenantId}.${attachmentId}.${Math.floor(expiresAt.getTime() / 1000)}`;
  const sig = createHmac('sha256', secret).update(`file:${body}`).digest().subarray(0, 16);
  return `${Buffer.from(body).toString('base64url')}.${sig.toString('base64url')}`;
}

export function verifyFileLinkToken(secret: string, token: string, now = new Date()): { tenantId: string; attachmentId: string } {
  const [b, s] = token.split('.');
  const bad = () => notFound('tệp');
  if (!b || !s) throw bad();
  const body = Buffer.from(b, 'base64url').toString();
  const expect = createHmac('sha256', secret).update(`file:${body}`).digest().subarray(0, 16);
  const got = Buffer.from(s, 'base64url');
  if (got.length !== expect.length || !timingSafeEqual(got, expect)) throw bad();
  const [tenantId, attachmentId, exp] = body.split('.');
  if (!tenantId || !attachmentId || !exp || Number(exp) * 1000 < now.getTime()) throw bad();
  return { tenantId, attachmentId };
}

/** Xóa mềm (giữ nội dung để khôi phục/kiểm tra); nhật ký ghi lại ai xóa. */
export async function deleteAttachment(tx: Tx, tenantId: string, id: string, actor: Actor) {
  const r = await getAttachment(tx, id);
  await tx.updateTable('attachments').set({ deleted_at: new Date() }).where('id', '=', id).execute();
  await audit(tx, tenantId, actor, 'attachment.delete', r.entity, r.entity_id, toAttachment(r), null);
}
