export class DomainError extends Error {
  constructor(readonly code: 'not_found' | 'invalid' | 'conflict' | 'forbidden', message: string) {
    super(message);
  }
}
export const notFound = (what: string) => new DomainError('not_found', `Không tìm thấy ${what}`);
export const invalid = (msg: string) => new DomainError('invalid', msg);
