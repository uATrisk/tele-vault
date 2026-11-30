-- Migration 0006: Lookup indexes for chunks and pending_chunks hot queries
CREATE INDEX IF NOT EXISTS idx_chunks_file_id ON chunks(file_id);
CREATE INDEX IF NOT EXISTS idx_chunks_message_id ON chunks(message_id);
CREATE INDEX IF NOT EXISTS idx_pending_chunks_message_id ON pending_chunks(message_id);
