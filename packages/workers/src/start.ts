import type { FileStore } from '@crm/domain';
import type { Db } from '@crm/db';
import { createDefaultRegistry } from '@crm/integrations';
import type { EventBus } from '@crm/kafka';
import { chatGatewayFromEnv } from '@crm/llm';
import type { Logger } from '@crm/observability';
import { startSalesAgent } from './agent';
import { startLeadScoringAgent } from './lead-agent';
import { startInboxAssist } from './inbox-assist';
import { salesDemoScript } from './demo-script';
import { startOutboxRelay } from './relay';
import { startScheduler } from './scheduler';
import { startSender } from './sender';
import { startInboundMedia } from './inbound-media';
import { startCustomerNotify } from './customer-notify';
import { startSmsSender } from './sms-sender';
import { startEmailSender } from './email-sender';
import { startMarketplaceSync } from './marketplace-sync';
import { startInvoiceIssuer } from './invoice-issuer';
import type { WorkerDeps } from './deps';
import { startWorkflowRunner, startWorkflowTriggers } from './workflow';

export type Role = 'relay' | 'sender' | 'agent' | 'scheduler' | 'workflow';

/** Khởi động các vai trò nền được chọn. Production: mỗi vai trò là một Deployment riêng để scale độc lập. */
export async function startRoles(roles: Role[], base: { db: Db; bus: EventBus; log: Logger; fileStore?: FileStore }) {
  const d: WorkerDeps = { ...base, integrations: createDefaultRegistry(), llm: chatGatewayFromEnv(process.env, { mockScript: salesDemoScript }) };
  const stops: (() => Promise<void>)[] = [];
  if (roles.includes('sender')) { await startSender(d); await startCustomerNotify(d); await startSmsSender(d); await startEmailSender(d); await startInvoiceIssuer(d); await startMarketplaceSync(d); await startInboundMedia(d); }
  if (roles.includes('agent')) { await startSalesAgent(d); await startLeadScoringAgent(d); await startInboxAssist(d); }
  if (roles.includes('workflow')) { await startWorkflowTriggers(d); stops.push(startWorkflowRunner(d).stop); }
  if (roles.includes('relay')) stops.push(startOutboxRelay(d).stop);
  if (roles.includes('scheduler')) stops.push(startScheduler(d.db, d.log).stop);
  base.log.info({ roles }, 'đã khởi động vai trò nền');
  return async () => { await Promise.all(stops.map((s) => s())); };
}
