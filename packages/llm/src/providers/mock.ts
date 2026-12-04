import type { ChatRequest, ChatResponse, LlmProvider, Message, ModelCapabilities } from '../types';

/** Provider giả lập có kịch bản: dùng cho test, eval cố định và demo không tốn token. */
export type Script = (req: ChatRequest) => Message;

export class MockProvider implements LlmProvider {
  readonly calls: ChatRequest[] = [];
  constructor(readonly id = 'mock', private readonly script: Script = defaultScript, private readonly failTimes = 0) {}

  capabilities(): ModelCapabilities {
    return { nativeToolCalling: true, jsonMode: true, contextWindow: 100_000, embeddings: false, region: 'on-prem' };
  }

  async chat(req: ChatRequest): Promise<ChatResponse> {
    this.calls.push(req);
    if (this.calls.length <= this.failTimes) throw new Error(`${this.id} lỗi giả lập`);
    const message = this.script(req);
    return { message, usage: { inputTokens: 10, outputTokens: 5 }, provider: this.id, model: 'mock', finishReason: message.toolCalls?.length ? 'tool_calls' : 'stop' };
  }
}

const defaultScript: Script = (req) => {
  const last = [...req.messages].reverse().find((m) => m.role === 'user');
  return { role: 'assistant', content: `Dạ, em đã nhận: "${last?.content ?? ''}". Anh/chị cần em hỗ trợ gì thêm ạ?` };
};
