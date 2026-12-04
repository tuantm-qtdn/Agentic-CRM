import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { INestApplication } from '@nestjs/common';
import { createLogger, initMetrics } from '@crm/observability';
import { AllErrorsFilter } from './errors.js';
import { requestObserver } from './observability.js';

/** Khởi động một dịch vụ HTTP NestJS với cấu hình chung: CORS, raw body cho webhook, tắt êm khi K8s gửi SIGTERM. */
export async function bootstrap(service: string, module: unknown, opts: { port?: number; beforeListen?: (app: INestApplication) => Promise<void> | void } = {}) {
  const log = createLogger(service);
  initMetrics(service);
  const app = await NestFactory.create(module as never, { rawBody: true, bufferLogs: false, logger: ['error', 'warn'] });
  const origins = (process.env.CORS_ORIGINS ?? '*').split(',').map((s) => s.trim());
  app.enableCors({ origin: origins.includes('*') ? true : origins, credentials: true });
  app.use(requestObserver(log));
  app.useGlobalFilters(new AllErrorsFilter(log));
  app.enableShutdownHooks();
  await opts.beforeListen?.(app);
  const port = opts.port ?? Number(process.env.PORT ?? 3000);
  await app.listen(port, '0.0.0.0');
  log.info({ port }, `${service} đã chạy`);
  return app;
}
