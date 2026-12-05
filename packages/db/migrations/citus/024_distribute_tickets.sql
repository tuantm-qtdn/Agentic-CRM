-- Ticket CSKH (core/034): phân tán cùng contacts.
SELECT create_distributed_table('tickets', 'tenant_id', colocate_with => 'contacts');
SELECT create_distributed_table('ticket_events', 'tenant_id', colocate_with => 'contacts');
