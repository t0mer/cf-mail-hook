-- One row per forwarded email. Times are UTC.
CREATE TABLE IF NOT EXISTS emails (
  id TEXT PRIMARY KEY,
  received_date TEXT NOT NULL,      -- YYYY-MM-DD
  received_time TEXT NOT NULL,      -- HH:MM:SS
  sender_name TEXT NOT NULL,
  sender_email TEXT NOT NULL,
  subject TEXT,
  message_id TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_emails_received ON emails (received_date, received_time);

-- One row per attachment. stored_key is the R2 object key when
-- SAVE_ATTACHMENTS was enabled, otherwise NULL.
CREATE TABLE IF NOT EXISTS email_attachments (
  email_id TEXT NOT NULL REFERENCES emails (id),
  position INTEGER NOT NULL,
  filename TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  stored_key TEXT,
  PRIMARY KEY (email_id, position)
);
