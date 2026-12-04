/** Vai trò mặc định (M1). Quyền chi tiết nằm trong @crm/auth. */
export const Roles = ['owner', 'manager', 'sales', 'support', 'accountant', 'agent', 'workflow'] as const;
export type Role = (typeof Roles)[number];

/** Mức rủi ro của tool agent (ARCHITECTURE mục 9). */
export const RiskLevels = ['read', 'write', 'send', 'money', 'destructive'] as const;
export type RiskLevel = (typeof RiskLevels)[number];

/** Mức tự chủ của agent. */
export const AutonomyLevels = ['off', 'draft', 'auto_with_approval', 'auto'] as const;
export type AutonomyLevel = (typeof AutonomyLevels)[number];
