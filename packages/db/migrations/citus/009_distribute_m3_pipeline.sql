-- M3 (core/012): bảng theo tenant phân tán cùng contacts.
SELECT create_distributed_table('deal_items', 'tenant_id', colocate_with => 'contacts');
SELECT create_distributed_table('deal_stage_history', 'tenant_id', colocate_with => 'contacts');
