import { Global, Module } from '@nestjs/common';
import { createDefaultRegistry } from '@crm/integrations';
import { INTEGRATIONS } from './tokens.js';

@Global()
@Module({ providers: [{ provide: INTEGRATIONS, useFactory: () => createDefaultRegistry() }], exports: [INTEGRATIONS] })
export class SharedModule {}
