-- K2: tìm khách nhanh trên danh sách lớn.
-- Cột tên không dấu (sinh tự động) + chỉ mục trigram để tìm "nguyen van an" khớp "Nguyễn Văn An" mà không quét cả bảng.
-- Chỉ mục sắp xếp mặc định của danh sách (mới nhất trước) theo tenant.
CREATE EXTENSION IF NOT EXISTS pg_trgm;

ALTER TABLE contacts ADD COLUMN IF NOT EXISTS name_plain text
  GENERATED ALWAYS AS (lower(translate(full_name, 'àáảãạăằắẳẵặâầấẩẫậèéẻẽẹêềếểễệìíỉĩịòóỏõọôồốổỗộơờớởỡợùúủũụưừứửữựỳýỷỹỵđÀÁẢÃẠĂẰẮẲẴẶÂẦẤẨẪẬÈÉẺẼẸÊỀẾỂỄỆÌÍỈĨỊÒÓỎÕỌÔỒỐỔỖỘƠỜỚỞỠỢÙÚỦŨỤƯỪỨỬỮỰỲÝỶỸỴĐ', 'aaaaaaaaaaaaaaaaaeeeeeeeeeeeiiiiiooooooooooooooooouuuuuuuuuuuyyyyydAAAAAAAAAAAAAAAAAEEEEEEEEEEEIIIIIOOOOOOOOOOOOOOOOOUUUUUUUUUUUYYYYYD'))) STORED;

CREATE INDEX IF NOT EXISTS contacts_name_plain_trgm ON contacts USING gin (name_plain gin_trgm_ops);
CREATE INDEX IF NOT EXISTS contacts_email_trgm ON contacts USING gin (lower(email) gin_trgm_ops);
CREATE INDEX IF NOT EXISTS contacts_created_idx ON contacts (tenant_id, created_at DESC, id DESC) WHERE deleted_at IS NULL;
