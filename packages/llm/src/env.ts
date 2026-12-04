import { LlmGateway, type RoutingConfig, type UsageRecord } from './router';
import { MockProvider, type Script } from './providers/mock';
import { OpenAiCompatibleProvider } from './providers/openai-compatible';
import { VnptProvider } from './providers/vnpt';
import type { ChatRequest, ChatResponse, LlmProvider } from './types';

/** Thứ agent cần từ gateway: gọi in-process (LlmGateway) hay qua HTTP (HttpGatewayClient) đều được. */
export interface ChatGateway {
  chat(req: ChatRequest, plan?: string): Promise<ChatResponse>;
}

/**
 * Dựng gateway từ biến môi trường:
 * - LLM_OPENAI_BASE_URL / LLM_OPENAI_API_KEY / LLM_OPENAI_MODEL: mọi API chuẩn OpenAI (vLLM, Ollama, nhà cung cấp, BYO LLM của khách).
 * - VNPT_LLM_BASE_URL / VNPT_LLM_API_KEY / VNPT_LLM_MODEL / VNPT_LLM_WIRE_FORMAT: khung VNPT.
 * - LLM_CHAIN: thứ tự dự phòng, mặc định "vnpt,openai,mock" (provider chưa cấu hình sẽ bị bỏ qua).
 * - LLM_ROUTING_JSON: ghi đè toàn bộ RoutingConfig (định tuyến theo gói/tenant).
 */
export function gatewayFromEnv(env: NodeJS.ProcessEnv = process.env, opts: { onUsage?: (u: UsageRecord) => void; mockScript?: Script } = {}): LlmGateway {
  const providers: LlmProvider[] = [new MockProvider('mock', opts.mockScript)];
  if (env.LLM_OPENAI_BASE_URL) {
    providers.push(new OpenAiCompatibleProvider({ id: 'openai', baseUrl: env.LLM_OPENAI_BASE_URL, apiKey: env.LLM_OPENAI_API_KEY, defaultModel: env.LLM_OPENAI_MODEL ?? 'gpt-4o-mini' }));
  }
  if (env.VNPT_LLM_BASE_URL) {
    providers.push(new VnptProvider({ baseUrl: env.VNPT_LLM_BASE_URL, apiKey: env.VNPT_LLM_API_KEY, model: env.VNPT_LLM_MODEL, wireFormat: (env.VNPT_LLM_WIRE_FORMAT as 'openai' | 'custom') ?? 'openai' }));
  }
  const known = new Set(providers.map((p) => p.id));
  const chain = (env.LLM_CHAIN ?? 'vnpt,openai,mock').split(',').map((s) => s.trim()).filter((id) => known.has(id));
  const routing: RoutingConfig = env.LLM_ROUTING_JSON ? JSON.parse(env.LLM_ROUTING_JSON) : { system: { default: { providers: chain } } };
  return new LlmGateway({ providers, routing, maskPii: env.LLM_MASK_PII !== 'false', onUsage: opts.onUsage });
}

/** Gọi dịch vụ llm-gateway qua HTTP (khi tách riêng gateway để scale/cách ly khóa API). */
export class HttpGatewayClient implements ChatGateway {
  constructor(private readonly baseUrl: string, private readonly token?: string, private readonly f: typeof fetch = fetch) {}
  async chat(req: ChatRequest, plan?: string): Promise<ChatResponse> {
    const res = await this.f(`${this.baseUrl.replace(/\/$/, '')}/v1/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(this.token ? { authorization: `Bearer ${this.token}` } : {}) },
      body: JSON.stringify({ ...req, plan }),
    });
    if (!res.ok) throw new Error(`llm-gateway ${res.status}: ${await res.text()}`);
    return (await res.json()) as ChatResponse;
  }
}

export function chatGatewayFromEnv(env: NodeJS.ProcessEnv = process.env, opts: { mockScript?: Script } = {}): ChatGateway {
  return env.LLM_GATEWAY_URL ? new HttpGatewayClient(env.LLM_GATEWAY_URL, env.LLM_GATEWAY_TOKEN) : gatewayFromEnv(env, opts);
}
