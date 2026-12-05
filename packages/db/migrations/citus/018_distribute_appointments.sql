-- Lịch hẹn, tin gửi khách (core/027): phân tán cùng contacts.
SELECT create_distributed_table('appointments', 'tenant_id', colocate_with => 'contacts');
SELECT create_distributed_table('customer_notifications', 'tenant_id', colocate_with => 'contacts');
