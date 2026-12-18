-- Turning free listings into paying ones: daily listing stats, follow-up emails, free trials, owner notes.

-- Views, appearances in lists, contact attempts on hidden details and clicks on shown details, per listing per day.
-- Counted by Workers Analytics Engine (never a database write per page view) and copied here once a day.
CREATE TABLE dir_listing_daily (
  listing_id      INTEGER NOT NULL,
  day             TEXT NOT NULL,              -- YYYY-MM-DD (UTC)
  site_id         INTEGER NOT NULL,
  views           INTEGER NOT NULL DEFAULT 0, -- business page opened
  shown           INTEGER NOT NULL DEFAULT 0, -- appeared on a sector, town or search page
  attempt_phone   INTEGER NOT NULL DEFAULT 0, -- clicked the greyed "phone" button on a free listing
  attempt_email   INTEGER NOT NULL DEFAULT 0,
  attempt_website INTEGER NOT NULL DEFAULT 0,
  contacts        INTEGER NOT NULL DEFAULT 0, -- clicked a phone, email or website that is shown
  PRIMARY KEY (listing_id, day)
) WITHOUT ROWID;
CREATE INDEX idx_dir_daily_site_day ON dir_listing_daily (site_id, day);

-- Follow-up emails and outreach
ALTER TABLE dir_owners ADD COLUMN notes TEXT NOT NULL DEFAULT '';      -- your notes from calls
ALTER TABLE dir_owners ADD COLUMN emails_off INTEGER NOT NULL DEFAULT 0; -- 1 = unsubscribed from follow-up emails and reports
ALTER TABLE dir_owners ADD COLUMN email_key TEXT NOT NULL DEFAULT '';  -- secret in their unsubscribe link
ALTER TABLE dir_owners ADD COLUMN nurture_from TEXT;                   -- when their first listing went live or was verified
UPDATE dir_owners SET email_key = lower(hex(randomblob(16)));
UPDATE dir_owners SET nurture_from = (
  SELECT MIN(COALESCE(l.verified_at, l.created_at)) FROM dir_listings l WHERE l.owner_id = dir_owners.id AND l.status = 'published'
);
CREATE INDEX idx_dir_owners_nurture ON dir_owners (site_id, nurture_from);

CREATE TABLE dir_email_log (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  site_id   INTEGER NOT NULL,
  owner_id  INTEGER NOT NULL REFERENCES dir_owners(id) ON DELETE CASCADE,
  kind      TEXT NOT NULL,                  -- day3, day7, day14, day21, report:2026-12
  status    TEXT NOT NULL DEFAULT 'sent',   -- sent | skipped | failed
  sent_at   TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (owner_id, kind)
);
CREATE INDEX idx_dir_email_log_day ON dir_email_log (site_id, sent_at);

-- Free trials: when a trialling extra starts charging
ALTER TABLE dir_subscriptions ADD COLUMN trial_end TEXT;

-- Bookkeeping for the daily job (e.g. the last day copied from Analytics Engine)
CREATE TABLE dir_jobs (
  site_id INTEGER NOT NULL,
  job     TEXT NOT NULL,
  value   TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (site_id, job)
);
