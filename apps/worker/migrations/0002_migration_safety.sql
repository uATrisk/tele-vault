-- Migration 0002: Stray messages queue for superseded chunk deletion recovery
CREATE TABLE IF NOT EXISTS stray_messages (
  message_id INTEGER PRIMARY KEY,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_stray_messages_created ON stray_messages(created_at);
