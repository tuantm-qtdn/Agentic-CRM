import { ArgumentsHost, Catch, HttpException, type ExceptionFilter } from '@nestjs/common';
import { DomainError } from '@crm/domain';
import { ZodError } from 'zod';

const STATUS: Record<string, number> = { not_found: 404, invalid: 400, conflict: 409, forbidden: 403 };

/** Chuyển lỗi nghiệp vụ và lỗi kiểm tra dữ liệu thành HTTP có thông điệp tiếng Việt. */
@Catch()
export class AllErrorsFilter implements ExceptionFilter {
  constructor(private readonly log?: { error: (o: unknown, m?: string) => void }) {}

  catch(err: unknown, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse();
    if (err instanceof HttpException) { res.status(err.getStatus()).json({ error: err.message, details: err.getResponse() }); return; }
    if (err instanceof DomainError) { res.status(STATUS[err.code] ?? 400).json({ error: err.message, code: err.code }); return; }
    if (err instanceof ZodError) { res.status(400).json({ error: 'Dữ liệu không hợp lệ', issues: err.issues }); return; }
    this.log?.error({ err }, 'lỗi không xử lý');
    res.status(500).json({ error: 'Lỗi hệ thống' });
  }
}
