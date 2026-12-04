-- M3 (core/011): bảng theo tenant phân tán cùng contacts.
SELECT create_distributed_table('sales_reasons', 'tenant_id', colocate_with => 'contacts');
SELECT create_distributed_table('lead_assignment_rules', 'tenant_id', colocate_with => 'contacts');
