import { LlmNotConfiguredError, type ChatRequest, type ChatResponse, type LlmProvider, type ModelCapabilities } from '../types';
import { OpenAiCompatibleProvider } from './openai-compatible';

export interface VnptOptions {
  baseUrl?: string;
  apiKey?: string;
  model?: string;
  /** Nếu API VNPT tương thích OpenAI thì đặt 'openai'; nếu không, viết lớp chuyển đổi riêng tại đây. */
  wireFormat?: 'openai' | 'custom';
  fetch?: typeof fetch;
}

/**
 * KHUNG adapter LLM VNPT. Hiện VNPT chưa có API công khai (04/12/2026).
 * Khi có tài liệu: điền wireFormat/endpoint, viết phần 'custom' nếu cần; agent không phải sửa.
 */
export class VnptProvider implements LlmProvider {
  readonly id = 'vnpt';
  private readonly inner?: OpenAiCompatibleProvider;

  constructor(private readonly o: VnptOptions = {}) {
    if (o.baseUrl && o.wireFormat === 'openai') {
      this.inner = new OpenAiCompatibleProvider({ id: 'vnpt', baseUrl: o.baseUrl, apiKey: o.apiKey, defaultModel: o.model ?? 'default', region: 'VN', fetch: o.fetch });
    }
  }

  capabilities(): ModelCapabilities {
    return { nativeToolCalling: false, jsonMode: false, contextWindow: 8_000, embeddings: false, region: 'VN' };
  }

  async chat(req: ChatRequest): Promise<ChatResponse> {
    if (!this.inner) throw new LlmNotConfiguredError('LLM VNPT chưa được cấu hình (chưa có API)');
    return this.inner.chat(req);
  }
}
