-- One row per rejected email. Times are UTC. The body is never stored; reason
-- is a fixed code, and api_status is set only when the ticket API rejected the mail.
CREATE TABLE IF NOT EXISTS rejected_emails (
  id TEXT PRIMARY KEY,
  received_date TEXT NOT NULL,      -- YYYY-MM-DD
  received_time TEXT NOT NULL,      -- HH:MM:SS
  sender_email TEXT,
  subject TEXT,
  message_id TEXT,
  reason TEXT NOT NULL,
  api_status INTEGER
);

CREATE INDEX IF NOT EXISTS idx_rejected_emails_received ON rejected_emails (received_date, received_time);
