import pino, { Logger } from 'pino';

/** Các trường không bao giờ được ghi ra log (PII). */
const REDACT = [
  'phone', '*.phone', 'email', '*.email', 'password', '*.password',
  'apiKey', '*.apiKey', 'authorization', 'headers.authorization', 'token', '*.token',
];

export function createLogger(service: string, level = process.env.LOG_LEVEL ?? 'info'): Logger {
  return pino({
    name: service,
    level,
    redact: { paths: REDACT, censor: '[đã ẩn]' },
    base: { service, env: process.env.APP_ENV ?? 'dev' },
    timestamp: pino.stdTimeFunctions.isoTime,
  });
}

export type { Logger };
export * from './metrics';
