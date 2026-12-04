import { Controller, Get, Inject, ServiceUnavailableException } from '@nestjs/common';
import { sql, type Db } from '@crm/db';
import { Public } from './auth.js';
import { DB } from './tokens.js';

/** Probe cho K8s: liveness không chạm DB, readiness kiểm tra DB. */
@Controller()
export class HealthController {
  constructor(@Inject(DB) private readonly db: Db) {}

  @Public() @Get('healthz') live() { return { ok: true }; }

  @Public() @Get('readyz')
  async ready() {
    try { await sql`select 1`.execute(this.db); return { ok: true }; } catch (e) { throw new ServiceUnavailableException((e as Error).message); }
  }
}
