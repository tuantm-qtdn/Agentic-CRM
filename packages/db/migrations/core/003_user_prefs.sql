-- Tùy chọn giao diện theo người dùng (theme, cột lưới) — dùng chung mẫu với tool QTDN.
ALTER TABLE users ADD COLUMN IF NOT EXISTS ui_prefs jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE users ADD COLUMN IF NOT EXISTS grid_prefs jsonb NOT NULL DEFAULT '{}'::jsonb;
