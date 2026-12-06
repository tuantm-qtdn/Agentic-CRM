import 'reflect-metadata';
import { Module, type DynamicModule } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import type { Request, Response } from 'express';
import { migrate, seedDemo, type Db } from '@crm/db';
import type { EventBus } from '@crm/kafka';
import { AuthGuard, bootstrap, BUS, CoreModule, DB, HealthController, ObservabilityController } from '@crm/nest-common';
import { seedDemoStores } from '@crm/domain';
import { createLogger } from '@crm/observability';
import { startRoles, type Role } from '@crm/workers';
import { ApiModule } from './api/api.module.js';
import { API_PREFIX } from './api/openapi.js';
import { IngestModule } from './ingest/ingest.module.js';
import { LlmGatewayModule } from './llm/llm.module.js';
import { RealtimeModule } from './realtime/realtime.module.js';
import { SharedModule } from './shared.module.js';
import { fileStores } from './files.js';

/**
 * Một image, nhiều dịch vụ. K8s: mỗi Deployment đặt SERVICES khác nhau để scale độc lập
 * (api | ingest | realtime | llm-gateway). Render/demo: SERVICES=all (api, ingest, realtime) + EMBED_WORKERS=true chạy gọn một tiến trình.
 */
const MODULES = { api: ApiModule, ingest: IngestModule, realtime: RealtimeModule, 'llm-gateway': LlmGatewayModule } as const;
type Service = keyof typeof MODULES;

const raw = (process.env.SERVICES ?? 'all').split(',').map((s) => s.trim());
// "all" (Render/demo) không bật llm-gateway: server đã gọi LLM trong tiến trình, mở /v1/chat ra Internet chỉ thêm rủi ro.
// Cần gateway riêng thì ghi rõ SERVICES=llm-gateway (kèm LLM_GATEWAY_TOKEN).
const services = (raw.includes('all') ? [...new Set([...Object.keys(MODULES).filter((m) => m !== 'llm-gateway'), ...raw.filter((s) => s !== 'all')])] : raw) as Service[];
for (const s of services) if (!(s in MODULES)) throw new Error(`SERVICES không hợp lệ: ${s}`);
const name = services.length === 1 ? services[0] : 'server';
const log = createLogger(name);

function rootModule(): DynamicModule {
  @Module({})
  class Root {}
  return {
    module: Root,
    imports: [CoreModule.forRoot(name), SharedModule, ...services.map((s) => MODULES[s])],
    controllers: [HealthController, ObservabilityController],
    providers: [{ provide: APP_GUARD, useClass: AuthGuard }],
  };
}

await bootstrap(name, rootModule(), {
  beforeListen: async (app) => {
    // Zalo kiểm tra tệp HTML ở thư mục gốc của máy chủ demo trước khi cho phép lưu callback OA.
    if (process.env.APP_ENV === 'demo') {
      app.getHttpAdapter().get('/zalo_verifierVSAu3hRn219cp8yPjDm4G4dYj5QbbsO8Cpam.html', (_req: Request, res: Response) => {
        res.type('html').send(`<!DOCTYPE html>
<html lang="en">
<head>
    <meta property="zalo-platform-site-verification" content="VSAu3hRn219cp8yPjDm4G4dYj5QbbsO8Cpam" />
</head>
<body>
There Is No Limit To What You Can Accomplish Using Zalo!
</body>
</html>
`);
      });
    }
    app.setGlobalPrefix(API_PREFIX, { exclude: ['healthz', 'readyz', 'version', 'metrics', 'webhooks/{*path}', 'v1/{*path}'] });
    const db = app.get<Db>(DB);
    if (process.env.MIGRATE_ON_START === 'true') {
      const applied = await migrate(db, { citus: process.env.CITUS_ENABLED === 'true' });
      log.info({ applied }, 'migration');
      if (process.env.SEED_DEMO === 'true') {
        await seedDemo(db);
        // Cửa hàng demo theo ngành (mã cố định): nạp nền, không chờ, để server mở cổng ngay (DB ở xa nạp mẫu mất nhiều phút)
        void seedDemoStores(db).then((created) => log.info({ created }, 'seed cửa hàng demo xong'), (err: unknown) => log.error({ err }, 'seed cửa hàng demo lỗi'));
      }
    }
    if (process.env.EMBED_WORKERS === 'true') {
      const roles = (process.env.WORKER_ROLES ?? 'relay,sender,agent,scheduler,workflow').split(',') as Role[];
      const stop = await startRoles(roles, { db, bus: app.get<EventBus>(BUS), log, fileStore: fileStores().forWrite() });
      process.once('SIGTERM', () => void stop());
    }
  },
});
