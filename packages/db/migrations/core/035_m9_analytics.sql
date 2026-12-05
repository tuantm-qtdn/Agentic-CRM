-- M9 Hỏi đáp dữ liệu: agent Phân tích (A7) cho các cửa hàng đã có, tắt sẵn.
-- Câu hỏi và kế hoạch truy vấn ghi ở agent_runs (không cần bảng mới).
INSERT INTO agent_configs (tenant_id, id, agent_key, autonomy)
SELECT t.id, gen_random_uuid(), 'analytics', 'off' FROM tenants t
WHERE NOT EXISTS (SELECT 1 FROM agent_configs a WHERE a.tenant_id = t.id AND a.agent_key = 'analytics');
