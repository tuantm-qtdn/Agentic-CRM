import type { Role } from '@crm/contracts';

/** Quyền theo dạng <tài nguyên>:<hành động>. */
export const Permissions = [
  'contact:read', 'contact:write', 'contact:delete', 'contact:export', 'contact:import', 'contact:merge', 'contact:sensitive', 'segment:manage', 'campaign:manage',
  'lead:read', 'lead:write', 'deal:read', 'deal:write',
  'order:read', 'order:write', 'product:manage', 'payment:read', 'payment:record', 'payment:refund', 'invoice:view', 'invoice:issue',
  'conversation:read', 'conversation:reply', 'conversation:manage',
  'task:read', 'task:write',
  'ticket:read', 'ticket:write', 'ticket:manage',
  'agent:configure', 'agent:approve', 'agent:read_logs',
  'workflow:read', 'workflow:manage', 'workflow:publish', 'workflow:run',
  'integration:configure', 'user:manage', 'report:read', 'compliance:manage', 'privacy:handle', 'audit:read', 'settings:manage',
] as const;
export type Permission = (typeof Permissions)[number];

const all = [...Permissions];
const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  owner: all,
  // Quản lý: mời/sửa nhân viên vai trò thấp hơn mình (luật ở @crm/domain), không chỉnh cài đặt cửa hàng và vai trò,
  // không xử lý yêu cầu dữ liệu cá nhân của khách (Chủ giao riêng bằng vai trò tùy chỉnh).
  manager: all.filter((p) => p !== 'settings:manage' && p !== 'compliance:manage' && p !== 'privacy:handle'),
  sales: ['workflow:run', 'contact:read', 'contact:write', 'lead:read', 'lead:write', 'deal:read', 'deal:write', 'order:read', 'order:write', 'payment:read', 'payment:record', 'conversation:read', 'conversation:reply', 'task:read', 'task:write', 'ticket:read', 'ticket:write', 'agent:approve', 'report:read'],
  support: ['workflow:run', 'contact:read', 'contact:write', 'order:read', 'conversation:read', 'conversation:reply', 'task:read', 'task:write', 'ticket:read', 'ticket:write', 'agent:approve'],
  accountant: ['contact:read', 'order:read', 'payment:read', 'payment:record', 'payment:refund', 'invoice:view', 'invoice:issue', 'ticket:read', 'report:read'],
  // Agent AI: thao tác nghiệp vụ, không cấu hình, không xóa, không hoàn tiền.
  agent: ['contact:read', 'contact:write', 'lead:read', 'lead:write', 'deal:read', 'order:read', 'order:write', 'payment:read', 'conversation:read', 'conversation:reply', 'task:read', 'task:write', 'ticket:read', 'ticket:write'],
  // Workflow (M18, L01): workflow chạy với quyền của vai trò này, không theo người dựng. Chủ chỉnh được ở màn Vai trò.
  workflow: ['contact:read', 'contact:write', 'lead:read', 'lead:write', 'deal:read', 'deal:write', 'order:read', 'conversation:read', 'conversation:reply', 'task:read', 'task:write', 'ticket:read', 'ticket:write'],
};

/** Phạm vi dữ liệu: toàn cửa hàng, chi nhánh mình, nhóm mình, bản ghi mình phụ trách. */
export type DataScope = 'all' | 'branch' | 'team' | 'own';
export const DataScopes: readonly DataScope[] = ['all', 'branch', 'team', 'own'];

/** Vai trò có sẵn ở mọi tenant: tên hiển thị và phạm vi dữ liệu mặc định. Tenant sửa được quyền và phạm vi (bảng roles). */
export const SYSTEM_ROLES: Record<Role, { name: string; dataScope: DataScope }> = {
  owner: { name: 'Chủ cửa hàng', dataScope: 'all' },
  manager: { name: 'Quản lý', dataScope: 'all' },
  sales: { name: 'Nhân viên bán hàng', dataScope: 'own' },
  support: { name: 'Chăm sóc khách hàng', dataScope: 'all' },
  accountant: { name: 'Kế toán', dataScope: 'all' },
  agent: { name: 'AI Agent', dataScope: 'all' },
  workflow: { name: 'Workflow tự động', dataScope: 'all' },
};

export const isSystemRole = (role: string): role is Role => Object.prototype.hasOwnProperty.call(ROLE_PERMISSIONS, role);
export const isPermission = (p: string): p is Permission => (Permissions as readonly string[]).includes(p);

/** Quyền mặc định của vai trò hệ thống (vai trò lạ: không có quyền). */
export function permissionsOf(role: string): readonly Permission[] {
  return isSystemRole(role) ? ROLE_PERMISSIONS[role] : [];
}

/** Quyền mặc định theo vai trò hệ thống. Người dùng thật dùng `hasPermission` (quyền đã nạp từ DB). */
export function can(role: string, permission: Permission): boolean {
  return permissionsOf(role).includes(permission);
}
