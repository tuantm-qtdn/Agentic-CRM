import { DeleteObjectCommand, GetObjectCommand, NoSuchKey, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { dbFileStore, type FileStore } from '@crm/domain';

/**
 * Kho tệp S3 (AWS S3, MinIO, Supabase Storage đều nói giao thức S3).
 * Khóa đối tượng: <tenant>/<đối tượng>/<id bản ghi>/<id tệp>, tách tenant ngay ở đường dẫn.
 */
export function s3FileStore(env: NodeJS.ProcessEnv = process.env): FileStore {
  const bucket = env.S3_BUCKET;
  if (!bucket) throw new Error('FILE_STORE=s3 cần S3_BUCKET (và S3_ENDPOINT, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY nếu không phải AWS)');
  const client = new S3Client({
    region: env.S3_REGION ?? 'auto',
    endpoint: env.S3_ENDPOINT || undefined,
    forcePathStyle: env.S3_FORCE_PATH_STYLE === 'true',
    credentials: env.S3_ACCESS_KEY_ID ? { accessKeyId: env.S3_ACCESS_KEY_ID, secretAccessKey: env.S3_SECRET_ACCESS_KEY ?? '' } : undefined,
  });
  const k = (tenantId: string, key: string) => `${tenantId}/${key}`;
  return {
    kind: 's3',
    async put(_tx, tenantId, key, data, contentType) {
      await client.send(new PutObjectCommand({ Bucket: bucket, Key: k(tenantId, key), Body: data, ContentType: contentType }));
    },
    async get(_tx, tenantId, key) {
      try {
        const r = await client.send(new GetObjectCommand({ Bucket: bucket, Key: k(tenantId, key) }));
        return r.Body ? Buffer.from(await r.Body.transformToByteArray()) : null;
      } catch (e) { if (e instanceof NoSuchKey) return null; throw e; }
    },
    async remove(_tx, tenantId, key) {
      await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: k(tenantId, key) }));
    },
  };
}

/** Kho để ghi tệp mới theo FILE_STORE; đọc tệp cũ theo kho đã ghi (đổi kho không mất tệp cũ). */
export function fileStores(env: NodeJS.ProcessEnv = process.env) {
  let s3: FileStore | undefined;
  const get = (kind: string): FileStore => {
    if (kind === 's3') return (s3 ??= s3FileStore(env));
    return dbFileStore;
  };
  return { forWrite: () => get(env.FILE_STORE ?? 'db'), forRead: (kind: string) => get(kind) };
}
