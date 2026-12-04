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
  await sql`create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())`.execute(db);
  const done = new Set((await sql<{ name: string }>`select name from schema_migrations`.execute(db)).rows.map((r) => r.name));
  const folders = ['core', ...(opts.citus ? ['citus'] : [])];
  const applied: string[] = [];
  for (const folder of folders) {
    const dir = join(MIGRATIONS_DIR, folder);
    const files = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
    for (const file of files) {
      const name = `${folder}/${file}`;
      if (done.has(name)) continue;
      const body = readFileSync(join(dir, file), 'utf8');
      await db.transaction().execute(async (tx) => {
        await sql.raw(body).execute(tx);
        await sql`insert into schema_migrations (name) values (${name})`.execute(tx);
      });
      log(`đã chạy migration ${name}`);
      applied.push(name);
    }
  }
  return applied;
}
