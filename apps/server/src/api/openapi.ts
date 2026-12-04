import { buildOpenApi } from '@crm/nest-common';
import { API_CONTROLLERS } from './controllers.js';

export const API_PREFIX = 'api/v1';

/** Tài liệu OpenAPI của dịch vụ api (dựng từ metadata controller, không cần DB). */
export function apiSpec() {
  return buildOpenApi(API_CONTROLLERS, { title: 'Agentic CRM API', version: '1', prefix: API_PREFIX });
}
