-- Giữ chỗ căn (core/023): phân tán cùng contacts.
SELECT create_distributed_table('unit_holds', 'tenant_id', colocate_with => 'contacts');
