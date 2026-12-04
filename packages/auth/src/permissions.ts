import type { Role } from '@crm/contracts';

/** Quyền theo dạng <tài nguyên>:<hành động>. */
export const Permissions = [
  'contact:read', 'contact:write', 'contact:delete', 'contact:export',
  'lead:read', 'lead:write', 'deal:read', 'deal:write',
  'order:read', 'order:write', 'payment:read', 'payment:refund',
  'conversation:read', 'conversation:reply',
  'task:read', 'task:write',
  'agent:configure', 'agent:approve', 'agent:read_logs',
  'integration:configure', 'user:manage', 'report:read', 'compliance:manage',
] as const;
export type Permission = (typeof Permissions)[number];

const all = [...Permissions];
const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  owner: all,
  manager: all.filter((p) => p !== 'user:manage' && p !== 'compliance:manage'),
  sales: ['contact:read', 'contact:write', 'lead:read', 'lead:write', 'deal:read', 'deal:write', 'order:read', 'order:write', 'payment:read', 'conversation:read', 'conversation:reply', 'task:read', 'task:write', 'agent:approve', 'report:read'],
  support: ['contact:read', 'contact:write', 'order:read', 'conversation:read', 'conversation:reply', 'task:read', 'task:write', 'agent:approve'],
  accountant: ['contact:read', 'order:read', 'payment:read', 'payment:refund', 'report:read'],
  // Agent AI: thao tác nghiệp vụ, không cấu hình, không xóa, không hoàn tiền.
  agent: ['contact:read', 'contact:write', 'lead:read', 'lead:write', 'deal:read', 'order:read', 'order:write', 'payment:read', 'conversation:read', 'conversation:reply', 'task:read', 'task:write'],
};

export function can(role: Role, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role].includes(permission);
}

export function permissionsOf(role: Role): readonly Permission[] {
  return ROLE_PERMISSIONS[role];
}
