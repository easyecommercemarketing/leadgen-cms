-- Claiming listings and the Verified badge.
-- A business claims a listing (or asks for its own listing to be verified); an admin approves it,
-- which hands the listing to the claimant's account and marks it verified.

ALTER TABLE dir_listings ADD COLUMN verified INTEGER NOT NULL DEFAULT 0;
ALTER TABLE dir_listings ADD COLUMN verified_at TEXT;

CREATE TABLE dir_claims (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  site_id     INTEGER NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  listing_id  INTEGER NOT NULL REFERENCES dir_listings(id) ON DELETE CASCADE,
  owner_id    INTEGER NOT NULL REFERENCES dir_owners(id) ON DELETE CASCADE, -- the account making the claim
  name        TEXT NOT NULL DEFAULT '',
  role        TEXT NOT NULL DEFAULT '',   -- Owner, Director, Manager ...
  phone       TEXT NOT NULL DEFAULT '',   -- a number we can call to check
  message     TEXT NOT NULL DEFAULT '',
  status      TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  admin_note  TEXT NOT NULL DEFAULT '',
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  decided_at  TEXT
);
CREATE INDEX idx_dir_claims_site ON dir_claims (site_id, status, created_at DESC);
CREATE INDEX idx_dir_claims_listing ON dir_claims (listing_id, status);
