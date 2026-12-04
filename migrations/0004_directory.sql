-- Business directory: sectors × places, listings owned by businesses, paid add-ons and premium placements.
-- Any site can use it; it switches on when settings.directory is set (helpmesearch.co.uk is the first).

-- Business sectors (Accountants, Window Cleaners ...). The slug is the sector's URL: /accountants
CREATE TABLE dir_sectors (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  site_id     INTEGER NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  slug        TEXT NOT NULL,
  name        TEXT NOT NULL,              -- plural, as a heading: "Accountants"
  singular    TEXT NOT NULL DEFAULT '',   -- "accountant", used in copy ("Find an accountant in Leeds")
  grp         TEXT NOT NULL DEFAULT '',   -- group on the sectors page: "Trades", "Professional services" ...
  icon        TEXT NOT NULL DEFAULT '',   -- an emoji or a media URL
  intro       TEXT NOT NULL DEFAULT '',   -- markdown shown on the sector page
  sort        INTEGER NOT NULL DEFAULT 0,
  UNIQUE (site_id, slug)
);

-- UK places (towns, cities, boroughs). Their URL is /locations/<slug>, and /<sector>/<slug> for each sector.
CREATE TABLE dir_places (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  site_id     INTEGER NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  slug        TEXT NOT NULL,
  name        TEXT NOT NULL,
  county      TEXT NOT NULL DEFAULT '',
  region      TEXT NOT NULL DEFAULT '',   -- North East, Scotland ...
  lat         REAL,
  lng         REAL,
  population  INTEGER NOT NULL DEFAULT 0, -- orders "popular towns" and the search suggestions
  UNIQUE (site_id, slug)
);
CREATE INDEX idx_dir_places_name ON dir_places (site_id, name);

-- People who manage listings. They log in with a link emailed to them (no passwords).
CREATE TABLE dir_owners (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  site_id            INTEGER NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  email              TEXT NOT NULL,
  name               TEXT NOT NULL DEFAULT '',
  stripe_customer_id TEXT NOT NULL DEFAULT '',
  last_login_at      TEXT,
  created_at         TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (site_id, email)
);

CREATE TABLE dir_login_tokens (
  token_hash TEXT PRIMARY KEY,           -- sha256 of the token in the emailed link
  owner_id   INTEGER NOT NULL REFERENCES dir_owners(id) ON DELETE CASCADE,
  next       TEXT NOT NULL DEFAULT '',   -- where to go after logging in
  expires_at TEXT NOT NULL,
  used_at    TEXT
);

CREATE TABLE dir_sessions (
  id_hash    TEXT PRIMARY KEY,           -- sha256 of the session cookie
  owner_id   INTEGER NOT NULL REFERENCES dir_owners(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL
);

CREATE TABLE dir_listings (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  site_id      INTEGER NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  owner_id     INTEGER REFERENCES dir_owners(id) ON DELETE SET NULL,
  slug         TEXT NOT NULL,            -- /business/<slug>
  name         TEXT NOT NULL,
  sector_id    INTEGER REFERENCES dir_sectors(id) ON DELETE SET NULL,
  place_id     INTEGER REFERENCES dir_places(id) ON DELETE SET NULL,
  tagline      TEXT NOT NULL DEFAULT '',
  description  TEXT NOT NULL DEFAULT '', -- plain text, paragraphs separated by blank lines
  address      TEXT NOT NULL DEFAULT '',
  postcode     TEXT NOT NULL DEFAULT '',
  -- contact details are stored for every listing but only shown while the matching add-on is active
  website      TEXT NOT NULL DEFAULT '',
  email        TEXT NOT NULL DEFAULT '',
  phone        TEXT NOT NULL DEFAULT '',
  logo         TEXT NOT NULL DEFAULT '',
  hours        TEXT NOT NULL DEFAULT '',
  status       TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','published','rejected','suspended')),
  admin_note   TEXT NOT NULL DEFAULT '',
  source       TEXT NOT NULL DEFAULT 'signup', -- signup | admin | import
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at   TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (site_id, slug)
);
CREATE INDEX idx_dir_listings_where ON dir_listings (site_id, status, sector_id, place_id);
CREATE INDEX idx_dir_listings_place ON dir_listings (site_id, status, place_id);
CREATE INDEX idx_dir_listings_owner ON dir_listings (owner_id);

-- Paid extras on a listing. kind = an add-on key (website, email, phone) or 'premium'.
-- Premium rows name a package and the page they appear on (a sector + place, or a place).
CREATE TABLE dir_subscriptions (
  id                     INTEGER PRIMARY KEY AUTOINCREMENT,
  site_id                INTEGER NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  listing_id             INTEGER NOT NULL REFERENCES dir_listings(id) ON DELETE CASCADE,
  kind                   TEXT NOT NULL,
  package                TEXT NOT NULL DEFAULT '',   -- premium package key
  sector_id              INTEGER,                    -- premium target (NULL = the place's all-businesses page)
  place_id               INTEGER,
  price                  REAL NOT NULL DEFAULT 0,    -- monthly, for reports
  status                 TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','active','canceled')),
  source                 TEXT NOT NULL DEFAULT 'stripe', -- stripe | manual (given free by an admin)
  checkout_session_id    TEXT NOT NULL DEFAULT '',
  stripe_subscription_id TEXT NOT NULL DEFAULT '',
  stripe_item_id         TEXT NOT NULL DEFAULT '',
  stripe_price_id        TEXT NOT NULL DEFAULT '',
  current_period_end     TEXT,
  ending                 INTEGER NOT NULL DEFAULT 0, -- 1 = cancelled by the owner, stays on until current_period_end
  created_at             TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at             TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_dir_subs_listing ON dir_subscriptions (listing_id, status);
CREATE INDEX idx_dir_subs_premium ON dir_subscriptions (site_id, kind, status, sector_id, place_id);
CREATE INDEX idx_dir_subs_stripe ON dir_subscriptions (stripe_subscription_id);
CREATE INDEX idx_dir_subs_checkout ON dir_subscriptions (checkout_session_id);

-- Stripe price ids the CMS created for each plan, so the same price is reused (key: site:kind:package:amount)
CREATE TABLE dir_stripe_prices (
  key      TEXT PRIMARY KEY,
  price_id TEXT NOT NULL
);
