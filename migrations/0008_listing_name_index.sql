-- Search by business name ("starts with") without reading the whole listings table.
CREATE INDEX IF NOT EXISTS idx_dir_listings_name ON dir_listings (site_id, name COLLATE NOCASE);
-- Refresh the query planner's statistics after adding indexes (Cloudflare's D1 guidance)
PRAGMA optimize;
