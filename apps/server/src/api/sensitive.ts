import { hasPermission, type Principal } from '@crm/auth';

/** Người dùng có quyền xem trường nhạy cảm (sức khỏe, dị ứng). Agent và dịch vụ nội bộ: không. */
export const canSeeSensitive = (p: Principal): boolean => p.kind === 'user' && hasPermission(p, 'contact:sensitive');
