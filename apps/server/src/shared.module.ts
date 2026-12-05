import { Global, Module } from '@nestjs/common';
import { createDefaultRegistry } from '@crm/integrations';
import { chatGatewayFromEnv } from '@crm/llm';
import { salesDemoScript } from '@crm/workers';
import { INTEGRATIONS, LLM } from './tokens.js';

@Global()
@Module({
  providers: [
    { provide: INTEGRATIONS, useFactory: () => createDefaultRegistry() },
    { provide: LLM, useFactory: () => chatGatewayFromEnv(process.env, { mockScript: salesDemoScript }) },
  ],
  exports: [INTEGRATIONS, LLM],
})
export class SharedModule {}
