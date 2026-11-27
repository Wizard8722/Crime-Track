CREATE TABLE IF NOT EXISTS nrc_reference (
  id BIGSERIAL PRIMARY KEY,
  township_en TEXT NOT NULL,
  township_mm TEXT NOT NULL,
  township_code_en TEXT NOT NULL,
  township_code_mm TEXT NOT NULL,
  state_code INTEGER NOT NULL,
  state_en TEXT NOT NULL,
  state_mm TEXT NOT NULL,
  UNIQUE (state_code, township_code_mm, township_code_en, township_mm, township_en)
);

CREATE TABLE IF NOT EXISTS crime_records (
  id BIGSERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  nrc_state_code INTEGER NOT NULL,
  nrc_township_code TEXT NOT NULL,
  nrc_reference_id BIGINT REFERENCES nrc_reference(id),
  nrc_type TEXT NOT NULL CHECK (nrc_type IN ('N', 'E', 'P')),
  nrc_number CHAR(6) NOT NULL CHECK (nrc_number ~ '^[0-9]{6}$'),
  date_of_birth DATE,
  gender TEXT,
  crime_date DATE NOT NULL,
  crime_section TEXT NOT NULL DEFAULT '',
  crime_detail TEXT NOT NULL,
  crime_detail_text TEXT NOT NULL DEFAULT '',
  crime_pdf_name TEXT,
  crime_pdf_data TEXT,
  crime_photo_name TEXT,
  crime_photo_data TEXT,
  face_signature TEXT,
  father_name TEXT,
  address TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS users (
  id BIGSERIAL PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user','admin')),
  army_number TEXT,
  admin_request_status TEXT CHECK (admin_request_status IN ('pending','approved','rejected')),
  approval_status TEXT NOT NULL DEFAULT 'approved' CHECK (approval_status IN ('pending','approved','rejected')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE crime_records ADD COLUMN IF NOT EXISTS nrc_reference_id BIGINT REFERENCES nrc_reference(id);
ALTER TABLE crime_records ADD COLUMN IF NOT EXISTS crime_section TEXT NOT NULL DEFAULT '';
ALTER TABLE crime_records ADD COLUMN IF NOT EXISTS owner_id BIGINT REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE crime_records ADD COLUMN IF NOT EXISTS approval_status TEXT NOT NULL DEFAULT 'approved' CHECK (approval_status IN ('pending','approved','rejected'));
ALTER TABLE users ADD COLUMN IF NOT EXISTS account_photo TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS army_number TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS admin_request_status TEXT CHECK (admin_request_status IN ('pending','approved','rejected'));
ALTER TABLE users ADD COLUMN IF NOT EXISTS approval_status TEXT NOT NULL DEFAULT 'approved' CHECK (approval_status IN ('pending','approved','rejected'));
UPDATE users SET approval_status='approved',army_number=NULL WHERE approval_status='pending';
CREATE UNIQUE INDEX IF NOT EXISTS users_army_number_idx ON users (UPPER(BTRIM(army_number))) WHERE army_number IS NOT NULL AND BTRIM(army_number) <> '';
CREATE INDEX IF NOT EXISTS crime_records_nrc_idx ON crime_records (nrc_state_code, nrc_township_code, nrc_type, nrc_number);
CREATE INDEX IF NOT EXISTS crime_records_nrc_reference_idx ON crime_records (nrc_reference_id, nrc_type, nrc_number);
CREATE INDEX IF NOT EXISTS crime_records_nrc_number_idx ON crime_records (nrc_number);
