-- Cuộc gọi (core/028): phân tán cùng contacts.
SELECT create_distributed_table('calls', 'tenant_id', colocate_with => 'contacts');
