-- M2 (core/008): bảng theo tenant phân tán cùng contacts.
SELECT create_distributed_table('segments', 'tenant_id', colocate_with => 'contacts');
SELECT create_distributed_table('duplicate_candidates', 'tenant_id', colocate_with => 'contacts');
SELECT create_distributed_table('contact_merges', 'tenant_id', colocate_with => 'contacts');
