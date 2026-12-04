import { randomUUID } from 'node:crypto';
import { Body, Controller, Get, Header, Headers, HttpCode, Inject, Post, Req, UnauthorizedException } from '@nestjs/common';
import { sql, withSystem, type Db } from '@crm/db';
import { clientErrors, createLogger, httpDuration, httpErrors, outboxOldestSeconds, outboxPending, registry, type Logger } from '@crm/observability';
import { z } from 'zod';
import { Public } from './auth.js';
import { DB } from './tokens.js';

type Req = { method: string; originalUrl: string; baseUrl?: string; route?: { path: string }; headers: Record<string, string | string[] | undefined>; id?: string; principal?: { tenantId?: string; userId?: string } };
type Res = { statusCode: number; setHeader(k: string, v: string): void; on(e: 'finish', fn: () => void): void };

/** Đường dẫn mẫu (/api/v1/contacts/:id) để nhãn chỉ số không nổ theo id. */
const routeOf = (req: Req) => (req.route ? `${req.baseUrl ?? ''}${req.route.path}` : 'unmatched');
const SKIP = new Set(['/healthz', '/readyz', '/metrics']);

/**
 * Middleware quan sát: gán mã request (X-Request-Id, nhận từ proxy nếu có), đo thời gian,
 * ghi một dòng log truy cập (không có PII: chỉ route mẫu, mã tenant/người dùng), cảnh báo request chậm.
 */
export function requestObserver(log: Logger, opts: { slowMs?: number } = {}) {
  const slow = opts.slowMs ?? Number(process.env.SLOW_REQUEST_MS ?? 1000);
  return (req: Req, res: Res, next: () => void) => {
    const incoming = req.headers['x-request-id'];
    req.id = typeof incoming === 'string' && /^[\w-]{8,64}$/.test(incoming) ? incoming : randomUUID();
    res.setHeader('X-Request-Id', req.id);
    const start = process.hrtime.bigint();
    res.on('finish', () => {
      const path = req.originalUrl.split('?')[0]!;
      if (SKIP.has(path)) return;
      const ms = Number(process.hrtime.bigint() - start) / 1e6;
      const route = routeOf(req);
      httpDuration.observe({ method: req.method, route, status: String(res.statusCode) }, ms / 1000);
      if (res.statusCode >= 500) httpErrors.inc({ method: req.method, route });
      const line = { reqId: req.id, method: req.method, route, status: res.statusCode, ms: Math.round(ms), tenant: req.principal?.tenantId, user: req.principal?.userId };
      if (res.statusCode >= 500) log.error(line, 'request lỗi');
      else if (ms > slow) log.warn(line, 'request chậm');
      else log.info(line, 'request');
    });
    next();
  };
}

const ClientError = z.object({
  message: z.string().max(2000),
  stack: z.string().max(8000).optional(),
  url: z.string().max(500).optional(),
  release: z.string().max(100).optional(),
  kind: z.enum(['error', 'unhandledrejection', 'react']).default('error'),
});

/** Chỉ số Prometheus và nhận lỗi giao diện web. */
@Controller()
export class ObservabilityController {
  private lastErrors: number[] = [];
  private readonly log = createLogger('web-client');
  constructor(@Inject(DB) private readonly db: Db) {}

  /** /metrics: nếu đặt METRICS_TOKEN thì phải gửi Authorization: Bearer <token>. */
  @Public() @Get('metrics') @Header('Content-Type', registry.contentType)
  async metrics(@Headers('authorization') auth?: string) {
    const token = process.env.METRICS_TOKEN;
    if (token && auth !== `Bearer ${token}`) throw new UnauthorizedException('Sai mã truy cập metrics');
    try {
      const r = await withSystem(this.db, (tx) => sql<{ n: string; oldest: string | null }>`
        select count(*)::text as n, extract(epoch from now() - min(created_at))::text as oldest from outbox where published_at is null`.execute(tx));
      outboxPending.set(Number(r.rows[0]?.n ?? 0));
      outboxOldestSeconds.set(Number(r.rows[0]?.oldest ?? 0));
    } catch { /* DB lỗi: vẫn trả các chỉ số khác */ }
    return registry.metrics();
  }

  /** Lỗi JavaScript ở trình duyệt; giới hạn 30 lỗi/phút mỗi tiến trình để không bị spam log. */
  @Public() @Post('client-errors') @HttpCode(204)
  clientError(@Body() body: unknown, @Req() req: Req) {
    const now = Date.now();
    this.lastErrors = this.lastErrors.filter((t) => now - t < 60_000);
    if (this.lastErrors.length >= 30) return;
    this.lastErrors.push(now);
    const e = ClientError.safeParse(body);
    if (!e.success) return;
    clientErrors.inc();
    this.log.warn({ reqId: req.id, client: { ...e.data, url: e.data.url?.split('?')[0] }, ua: String(req.headers['user-agent'] ?? '').slice(0, 200) }, 'lỗi giao diện web');
  }
}
