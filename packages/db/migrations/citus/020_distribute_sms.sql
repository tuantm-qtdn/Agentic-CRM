-- Mẫu SMS, tin SMS (core/029): phân tán cùng contacts.
SELECT create_distributed_table('sms_templates', 'tenant_id', colocate_with => 'contacts');
SELECT create_distributed_table('sms_messages', 'tenant_id', colocate_with => 'contacts');
