-- M13 (core/009): bảng theo tenant phân tán cùng contacts.
SELECT create_distributed_table('data_subject_requests', 'tenant_id', colocate_with => 'contacts');
SELECT create_distributed_table('data_access_logs', 'tenant_id', colocate_with => 'contacts');
