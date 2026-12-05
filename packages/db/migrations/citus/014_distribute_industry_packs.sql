-- Gói ngành (core/020): lịch sử áp gói phân tán cùng contacts.
SELECT create_distributed_table('industry_pack_applications', 'tenant_id', colocate_with => 'contacts');
