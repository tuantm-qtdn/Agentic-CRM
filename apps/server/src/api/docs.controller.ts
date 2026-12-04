import { Controller, Get, Header } from '@nestjs/common';
import { Public } from '@crm/nest-common';
import { apiSpec } from './openapi.js';

/** Tài liệu API: /api/v1/openapi.json và trang xem /api/v1/docs. */
@Controller()
export class DocsController {
  private spec?: ReturnType<typeof apiSpec>;

  @Public() @Get('openapi.json')
  openapi() {
    return (this.spec ??= apiSpec());
  }

  @Public() @Get('docs') @Header('Content-Type', 'text/html; charset=utf-8')
  docs() {
    return `<!doctype html><html lang="vi"><head><meta charset="utf-8"><title>Agentic CRM API</title>
<meta name="viewport" content="width=device-width, initial-scale=1"></head><body>
<script id="api-reference" data-url="openapi.json"></script>
<script src="https://cdn.jsdelivr.net/npm/@scalar/api-reference"></script></body></html>`;
  }
}
