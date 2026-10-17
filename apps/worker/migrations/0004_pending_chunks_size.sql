-- Additive migration 0004: record chunk byte size in pending_chunks for accurate cancel/orphan cleanup reporting
ALTER TABLE pending_chunks ADD COLUMN size_bytes INTEGER DEFAULT 0;
