import { Kysely, PostgresDialect, sql, Transaction } from 'kysely';
import { Pool, PoolConfig, types } from 'pg';
import { v7 as uuidv7 } from 'uuid';
import type { Database } from './schema';

export type Db = Kysely<Database>;
export type Tx = Transaction<Database>;

/** Cột date (OID 1082) giữ nguyên chuỗi YYYY-MM-DD: đổi sang Date sẽ lệch ngày theo múi giờ máy chủ. */
const DATE_OID = 1082;
const pgTypes = {
  getTypeParser: ((oid: number, format?: 'text' | 'binary') => (oid === DATE_OID ? (v: string) => v : types.getTypeParser(oid, format as 'text'))) as typeof types.getTypeParser,
};

export interface DbOptions {
  connectionString?: string;
  max?: number;
  ssl?: boolean;
}

/**
 * Tạo kết nối. DATABASE_URL trỏ tới PgBouncer/Citus coordinator (production)
 * hoặc Supabase/Postgres thường (dev, demo).
 */
export function createDb(opts: DbOptions = {}): Db {
  const connectionString = opts.connectionString ?? process.env.DATABASE_URL;
  if (!connectionString) throw new Error('Thiếu DATABASE_URL');
  const ssl = opts.ssl ?? process.env.DATABASE_SSL === 'true';
  const config: PoolConfig = {
    connectionString,
    max: opts.max ?? Number(process.env.DATABASE_POOL_MAX ?? 10),
    ssl: ssl ? { rejectUnauthorized: false } : undefined,
    types: pgTypes,
  };
  return new Kysely<Database>({ dialect: new PostgresDialect({ pool: new Pool(config) }) });
}

/** UUIDv7: sắp theo thời gian, tốt cho index B-tree. */
export const newId = (): string => uuidv7();

/**
 * Chạy fn trong một transaction gắn với tenant.
 * - set_config('app.tenant_id') để RLS lọc theo tenant.
 * - SET LOCAL ROLE crm_app để RLS áp dụng kể cả khi kết nối bằng owner/superuser.
 */
export async function withTenant<T>(db: Db, tenantId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  if (!/^[0-9a-f-]{36}$/i.test(tenantId)) throw new Error('tenantId không hợp lệ');
  return db.transaction().execute(async (tx) => {
    await sql`select set_config('app.tenant_id', ${tenantId}, true)`.execute(tx);
    await sql`set local role crm_app`.execute(tx);
    return fn(tx);
  });
}

/** Thao tác hệ thống (tạo tenant, migration, outbox relay). Không qua RLS: chỉ dùng trong dịch vụ nội bộ. */
export async function withSystem<T>(db: Db, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return db.transaction().execute(fn);
}
