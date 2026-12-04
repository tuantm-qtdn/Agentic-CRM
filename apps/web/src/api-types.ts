import type { paths } from './api-schema'

/**
 * Kiểu dữ liệu API sinh từ OpenAPI (docs/api/openapi.json → src/api-schema.d.ts, lệnh `pnpm gen:api`).
 * Ví dụ: ApiData<'/api/v1/contacts', 'get'> là kiểu phản hồi 200 của GET /contacts.
 */
type Method = 'get' | 'post' | 'put' | 'patch' | 'delete'
type Op<P extends keyof paths, M extends Method> = NonNullable<paths[P][M]>
type Ok<R> = R extends { 200: infer A } ? A : R extends { 201: infer B } ? B : never
type Json<R> = R extends { content: { 'application/json': infer J } } ? J : unknown

export type ApiData<P extends keyof paths, M extends Method> = Op<P, M> extends { responses: infer R } ? Json<Ok<R>> : never
export type ApiBody<P extends keyof paths, M extends Method> = Op<P, M> extends { requestBody?: { content: { 'application/json': infer B } } } ? B : never
export type ApiQuery<P extends keyof paths, M extends Method> = Op<P, M> extends { parameters: { query?: infer Q } } ? NonNullable<Q> : never
