import { Module } from '@nestjs/common';
import { API_CONTROLLERS } from './controllers.js';
import { DocsController } from './docs.controller.js';

/** Dịch vụ api: REST cho web/mobile và đối tác (dưới /api/v1). */
@Module({
  controllers: [...API_CONTROLLERS, DocsController],
})
export class ApiModule {}
