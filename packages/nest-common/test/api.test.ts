import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import { Controller, Get, NotFoundException, Param, Post, UnauthorizedException } from '@nestjs/common';
import { invalid } from '@crm/domain';
import { z } from 'zod';
import { ApiDoc, buildOpenApi, PageOf, Public, RequirePermission, toApiError } from '../src/index.js';

describe('định dạng lỗi thống nhất', () => {
  it('lỗi kiểm tra dữ liệu có issues theo từng trường, thông điệp tiếng Việt', () => {
    const r = z.object({ email: z.string().email() }).safeParse({ email: 'x' });
    const e = toApiError(r.error)!;
    expect(e.status).toBe(400);
    expect(e.body.code).toBe('invalid');
    expect(e.body.issues?.[0]?.path).toBe('email');
    expect(e.body.issues?.[0]?.message).toMatch(/không hợp lệ/i);
  });
  it('ánh xạ lỗi nghiệp vụ, HTTP và trùng khóa', () => {
    expect(toApiError(invalid('Sai'))).toEqual({ status: 400, body: { error: 'Sai', code: 'invalid' } });
    expect(toApiError(new NotFoundException())?.body).toEqual({ error: 'Không tìm thấy', code: 'not_found' });
    expect(toApiError(new UnauthorizedException('Tài khoản đã bị khóa'))?.body).toEqual({ error: 'Tài khoản đã bị khóa', code: 'unauthorized' });
    expect(toApiError(Object.assign(new Error('dup'), { code: '23505' }))?.status).toBe(409);
    expect(toApiError(Object.assign(new Error('uuid'), { code: '22P02' }))?.status).toBe(400);
    expect(toApiError(new Error('lạ'))).toBeNull();
  });
});

describe('sinh OpenAPI từ controller', () => {
  @Controller('things')
  class ThingsController {
    @Get() @RequirePermission('contact:read')
    @ApiDoc({ summary: 'Danh sách', query: z.object({ page: z.coerce.number().default(1) }), response: PageOf(z.object({ id: z.string() })) })
    list() { return []; }

    @Post(':id/do') @Public()
    @ApiDoc({ summary: 'Làm', body: z.object({ x: z.number() }) })
    act(@Param('id') _id: string) { return {}; }
  }

  it('có đường dẫn, tham số, quyền, body và schema phản hồi', () => {
    const spec = buildOpenApi([ThingsController], { title: 't', version: '1', prefix: 'api/v1' });
    const list = (spec.paths['/api/v1/things'] as any).get;
    expect(list['x-permission']).toBe('contact:read');
    expect(list.parameters[0]).toMatchObject({ name: 'page', in: 'query', required: false });
    expect(list.responses['200'].content['application/json'].schema.properties.items.type).toBe('array');
    const act = (spec.paths['/api/v1/things/{id}/do'] as any).post;
    expect(act.security).toEqual([]);
    expect(act.parameters[0]).toMatchObject({ name: 'id', in: 'path', required: true });
    expect(act.requestBody.content['application/json'].schema.required).toEqual(['x']);
  });
});

import { environmentProblems, loadConfig } from '../src/config.js';

describe('cấu hình theo môi trường', () => {
  const base = { DATABASE_URL: 'postgres://x' };
  it('dev chạy được với đăng nhập dev', () => {
    expect(loadConfig({ ...base, AUTH_DEV_SECRET: 's' }).APP_ENV).toBe('dev');
  });
  it('production chặn cấu hình nguy hiểm và nêu đủ lý do', () => {
    expect(() => loadConfig({ ...base, APP_ENV: 'production', AUTH_DEV_SECRET: 's', SEED_DEMO: 'true' })).toThrow(/OIDC[\s\S]*đăng nhập dev[\s\S]*seed[\s\S]*METRICS_TOKEN[\s\S]*CORS/);
  });
  it('production đúng chuẩn thì không còn lỗi', () => {
    const ok = loadConfig({ ...base, APP_ENV: 'production', OIDC_JWKS_URL: 'https://id/jwks', METRICS_TOKEN: 'm', CORS_ORIGINS: 'https://crm.vidu.vn', FILE_STORE: 's3', UNSUBSCRIBE_SECRET: 'khoa-ky-link-huy-tin-0123' });
    expect(environmentProblems(ok)).toEqual([]);
  });
  it('staging nghiêm như production về đăng nhập và seed, nhưng cho lưu tệp ở Postgres', () => {
    const p = environmentProblems({ ...loadConfig({ ...base, AUTH_DEV_SECRET: 's' }), APP_ENV: 'staging' });
    expect(p.join(' ')).toMatch(/OIDC/);
    expect(p.join(' ')).not.toMatch(/S3/);
  });
  it('llm-gateway ngoài dev bắt buộc LLM_GATEWAY_TOKEN', () => {
    const demo = { ...base, APP_ENV: 'demo', AUTH_DEV_SECRET: 's' };
    expect(() => loadConfig({ ...demo, SERVICES: 'api,llm-gateway' })).toThrow(/LLM_GATEWAY_TOKEN/);
    expect(loadConfig({ ...demo, SERVICES: 'llm-gateway', LLM_GATEWAY_TOKEN: 'khoa-gateway-0123456789' }).APP_ENV).toBe('demo');
    // SERVICES=all không còn bật llm-gateway (server gọi LLM trong tiến trình)
    expect(loadConfig({ ...demo, SERVICES: 'all' }).APP_ENV).toBe('demo');
    expect(loadConfig({ ...base, AUTH_DEV_SECRET: 's', SERVICES: 'llm-gateway' }).APP_ENV).toBe('dev');
  });
});
