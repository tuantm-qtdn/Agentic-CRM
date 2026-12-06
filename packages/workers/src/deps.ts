import type { FileStore } from '@crm/domain';
import type { Db } from '@crm/db';
import type { EventBus } from '@crm/kafka';
import type { IntegrationRegistry } from '@crm/integrations';
import type { ChatGateway } from '@crm/llm';
import type { Logger } from '@crm/observability';

export interface WorkerDeps {
  db: Db;
  bus: EventBus;
  log: Logger;
  integrations: IntegrationRegistry;
  llm: ChatGateway;
  /** Kho tệp (M12c: tệp khách gửi qua WhatsApp, Telegram). Không truyền thì lưu trong Postgres. */
  fileStore?: FileStore;
}

/** Vòng lặp nền có thể dừng êm (SIGTERM từ K8s). */
export function loop(name: string, log: Logger, fn: () => Promise<number>, idleMs: number): { stop: () => Promise<void> } {
  let running = true;
  const done = (async () => {
    while (running) {
      let n = 0;
      try { n = await fn(); } catch (err) { log.error({ err }, `${name} lỗi`); }
      if (n === 0 && running) await new Promise((r) => setTimeout(r, idleMs));
    }
  })();
  return { stop: async () => { running = false; await done; } };
}
