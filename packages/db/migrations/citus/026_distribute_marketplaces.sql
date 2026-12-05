-- M12b: shop sàn, khớp sản phẩm, đơn sàn phân tán theo tenant
SELECT create_distributed_table('marketplace_shops', 'tenant_id', colocate_with => 'contacts');
SELECT create_distributed_table('marketplace_products', 'tenant_id', colocate_with => 'contacts');
SELECT create_distributed_table('marketplace_orders', 'tenant_id', colocate_with => 'contacts');
