import { ArgumentsHost, Catch, HttpException, type ExceptionFilter } from '@nestjs/common';
import { DomainError } from '@crm/domain';
import { ZodError } from 'zod';

/**
 * Định dạng lỗi thống nhất của mọi API:
 *   { error: string (tiếng Việt, hiển thị được), code: ErrorCode, issues?: { path, message }[] }
 * Web chỉ cần đọc `error` để báo, `code` để rẽ nhánh, `issues` để gắn lỗi vào ô nhập.
 */
export type ErrorCode = 'invalid' | 'unauthorized' | 'forbidden' | 'not_found' | 'conflict' | 'rate_limited' | 'internal';
export interface ApiError { error: string; code: ErrorCode; issues?: { path: string; message: string }[]; requestId?: string }

const DOMAIN_STATUS: Record<string, number> = { not_found: 404, invalid: 400, conflict: 409, forbidden: 403 };
const HTTP_CODE: Record<number, ErrorCode> = { 400: 'invalid', 401: 'unauthorized', 403: 'forbidden', 404: 'not_found', 409: 'conflict', 422: 'invalid', 429: 'rate_limited' };
const HTTP_MSG: Record<number, string> = { 401: 'Chưa đăng nhập', 403: 'Không có quyền', 404: 'Không tìm thấy', 429: 'Thao tác quá nhanh, thử lại sau' };

export function toApiError(err: unknown): { status: number; body: ApiError } | null {
  if (err instanceof HttpException) {
    const status = err.getStatus();
    const raw = err.getResponse();
    const msg = typeof raw === 'string' ? raw : (raw as { message?: unknown }).message;
    const text = typeof msg === 'string' && /[^\x00-\x7F]/.test(msg) ? msg : HTTP_MSG[status] ?? 'Yêu cầu không hợp lệ';
    return { status, body: { error: text, code: HTTP_CODE[status] ?? (status >= 500 ? 'internal' : 'invalid') } };
  }
  if (err instanceof DomainError) {
    // Lỗi nghiệp vụ có danh sách chi tiết (ví dụ lỗi cấu hình từng bước workflow): path = mã bước
    const list = (err as { issues?: { nodeId?: string; path?: string; message: string }[] }).issues;
    const issues = Array.isArray(list) ? list.map((i) => ({ path: i.path ?? i.nodeId ?? '', message: i.message })) : undefined;
    return { status: DOMAIN_STATUS[err.code] ?? 400, body: { error: err.message, code: err.code, ...(issues ? { issues } : {}) } };
  }
  if (err instanceof ZodError) {
    const issues = err.issues.map((i) => ({ path: i.path.join('.'), message: i.message }));
    const first = issues[0];
    return { status: 400, body: { error: first ? `Dữ liệu không hợp lệ${first.path ? ` (${first.path})` : ''}: ${first.message}` : 'Dữ liệu không hợp lệ', code: 'invalid', issues } };
  }
  // Trùng khoá duy nhất trong Postgres.
  const pg = (err as { code?: string } | null)?.code;
  if (pg === '23505') return { status: 409, body: { error: 'Dữ liệu đã tồn tại', code: 'conflict' } };
  if (pg === '22P02') return { status: 400, body: { error: 'Mã hoặc giá trị không đúng định dạng', code: 'invalid' } };
  if (pg === '23503') return { status: 400, body: { error: 'Dữ liệu tham chiếu không tồn tại', code: 'invalid' } };
  return null;
}

/** Chuyển lỗi nghiệp vụ và lỗi kiểm tra dữ liệu thành HTTP có thông điệp tiếng Việt. */
@Catch()
export class AllErrorsFilter implements ExceptionFilter {
  constructor(private readonly log?: { error: (o: unknown, m?: string) => void }) {}

  catch(err: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const res = http.getResponse();
    const reqId = (http.getRequest() as { id?: string })?.id;
    const mapped = toApiError(err);
    if (mapped) { res.status(mapped.status).json(mapped.body); return; }
    this.log?.error({ err, reqId }, 'lỗi không xử lý');
    // Trả mã request để người dùng báo lại, đội vận hành tra log theo mã này.
    res.status(500).json({ error: reqId ? `Lỗi hệ thống (mã ${reqId.slice(0, 8)})` : 'Lỗi hệ thống', code: 'internal', requestId: reqId } satisfies ApiError);
  }
}
