-- Loại việc, việc lặp lại (core/026): phân tán cùng contacts.
SELECT create_distributed_table('task_types', 'tenant_id', colocate_with => 'contacts');
SELECT create_distributed_table('task_recurrences', 'tenant_id', colocate_with => 'contacts');
