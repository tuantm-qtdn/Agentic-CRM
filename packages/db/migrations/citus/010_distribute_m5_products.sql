-- M5 (core/014): bảng theo tenant phân tán cùng contacts.
SELECT create_distributed_table('product_categories', 'tenant_id', colocate_with => 'contacts');
SELECT create_distributed_table('stock_levels', 'tenant_id', colocate_with => 'contacts');
SELECT create_distributed_table('stock_movements', 'tenant_id', colocate_with => 'contacts');
