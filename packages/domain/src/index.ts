import { z } from 'zod';

// Thông điệp lỗi kiểm tra dữ liệu bằng tiếng Việt cho mọi nơi dùng zod (cấu hình toàn cục, dùng chung giữa CJS và ESM).
z.config(z.locales.vi());

export * from './errors';
export * from './phone';
export * from './contacts';
export * from './sales';
export * from './leads';
export * from './deals';
export * from './sales-reports';
export * from './commerce';
export * from './products';
export * from './orders';
export * from './quotes';
export * from './payments';
export * from './conversations';
export * from './consent';
export * from './agents';
export * from './json';
export * from './prefs';
export * from './scope';
export * from './access';
export * from './list';
export * from './audit';
export * from './custom-fields';
export * from './attachments';
export * from './import-export';
export * from './tenants';
export * from './segments';
export * from './companies';
export * from './duplicates';
export * from './privacy';
export * from './workflow-def';
export * from './workflow-engine';
export * from './workflow-templates';
export * from './workflows';
export * from './sales-ai';
