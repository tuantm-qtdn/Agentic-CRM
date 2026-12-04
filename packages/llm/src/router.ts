import { maskPii, unmaskPii } from './pii';
import type { ChatRequest, ChatResponse, LlmProvider, LlmTask } from './types';

/** Cấu hình định tuyến 3 cấp: hệ thống → gói → tenant; trong mỗi cấp chọn theo tác vụ. */
export interface RouteRule { providers: string[]; model?: string }
export interface RoutingConfig {
  system: Partial<Record<LlmTask | 'default', RouteRule>>;
  plans?: Record<string, Partial<Record<LlmTask | 'default', RouteRule>>>;
  tenants?: Record<string, Partial<Record<LlmTask | 'default', RouteRule>>>;
}

export interface UsageRecord { tenantId: string; task: LlmTask; provider: string; model: string; inputTokens: number; outputTokens: number; ms: number; ok: boolean }

export interface GatewayOptions {
  providers: LlmProvider[];
  routing: RoutingConfig;
  maskPii?: boolean;
  onUsage?: (u: UsageRecord) => void;
  /** Số lỗi liên tiếp để mở circuit breaker và thời gian mở. */
  breakerThreshold?: number;
  breakerCooldownMs?: number;
  now?: () => number;
}

interface Breaker { failures: number; openUntil: number }

/**
 * LLM Gateway: che PII → định tuyến → thử lần lượt theo chuỗi dự phòng (có circuit breaker) → đếm token.
 */
export class LlmGateway {
  private readonly providers = new Map<string, LlmProvider>();
  private readonly breakers = new Map<string, Breaker>();

  constructor(private readonly o: GatewayOptions) {
    for (const p of o.providers) this.providers.set(p.id, p);
  }

  resolve(tenantId: string, task: LlmTask, plan?: string): RouteRule {
    const pick = (lvl?: Partial<Record<LlmTask | 'default', RouteRule>>) => lvl?.[task] ?? lvl?.default;
    const rule = pick(this.o.routing.tenants?.[tenantId]) ?? pick(plan ? this.o.routing.plans?.[plan] : undefined) ?? pick(this.o.routing.system);
    if (!rule) throw new Error(`Không có tuyến LLM cho tác vụ ${task}`);
    return rule;
  }

  async chat(req: ChatRequest, plan?: string): Promise<ChatResponse> {
    const rule = this.resolve(req.tenantId, req.task, plan);
    const now = this.o.now ?? Date.now;
    const map = new Map<string, string>();
    const masked: ChatRequest = this.o.maskPii === false ? req : {
      ...req,
      messages: req.messages.map((m) => ({ ...m, content: maskPii(m.content, map).text })),
    };
    const errors: string[] = [];
    for (const id of rule.providers) {
      const provider = this.providers.get(id);
      if (!provider) { errors.push(`${id}: chưa đăng ký`); continue; }
      const b = this.breakers.get(id) ?? { failures: 0, openUntil: 0 };
      if (b.openUntil > now()) { errors.push(`${id}: circuit mở`); continue; }
      const started = now();
      try {
        const res = await provider.chat({ ...masked, model: rule.model ?? req.model });
        this.breakers.set(id, { failures: 0, openUntil: 0 });
        this.o.onUsage?.({ tenantId: req.tenantId, task: req.task, provider: id, model: res.model, inputTokens: res.usage.inputTokens, outputTokens: res.usage.outputTokens, ms: now() - started, ok: true });
        const content = unmaskPii(res.message.content, map);
        const toolCalls = res.message.toolCalls?.map((tc) => ({ ...tc, arguments: JSON.parse(unmaskPii(JSON.stringify(tc.arguments), map)) as Record<string, unknown> }));
        return { ...res, message: { ...res.message, content, toolCalls } };
      } catch (err) {
        b.failures += 1;
        if (b.failures >= (this.o.breakerThreshold ?? 5)) b.openUntil = now() + (this.o.breakerCooldownMs ?? 30_000);
        this.breakers.set(id, b);
        this.o.onUsage?.({ tenantId: req.tenantId, task: req.task, provider: id, model: rule.model ?? '', inputTokens: 0, outputTokens: 0, ms: now() - started, ok: false });
        errors.push(`${id}: ${(err as Error).message}`);
      }
    }
    throw new Error(`Mọi LLM trong chuỗi đều lỗi: ${errors.join('; ')}`);
  }
}
