-- M1 (core/007): bảng theo tenant phân tán; bảng toàn cục (tài khoản, khóa dịch vụ) là bảng tham chiếu.
SELECT create_distributed_table('teams', 'tenant_id', colocate_with => 'contacts');
SELECT create_distributed_table('handovers', 'tenant_id', colocate_with => 'contacts');
SELECT create_reference_table('accounts');
SELECT create_reference_table('service_keys');
