import { Global, Inject, Module, type DynamicModule, type OnApplicationShutdown } from '@nestjs/common';
import { createVerifier } from '@crm/auth';
import { createDb, type Db } from '@crm/db';
import { createBusFromEnv, type EventBus } from '@crm/kafka';
import { createLogger } from '@crm/observability';
import { loadConfig } from './config.js';
import { BUS, CONFIG, DB, LOGGER, VERIFIER } from './tokens.js';

/** Module lõi dùng chung: cấu hình, kết nối DB (qua PgBouncer), bus sự kiện, logger, bộ xác thực token. */
@Global()
@Module({})
export class CoreModule implements OnApplicationShutdown {
  constructor(@Inject(DB) private readonly db: Db, @Inject(BUS) private readonly bus: EventBus) {}

  static forRoot(service: string): DynamicModule {
    const config = loadConfig();
    const logger = createLogger(service);
    return {
      module: CoreModule,
      providers: [
        { provide: CONFIG, useValue: config },
        { provide: LOGGER, useValue: logger },
        { provide: DB, useFactory: () => createDb() },
        { provide: BUS, useFactory: () => createBusFromEnv(service, logger) },
        {
          provide: VERIFIER,
          useFactory: () => createVerifier({ issuer: config.OIDC_ISSUER, jwksUrl: config.OIDC_JWKS_URL, audience: config.OIDC_AUDIENCE, devSecret: config.OIDC_JWKS_URL ? undefined : config.AUTH_DEV_SECRET }),
        },
      ],
      exports: [CONFIG, LOGGER, DB, BUS, VERIFIER],
    };
  }

  async onApplicationShutdown(): Promise<void> {
    await this.bus.close();
    await this.db.destroy();
  }
}
