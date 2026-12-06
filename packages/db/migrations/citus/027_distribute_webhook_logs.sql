-- Nhật ký webhook (core/038): phân tán theo tenant.
SELECT create_distributed_table('webhook_logs', 'tenant_id', colocate_with => 'contacts');
