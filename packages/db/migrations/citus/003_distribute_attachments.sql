-- Bảng đính kèm (core/006) phân tán theo tenant.
SELECT create_distributed_table('attachments', 'tenant_id', colocate_with => 'contacts');
SELECT create_distributed_table('attachment_blobs', 'tenant_id', colocate_with => 'contacts');
