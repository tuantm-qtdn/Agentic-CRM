-- M4 bước 4: Instagram, WhatsApp, Telegram vào hộp thư. Khách nhận diện theo mã của từng kênh (IGSID, wa_id, chat id).
ALTER TABLE contact_identities DROP CONSTRAINT IF EXISTS contact_identities_kind_check;
DO $$ BEGIN
  ALTER TABLE contact_identities ADD CONSTRAINT contact_identities_kind_check
    CHECK (kind IN ('phone','email','zalo','messenger','webchat','instagram','whatsapp','telegram')) NOT VALID;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
