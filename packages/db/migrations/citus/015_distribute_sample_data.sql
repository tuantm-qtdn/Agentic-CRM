-- Dữ liệu mẫu (core/021): phân tán cùng contacts.
SELECT create_distributed_table('sample_batches', 'tenant_id', colocate_with => 'contacts');
SELECT create_distributed_table('sample_records', 'tenant_id', colocate_with => 'contacts');
