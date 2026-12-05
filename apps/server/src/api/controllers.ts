import { AgentsController } from './agents.controller.js';
import { AdminController } from './admin.controller.js';
import { AutomationController, WorkflowHookController } from './automation.controller.js';
import { AuthController } from './auth.controller.js';
import { CommerceController } from './commerce.controller.js';
import { ChannelOAuthController, ChannelsController, PublicFilesController, WebchatController } from './channels.controller.js';
import { ConversationsController } from './conversations.controller.js';
import { CrmController } from './crm.controller.js';
import { CustomersController } from './customers.controller.js';
import { DataController } from './data.controller.js';
import { IntegrationsController } from './integrations.controller.js';
import { ProvisioningController } from './provisioning.controller.js';
import { PrivacyController, PublicController } from './privacy.controller.js';
import { ProductsController } from './products.controller.js';
import { UnitHoldsController } from './unit-holds.controller.js';
import { TasksController } from './tasks.controller.js';
import { TaskAiController } from './task-ai.controller.js';
import { AppointmentsController, IcalController } from './appointments.controller.js';
import { CallsController } from './calls.controller.js';
import { SmsController } from './sms.controller.js';
import { InboxAiController } from './inbox-ai.controller.js';
import { OrdersController } from './orders.controller.js';
import { PaymentsController } from './payments.controller.js';
import { QuoteAiController } from './quote-ai.controller.js';
import { SalesController, WebFormController } from './sales.controller.js';
import { SettingsController } from './settings.controller.js';

/** Danh sách controller của dịch vụ api; dùng chung cho module và cho việc sinh OpenAPI. */
export const API_CONTROLLERS = [AuthController, AdminController, DataController, CustomersController, CrmController, TaskAiController, TasksController, AppointmentsController, IcalController, CallsController, SmsController, CommerceController, ProductsController, UnitHoldsController, OrdersController, QuoteAiController, PaymentsController, ConversationsController, InboxAiController, ChannelsController, ChannelOAuthController, WebchatController, PublicFilesController, AgentsController, IntegrationsController, SettingsController, ProvisioningController, PrivacyController, PublicController, AutomationController, WorkflowHookController, SalesController, WebFormController];
