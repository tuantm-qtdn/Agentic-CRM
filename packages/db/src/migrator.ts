import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sql } from 'kysely';
import type { Db } from './client';

export const MIGRATIONS_DIR = join(__dirname, '..', 'migrations');

export interface MigrateOptions {
  citus?: boolean;
  log?: (msg: string) => void;
}

/** Chạy các file .sql theo thứ tự tên, mỗi file một transaction, ghi vào schema_migrations. */
export async function migrate(db: Db, opts: MigrateOptions = {}): Promise<string[]> {
  const log = opts.log ?? (() => undefined);
  const folders = ['core', ...(opts.citus ? ['citus'] : [])];
  const applied: string[] = [];
  for (const folder of folders) {
    const dir = join(MIGRATIONS_DIR, folder);
    const files = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
    for (const file of files) {
      const name = `${folder}/${file}`;
      const body = readFileSync(join(dir, file), 'utf8');
      // Khóa advisory: nhiều pod/Job cùng khởi động thì chỉ một bản chạy migration, các bản khác chờ rồi bỏ qua.
      const ran = await db.transaction().execute(async (tx) => {
        await sql`select pg_advisory_xact_lock(7426001)`.execute(tx);
        await sql`create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())`.execute(tx);
        const exists = await sql`select 1 from schema_migrations where name = ${name}`.execute(tx);
        if (exists.rows.length > 0) return false;
        await sql.raw(body).execute(tx);
        await sql`insert into schema_migrations (name) values (${name})`.execute(tx);
        return true;
      });
      if (!ran) continue;
      log(`đã chạy migration ${name}`);
      applied.push(name);
    }
  }
  return applied;
}
