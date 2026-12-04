-- Trên Supabase, bảng mới trong schema public mặc định được cấp quyền cho anon/authenticated (PostgREST).
-- CRM không dùng PostgREST: thu hồi để dữ liệu chỉ đi qua API của hệ thống. Không làm gì trên Postgres thường.
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA public FROM %I', r);
      EXECUTE format('REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM %I', r);
      EXECUTE format('REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA public FROM %I', r);
    END IF;
  END LOOP;
END $$;

-- Cố định search_path cho hàm dùng trong policy RLS (tránh bị chèn hàm giả qua search_path).
ALTER FUNCTION current_tenant_id() SET search_path = '';
