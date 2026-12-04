-- Chỉ chạy khi CITUS_ENABLED=true (production/staging trên Citus).
-- Phân tán mọi bảng nghiệp vụ theo tenant_id, co-locate với contacts.
CREATE EXTENSION IF NOT EXISTS citus;

SELECT create_reference_table('tenants');

DO $$
DECLARE t text;
BEGIN
  PERFORM create_distributed_table('contacts', 'tenant_id');
  FOR t IN
    SELECT DISTINCT c.table_name FROM information_schema.columns c
    JOIN information_schema.tables tb ON tb.table_name = c.table_name AND tb.table_schema = c.table_schema
    WHERE c.table_schema = 'public' AND c.column_name = 'tenant_id' AND tb.table_type = 'BASE TABLE'
      AND c.table_name <> 'contacts'
  LOOP
    PERFORM create_distributed_table(t, 'tenant_id', colocate_with => 'contacts');
  END LOOP;
END $$;
