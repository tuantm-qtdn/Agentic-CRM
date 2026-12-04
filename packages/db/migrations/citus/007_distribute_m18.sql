-- M18 (core/010): bảng theo tenant phân tán cùng contacts.
SELECT create_distributed_table('workflows', 'tenant_id', colocate_with => 'contacts');
SELECT create_distributed_table('workflow_versions', 'tenant_id', colocate_with => 'contacts');
SELECT create_distributed_table('workflow_runs', 'tenant_id', colocate_with => 'contacts');
SELECT create_distributed_table('workflow_step_runs', 'tenant_id', colocate_with => 'contacts');
SELECT create_distributed_table('workflow_timers', 'tenant_id', colocate_with => 'contacts');
SELECT create_distributed_table('notifications', 'tenant_id', colocate_with => 'contacts');
