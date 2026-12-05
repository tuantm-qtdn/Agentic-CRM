-- Khảo sát NPS (core/033): phân tán cùng contacts.
SELECT create_distributed_table('surveys', 'tenant_id', colocate_with => 'contacts');
SELECT create_distributed_table('survey_responses', 'tenant_id', colocate_with => 'contacts');
