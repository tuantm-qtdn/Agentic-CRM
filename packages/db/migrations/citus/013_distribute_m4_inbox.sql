-- M4 (core/019): bảng hộp thư theo tenant phân tán cùng contacts.
SELECT create_distributed_table('conversation_reads', 'tenant_id', colocate_with => 'contacts');
SELECT create_distributed_table('inbox_labels', 'tenant_id', colocate_with => 'contacts');
SELECT create_distributed_table('conversation_labels', 'tenant_id', colocate_with => 'contacts');
SELECT create_distributed_table('canned_responses', 'tenant_id', colocate_with => 'contacts');
SELECT create_distributed_table('inbox_settings', 'tenant_id', colocate_with => 'contacts');
