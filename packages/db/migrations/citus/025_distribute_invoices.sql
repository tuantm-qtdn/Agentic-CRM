-- M12a: hoá đơn điện tử phân tán theo tenant, cùng chỗ với đơn hàng
SELECT create_distributed_table('invoices', 'tenant_id', colocate_with => 'contacts');
