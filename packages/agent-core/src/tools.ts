import type { AutonomyLevel, RiskLevel } from '@crm/contracts';
import { can, type Permission, type Principal } from '@crm/auth';
import type { ToolSpec } from '@crm/llm';

export interface ToolContext { tenantId: string; principal: Principal; runId: string }

export interface ToolDefinition<A = Record<string, unknown>, R = unknown> {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  risk: RiskLevel;
  permission: Permission;
  execute(args: A, ctx: ToolContext): Promise<R>;
}

export class ToolRegistry {
  private readonly tools = new Map<string, ToolDefinition>();

  register<A, R>(tool: ToolDefinition<A, R>): this {
    this.tools.set(tool.name, tool as unknown as ToolDefinition);
    return this;
  }

  get(name: string): ToolDefinition | undefined {
    return this.tools.get(name);
  }

  /** Danh sách công cụ (tên, rủi ro, quyền) để Agent Studio hiển thị và đặt quy tắc. */
  list(): { name: string; description: string; risk: RiskLevel; permission: Permission }[] {
    return [...this.tools.values()].map((t) => ({ name: t.name, description: t.description, risk: t.risk, permission: t.permission }));
  }

  /** Chỉ đưa cho LLM các tool mà danh tính agent có quyền dùng và không bị chặn trong Agent Studio. */
  specsFor(principal: Principal, allow?: string[], rules?: ToolRuleMap): ToolSpec[] {
    return [...this.tools.values()]
      .filter((t) => can(principal.role, t.permission) && (!allow || allow.includes(t.name)) && rules?.[t.name] !== 'block')
      .map((t) => ({ name: t.name, description: t.description, parameters: t.parameters }));
  }
}

export type PolicyDecision = 'execute' | 'approve' | 'skip_draft' | 'deny';

/** Quy tắc riêng từng công cụ đặt trong Agent Studio: luôn chờ duyệt hoặc không cho dùng. */
export type ToolRule = 'approve' | 'block';
export type ToolRuleMap = Record<string, ToolRule | undefined>;

/**
 * Quyết định cho một lời gọi tool theo mức tự chủ và mức rủi ro (ARCHITECTURE mục 9).
 * - draft: chỉ chạy tool đọc/ghi nội bộ; gửi tin, tiền, xóa thì không chạy (để người gửi bản nháp).
 * - auto_with_approval: tiền và xóa cần người duyệt.
 * - auto: chỉ thao tác xóa cần người duyệt.
 * Quy tắc riêng (`rule`) chỉ siết chặt hơn: "block" thì không dùng, "approve" thì việc đáng lẽ tự làm phải chờ duyệt.
 */
export function decide(autonomy: AutonomyLevel, risk: RiskLevel, hasPermission: boolean, rule?: ToolRule): PolicyDecision {
  if (!hasPermission || autonomy === 'off' || rule === 'block') return 'deny';
  // "Luôn chờ duyệt": chỉ siết chặt hơn mức tự chủ, không nới lỏng (chế độ nháp vẫn chỉ soạn nháp)
  if (rule === 'approve' && risk !== 'read') {
    const base = decide(autonomy, risk, hasPermission);
    return base === 'execute' ? 'approve' : base;
  }
  if (risk === 'read' || risk === 'write') return 'execute';
  if (autonomy === 'draft') return 'skip_draft';
  if (autonomy === 'auto_with_approval') return risk === 'send' ? 'execute' : 'approve';
  return risk === 'destructive' ? 'approve' : 'execute';
}
