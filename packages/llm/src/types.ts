/** Interface LLM chung (ARCHITECTURE mục 10). Agent chỉ biết các kiểu này, không biết nhà cung cấp. */
export type Role = 'system' | 'user' | 'assistant' | 'tool';

export interface ToolCall { id: string; name: string; arguments: Record<string, unknown> }

export interface Message {
  role: Role;
  content: string;
  toolCalls?: ToolCall[];
  toolCallId?: string;
  name?: string;
}

export interface ToolSpec {
  name: string;
  description: string;
  /** JSON Schema của tham số. */
  parameters: Record<string, unknown>;
}

export type LlmTask = 'agent_chat' | 'classify' | 'summarize' | 'extract' | 'copilot' | 'embed';

export interface ChatRequest {
  tenantId: string;
  task: LlmTask;
  model?: string;
  messages: Message[];
  tools?: ToolSpec[];
  maxTokens?: number;
  temperature?: number;
  timeoutMs?: number;
}

export interface Usage { inputTokens: number; outputTokens: number }

export interface ChatResponse {
  message: Message;
  usage: Usage;
  provider: string;
  model: string;
  finishReason: 'stop' | 'tool_calls' | 'length' | 'error';
}

export interface ModelCapabilities {
  nativeToolCalling: boolean;
  jsonMode: boolean;
  contextWindow: number;
  embeddings: boolean;
  region: 'VN' | 'foreign' | 'on-prem';
}

export interface LlmProvider {
  readonly id: string;
  capabilities(model: string): ModelCapabilities;
  chat(req: ChatRequest): Promise<ChatResponse>;
  embed?(input: { tenantId: string; model?: string; texts: string[] }): Promise<number[][]>;
}

export class LlmNotConfiguredError extends Error {}
