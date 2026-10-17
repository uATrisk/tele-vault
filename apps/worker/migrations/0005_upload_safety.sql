-- Migration 0005: Upload safety tracking (last_seen_at and file_name)
ALTER TABLE pending_chunks ADD COLUMN last_seen_at INTEGER;
ALTER TABLE pending_chunks ADD COLUMN file_name TEXT;
