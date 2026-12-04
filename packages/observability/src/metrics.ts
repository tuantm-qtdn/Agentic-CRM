import { Counter, Gauge, Histogram, Registry, collectDefaultMetrics } from 'prom-client';

/**
 * Chỉ số Prometheus dùng chung (một registry mỗi tiến trình).
 * Tên theo quy ước Prometheus; nhãn chỉ dùng giá trị ít biến thiên (route mẫu, không phải URL thật).
 */
export const registry = new Registry();
let defaultsOn = false;

export function initMetrics(service: string) {
  registry.setDefaultLabels({ service });
  if (!defaultsOn) { collectDefaultMetrics({ register: registry }); defaultsOn = true; }
}

export const httpDuration = new Histogram({
  name: 'crm_http_request_duration_seconds',
  help: 'Thời gian xử lý request HTTP',
  labelNames: ['method', 'route', 'status'] as const,
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
  registers: [registry],
});

export const httpErrors = new Counter({
  name: 'crm_http_errors_total',
  help: 'Số request lỗi 5xx',
  labelNames: ['method', 'route'] as const,
  registers: [registry],
});

export const clientErrors = new Counter({
  name: 'crm_client_errors_total',
  help: 'Số lỗi giao diện web gửi về',
  registers: [registry],
});

export const outboxPending = new Gauge({
  name: 'crm_outbox_pending',
  help: 'Số sự kiện outbox chưa phát',
  registers: [registry],
});

export const outboxOldestSeconds = new Gauge({
  name: 'crm_outbox_oldest_pending_seconds',
  help: 'Tuổi (giây) của sự kiện outbox chưa phát lâu nhất',
  registers: [registry],
});
