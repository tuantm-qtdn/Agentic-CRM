import { Body, Controller, Get, Headers, Post, UnauthorizedException } from '@nestjs/common';
import { gatewayFromEnv, type ChatRequest, type LlmGateway } from '@crm/llm';
import { Public } from '@crm/nest-common';
import { createLogger } from '@crm/observability';
import { salesDemoScript } from '@crm/workers';
import { z } from 'zod';
import { gatewayAuthorized } from './gateway-auth.js';

const log = createLogger('llm-gateway');
const Req = z.object({
  tenantId: z.string().uuid(),
  task: z.enum(['agent_chat', 'classify', 'summarize', 'extract', 'copilot', 'embed']),
  model: z.string().optional(),
  messages: z.array(z.object({ role: z.enum(['system', 'user', 'assistant', 'tool']), content: z.string(), toolCalls: z.array(z.any()).optional(), toolCallId: z.string().optional(), name: z.string().optional() })),
  tools: z.array(z.any()).optional(),
  maxTokens: z.number().int().optional(),
  temperature: z.number().optional(),
  plan: z.string().optional(),
});

/**
 * LLM Gateway dạng dịch vụ: giữ khóa API của nhà cung cấp, che PII, định tuyến VNPT / BYO LLM / dự phòng.
 * Chỉ dịch vụ nội bộ gọi được (token dịch vụ), không mở ra Internet.
 */
@Controller('v1')
export class LlmController {
  private readonly gw: LlmGateway = gatewayFromEnv(process.env, {
    mockScript: salesDemoScript,
    onUsage: (u) => log.info({ usage: u }, 'llm usage'),
  });

  @Public() @Post('chat')
  chat(@Headers('authorization') auth: string | undefined, @Body() body: unknown) {
    if (!gatewayAuthorized(process.env.APP_ENV, process.env.LLM_GATEWAY_TOKEN, auth)) throw new UnauthorizedException();
    const { plan, ...req } = Req.parse(body);
    return this.gw.chat(req as ChatRequest, plan);
  }

  @Public() @Get('route')
  route(@Headers('authorization') auth: string | undefined) {
    if (!gatewayAuthorized(process.env.APP_ENV, process.env.LLM_GATEWAY_TOKEN, auth)) throw new UnauthorizedException();
    return { chain: (process.env.LLM_CHAIN ?? 'vnpt,openai,mock').split(','), vnptConfigured: !!process.env.VNPT_LLM_BASE_URL, openaiConfigured: !!process.env.LLM_OPENAI_BASE_URL };
  }
}
