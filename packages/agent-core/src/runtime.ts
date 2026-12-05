import type { AutonomyLevel } from '@crm/contracts';
import { can, type Principal } from '@crm/auth';
import type { ChatGateway, LlmTask, Message, ToolCall } from '@crm/llm';
import { decide, type ToolRegistry, type ToolRuleMap } from './tools';

export interface AgentStep {
  seq: number;
  kind: 'llm' | 'tool' | 'approval' | 'final';
  name?: string;
  input?: unknown;
  output?: unknown;
}

export interface RunInput {
  runId: string;
  tenantId: string;
  principal: Principal;
  autonomy: AutonomyLevel;
  systemPrompt: string;
  messages: Message[];
  task?: LlmTask;
  allowTools?: string[];
  maxSteps?: number;
  plan?: string;
  /** Quy tắc riêng từng công cụ (Agent Studio). */
  toolRules?: ToolRuleMap;
  /** Chạy thử trong Studio: mọi việc gửi khách, tiền, xóa đều không thực thi (như chế độ nháp). */
  dryRun?: boolean;
}

export interface RunResult {
  status: 'completed' | 'draft' | 'waiting_approval' | 'handed_off' | 'off';
  reply?: string;
  pendingApproval?: { tool: string; args: Record<string, unknown>; risk: string };
  steps: AgentStep[];
  usage: { inputTokens: number; outputTokens: number };
  provider?: string;
}

/**
 * Vòng lặp agent: gọi LLM → nếu có tool call thì kiểm tra chính sách → thực thi/duyệt → lặp lại.
 * Không phụ thuộc nhà cung cấp LLM; mọi bước được trả về để ghi nhật ký (agent_steps).
 */
export async function runAgent(gw: ChatGateway, tools: ToolRegistry, input: RunInput): Promise<RunResult> {
  const steps: AgentStep[] = [];
  const usage = { inputTokens: 0, outputTokens: 0 };
  if (input.autonomy === 'off') return { status: 'off', steps, usage };

  const specs = tools.specsFor(input.principal, input.allowTools, input.toolRules);
  const convo: Message[] = [{ role: 'system', content: input.systemPrompt }, ...input.messages];
  let draft = false;
  let provider: string | undefined;
  const max = input.maxSteps ?? 8;

  for (let i = 0; i < max; i++) {
    let res;
    try {
      res = await gw.chat({ tenantId: input.tenantId, task: input.task ?? 'agent_chat', messages: convo, tools: specs }, input.plan);
    } catch (err) {
      steps.push({ seq: steps.length, kind: 'final', name: 'handoff', output: (err as Error).message });
      return { status: 'handed_off', steps, usage, provider };
    }
    provider = res.provider;
    usage.inputTokens += res.usage.inputTokens;
    usage.outputTokens += res.usage.outputTokens;
    steps.push({ seq: steps.length, kind: 'llm', output: { content: res.message.content, toolCalls: res.message.toolCalls } });
    convo.push(res.message);

    const calls: ToolCall[] = res.message.toolCalls ?? [];
    if (calls.length === 0) {
      steps.push({ seq: steps.length, kind: 'final', output: res.message.content });
      return { status: draft ? 'draft' : 'completed', reply: res.message.content, steps, usage, provider };
    }

    for (const call of calls) {
      const tool = tools.get(call.name);
      let decision = tool ? decide(input.autonomy, tool.risk, can(input.principal.role, tool.permission), input.toolRules?.[call.name]) : 'deny';
      // Chạy thử: chỉ cho đọc; ghi, gửi, tiền đều ghi lại là "sẽ làm" mà không thực thi
      if (input.dryRun && decision !== 'deny' && tool!.risk !== 'read') decision = 'skip_draft';
      if (decision === 'approve') {
        steps.push({ seq: steps.length, kind: 'approval', name: call.name, input: call.arguments });
        return { status: 'waiting_approval', pendingApproval: { tool: call.name, args: call.arguments, risk: tool!.risk }, steps, usage, provider };
      }
      let output: unknown;
      if (decision === 'execute') {
        try {
          output = await tool!.execute(call.arguments, { tenantId: input.tenantId, principal: input.principal, runId: input.runId });
        } catch (err) {
          output = { error: (err as Error).message };
        }
      } else if (decision === 'skip_draft') {
        draft = true;
        output = { skipped: input.dryRun ? 'Chạy thử: không thực thi, chỉ ghi lại việc agent định làm.' : 'Chế độ nháp: không thực thi, nhân viên sẽ xem và gửi.' };
      } else {
        output = { error: `Không được phép dùng công cụ ${call.name}` };
      }
      steps.push({ seq: steps.length, kind: 'tool', name: call.name, input: call.arguments, output });
      convo.push({ role: 'tool', toolCallId: call.id, name: call.name, content: JSON.stringify(output) });
    }
  }
  steps.push({ seq: steps.length, kind: 'final', name: 'max_steps' });
  return { status: 'handed_off', steps, usage, provider };
}
