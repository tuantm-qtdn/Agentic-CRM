import { RequestMethod, SetMetadata, type Type } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants.js';
import { z } from 'zod';
import { PERMISSION, PUBLIC } from './auth.js';

const APIDOC = 'crm:apidoc';

export interface ApiDocMeta {
  /** Mô tả ngắn, tiếng Việt. */
  summary: string;
  /** Tham số query (mỗi thuộc tính thành một tham số). */
  query?: z.ZodObject;
  body?: z.ZodType;
  response?: z.ZodType;
  /** Mã HTTP khi thành công, mặc định 200 (GET) hoặc 201 (POST). */
  status?: number;
}

/** Mô tả endpoint cho OpenAPI. Schema zod ở đây cũng là schema dùng để parse, nên tài liệu không lệch với code. */
export const ApiDoc = (meta: ApiDocMeta) => SetMetadata(APIDOC, meta);

/** Trang kết quả chuẩn `{ items, total, page, pageSize }` cho danh sách phân trang phía server. */
export const PageOf = <T extends z.ZodType>(item: T) =>
  z.object({ items: z.array(item), total: z.number().int(), page: z.number().int(), pageSize: z.number().int() });

const ApiErrorSchema = {
  type: 'object',
  required: ['error', 'code'],
  properties: {
    error: { type: 'string', description: 'Thông điệp tiếng Việt, hiển thị được cho người dùng' },
    code: { type: 'string', enum: ['invalid', 'unauthorized', 'forbidden', 'not_found', 'conflict', 'rate_limited', 'internal'] },
    issues: { type: 'array', items: { type: 'object', required: ['path', 'message'], properties: { path: { type: 'string' }, message: { type: 'string' } } } },
  },
};

const METHODS: Partial<Record<RequestMethod, string>> = {
  [RequestMethod.GET]: 'get', [RequestMethod.POST]: 'post', [RequestMethod.PUT]: 'put',
  [RequestMethod.PATCH]: 'patch', [RequestMethod.DELETE]: 'delete',
};

const schemaOf = (s: z.ZodType, io: 'input' | 'output') => {
  const { $schema: _, ...rest } = z.toJSONSchema(s, { io, unrepresentable: 'any' }) as Record<string, unknown>;
  return rest;
};

const join = (...parts: string[]) => '/' + parts.flatMap((p) => p.split('/')).filter(Boolean).join('/');

/** Dựng tài liệu OpenAPI 3.1 từ metadata của controller Nest (đường dẫn, phương thức, quyền, @ApiDoc). */
export function buildOpenApi(controllers: Type[], opts: { title: string; version: string; prefix?: string }) {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const ctrl of controllers) {
    const base = [Reflect.getMetadata(PATH_METADATA, ctrl) ?? ''].flat()[0] as string;
    const tag = ctrl.name.replace(/Controller$/, '');
    const proto = ctrl.prototype as Record<string, unknown>;
    for (const key of Object.getOwnPropertyNames(proto)) {
      const handler = proto[key];
      if (key === 'constructor' || typeof handler !== 'function') continue;
      const method = METHODS[Reflect.getMetadata(METHOD_METADATA, handler) as RequestMethod];
      const sub = Reflect.getMetadata(PATH_METADATA, handler) as string | string[] | undefined;
      if (!method || sub === undefined) continue;
      const path = join(opts.prefix ?? '', base, [sub].flat()[0]!).replace(/:([A-Za-z_]+)/g, '{$1}');
      const doc = Reflect.getMetadata(APIDOC, handler) as ApiDocMeta | undefined;
      const isPublic = Reflect.getMetadata(PUBLIC, handler) ?? Reflect.getMetadata(PUBLIC, ctrl);
      const perm = (Reflect.getMetadata(PERMISSION, handler) ?? Reflect.getMetadata(PERMISSION, ctrl)) as string | undefined;

      const parameters: unknown[] = [...path.matchAll(/\{([A-Za-z_]+)\}/g)].map((m) => ({ name: m[1], in: 'path', required: true, schema: { type: 'string' } }));
      if (doc?.query) {
        const js = schemaOf(doc.query, 'input') as { properties?: Record<string, { description?: string }>; required?: string[] };
        for (const [name, schema] of Object.entries(js.properties ?? {})) {
          parameters.push({ name, in: 'query', required: js.required?.includes(name) ?? false, schema, ...(schema.description ? { description: schema.description } : {}) });
        }
      }
      const status = String(doc?.status ?? (method === 'post' ? 201 : 200));
      const op: Record<string, unknown> = {
        operationId: `${tag[0]!.toLowerCase()}${tag.slice(1)}_${key}`,
        tags: [tag],
        summary: doc?.summary ?? key,
        ...(perm ? { description: `Quyền cần có: \`${perm}\``, 'x-permission': perm } : {}),
        ...(isPublic ? { security: [] } : {}),
        ...(parameters.length ? { parameters } : {}),
        ...(doc?.body ? { requestBody: { required: true, content: { 'application/json': { schema: schemaOf(doc.body, 'input') } } } } : {}),
        responses: {
          [status]: doc?.response
            ? { description: 'Thành công', content: { 'application/json': { schema: schemaOf(doc.response, 'output') } } }
            : { description: 'Thành công' },
          default: { description: 'Lỗi', content: { 'application/json': { schema: { $ref: '#/components/schemas/ApiError' } } } },
        },
      };
      (paths[path] ??= {})[method] = op;
    }
  }
  const sorted = Object.fromEntries(Object.entries(paths).sort(([a], [b]) => a.localeCompare(b)));
  return {
    openapi: '3.1.0',
    info: { title: opts.title, version: opts.version },
    servers: [{ url: '/' }],
    security: [{ bearer: [] }],
    components: {
      securitySchemes: { bearer: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } },
      schemas: { ApiError: ApiErrorSchema },
    },
    paths: sorted,
  };
}
