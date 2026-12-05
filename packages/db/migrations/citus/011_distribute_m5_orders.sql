-- M5 (core/015): bảng theo tenant phân tán cùng contacts.
SELECT create_distributed_table('order_status_history', 'tenant_id', colocate_with => 'contacts');
SELECT create_distributed_table('quotes', 'tenant_id', colocate_with => 'contacts');
SELECT create_distributed_table('quote_items', 'tenant_id', colocate_with => 'contacts');
