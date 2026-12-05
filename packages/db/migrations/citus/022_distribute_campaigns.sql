-- Chiến dịch marketing (core/032): phân tán cùng contacts.
SELECT create_distributed_table('campaigns', 'tenant_id', colocate_with => 'contacts');
SELECT create_distributed_table('campaign_recipients', 'tenant_id', colocate_with => 'contacts');
