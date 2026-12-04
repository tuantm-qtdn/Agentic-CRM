import { Controller, Get, Inject, ServiceUnavailableException } from '@nestjs/common';
import { sql, type Db } from '@crm/db';
import { Public } from './auth.js';
import type { AppConfig } from './config.js';
import { CONFIG, DB } from './tokens.js';

const startedAt = new Date().toISOString();

/** Probe cho K8s: liveness không chạm DB, readiness kiểm tra DB. /version cho biết bản nào đang chạy. */
@Controller()
export class HealthController {
  constructor(@Inject(DB) private readonly db: Db, @Inject(CONFIG) private readonly cfg: AppConfig) {}

  @Public() @Get('healthz') live() { return { ok: true }; }

  @Public() @Get('readyz')
  async ready() {
    try { await sql`select 1`.execute(this.db); return { ok: true }; } catch (e) { throw new ServiceUnavailableException((e as Error).message); }
  }

  @Public() @Get('version')
  version() {
    return { version: this.cfg.APP_VERSION, commit: this.cfg.GIT_COMMIT?.slice(0, 12) ?? null, env: this.cfg.APP_ENV, startedAt };
  }
}
