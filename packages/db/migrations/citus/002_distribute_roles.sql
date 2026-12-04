-- Bảng roles (core/004) phân tán theo tenant như các bảng nghiệp vụ khác.
SELECT create_distributed_table('roles', 'tenant_id', colocate_with => 'contacts');
