-- Migration 0003: Additive column for binary BLOB thumbnails (reduces D1 storage)
ALTER TABLE thumbs ADD COLUMN thumb_blob BLOB;
