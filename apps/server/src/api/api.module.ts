import { Module } from '@nestjs/common';
import { AgentsController } from './agents.controller.js';
import { AdminController } from './admin.controller.js';
import { AuthController } from './auth.controller.js';
import { CommerceController } from './commerce.controller.js';
import { ConversationsController } from './conversations.controller.js';
import { CrmController } from './crm.controller.js';
import { IntegrationsController } from './integrations.controller.js';

/** Dịch vụ api: REST cho web/mobile và đối tác (dưới /api/v1). */
@Module({
  controllers: [AuthController, AdminController, CrmController, CommerceController, ConversationsController, AgentsController, IntegrationsController],
})
export class ApiModule {}
