import 'reflect-metadata';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { apiSpec } from './api/openapi.js';

/** Ghi docs/api/openapi.json (chạy: pnpm --filter @crm/server gen:openapi). CI kiểm tra file này luôn mới. */
const out = resolve(process.argv[2] ?? '../../docs/api/openapi.json');
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify(apiSpec(), null, 2) + '\n');
console.log(`Đã ghi ${out}`);
