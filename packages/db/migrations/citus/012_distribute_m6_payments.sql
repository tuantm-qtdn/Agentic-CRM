-- M6 (core/016): bảng theo tenant phân tán cùng contacts.
SELECT create_distributed_table('payment_requests', 'tenant_id', colocate_with => 'contacts');
SELECT create_distributed_table('bank_transactions', 'tenant_id', colocate_with => 'contacts');
