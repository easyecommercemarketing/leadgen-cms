-- Listings imported from open data (e.g. OpenStreetMap) carry the id they had there,
-- so re-running an import updates nothing a business has touched and never brings back a deleted listing.

ALTER TABLE dir_listings ADD COLUMN external_id TEXT NOT NULL DEFAULT ''; -- e.g. osm:node/123456
CREATE INDEX idx_dir_listings_external ON dir_listings (site_id, external_id);

-- Listings removed on request (or by an admin): imports skip these ids and names for good
CREATE TABLE dir_suppressed (
  site_id     INTEGER NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  key         TEXT NOT NULL,   -- an external id (osm:node/123) or name|place-slug in lower case
  reason      TEXT NOT NULL DEFAULT '',
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (site_id, key)
);
