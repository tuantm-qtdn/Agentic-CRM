-- Mẫu email, email gửi khách (core/030): phân tán cùng contacts.
SELECT create_distributed_table('email_templates', 'tenant_id', colocate_with => 'contacts');
SELECT create_distributed_table('email_messages', 'tenant_id', colocate_with => 'contacts');
