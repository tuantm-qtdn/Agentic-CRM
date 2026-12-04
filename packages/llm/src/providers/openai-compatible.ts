import type { ChatRequest, ChatResponse, LlmProvider, Message, ModelCapabilities, ToolCall } from '../types';

export interface OpenAiCompatibleOptions {
  id?: string;
  baseUrl: string;
  apiKey?: string;
  defaultModel: string;
  region?: ModelCapabilities['region'];
  nativeToolCalling?: boolean;
  fetch?: typeof fetch;
  extraHeaders?: Record<string, string>;
}

/** Chuẩn OpenAI Chat Completions: phủ vLLM, Ollama và nhiều nhà cung cấp. Đây là đường chạy thật của MVP. */
export class OpenAiCompatibleProvider implements LlmProvider {
  readonly id: string;
  constructor(private readonly o: OpenAiCompatibleOptions) {
    this.id = o.id ?? 'openai-compatible';
  }

  capabilities(): ModelCapabilities {
    return { nativeToolCalling: this.o.nativeToolCalling ?? true, jsonMode: true, contextWindow: 32_000, embeddings: true, region: this.o.region ?? 'foreign' };
  }

  async chat(req: ChatRequest): Promise<ChatResponse> {
    const f = this.o.fetch ?? fetch;
    const model = req.model ?? this.o.defaultModel;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), req.timeoutMs ?? 30_000);
    try {
      const res = await f(`${this.o.baseUrl.replace(/\/$/, '')}/chat/completions`, {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'content-type': 'application/json',
          ...(this.o.apiKey ? { authorization: `Bearer ${this.o.apiKey}` } : {}),
          ...this.o.extraHeaders,
        },
        body: JSON.stringify({
          model,
          messages: req.messages.map(toWire),
          tools: req.tools?.length ? req.tools.map((t) => ({ type: 'function', function: t })) : undefined,
          max_tokens: req.maxTokens,
          temperature: req.temperature,
        }),
      });
      if (!res.ok) throw new Error(`${this.id} HTTP ${res.status}: ${await res.text().catch(() => '')}`);
      const body = (await res.json()) as WireResponse;
      const choice = body.choices[0];
      const toolCalls: ToolCall[] | undefined = choice.message.tool_calls?.map((tc) => ({
        id: tc.id,
        name: tc.function.name,
        arguments: safeJson(tc.function.arguments),
      }));
      return {
        message: { role: 'assistant', content: choice.message.content ?? '', toolCalls },
        usage: { inputTokens: body.usage?.prompt_tokens ?? 0, outputTokens: body.usage?.completion_tokens ?? 0 },
        provider: this.id,
        model,
        finishReason: toolCalls?.length ? 'tool_calls' : choice.finish_reason === 'length' ? 'length' : 'stop',
      };
    } finally {
      clearTimeout(timer);
    }
  }
}

interface WireResponse {
  choices: { finish_reason: string; message: { content: string | null; tool_calls?: { id: string; function: { name: string; arguments: string } }[] } }[];
  usage?: { prompt_tokens: number; completion_tokens: number };
}

function toWire(m: Message): Record<string, unknown> {
  if (m.role === 'tool') return { role: 'tool', tool_call_id: m.toolCallId, content: m.content };
  if (m.toolCalls?.length) {
    return {
      role: 'assistant',
      content: m.content || null,
      tool_calls: m.toolCalls.map((t) => ({ id: t.id, type: 'function', function: { name: t.name, arguments: JSON.stringify(t.arguments) } })),
    };
  }
  return { role: m.role, content: m.content };
}

function safeJson(s: string): Record<string, unknown> {
  try { return JSON.parse(s) as Record<string, unknown>; } catch { return {}; }
}
