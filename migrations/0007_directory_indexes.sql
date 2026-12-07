-- Directory query performance. With tens of thousands of listings, counts and sorted lists must come
-- straight from indexes instead of scanning the listings table.

-- How many active paid extras a listing has, kept up to date by triggers, so lists can put paying
-- businesses first without looking at dir_subscriptions for every row.
ALTER TABLE dir_listings ADD COLUMN paid INTEGER NOT NULL DEFAULT 0;
UPDATE dir_listings SET paid = (SELECT COUNT(*) FROM dir_subscriptions x WHERE x.listing_id = dir_listings.id AND x.status = 'active');

CREATE TRIGGER trg_dir_subs_ins AFTER INSERT ON dir_subscriptions BEGIN
  UPDATE dir_listings SET paid = (SELECT COUNT(*) FROM dir_subscriptions WHERE listing_id = NEW.listing_id AND status = 'active') WHERE id = NEW.listing_id;
END;
CREATE TRIGGER trg_dir_subs_upd AFTER UPDATE OF status, listing_id ON dir_subscriptions BEGIN
  UPDATE dir_listings SET paid = (SELECT COUNT(*) FROM dir_subscriptions WHERE listing_id = NEW.listing_id AND status = 'active') WHERE id = NEW.listing_id;
  UPDATE dir_listings SET paid = (SELECT COUNT(*) FROM dir_subscriptions WHERE listing_id = OLD.listing_id AND status = 'active') WHERE id = OLD.listing_id AND OLD.listing_id != NEW.listing_id;
END;
CREATE TRIGGER trg_dir_subs_del AFTER DELETE ON dir_subscriptions BEGIN
  UPDATE dir_listings SET paid = (SELECT COUNT(*) FROM dir_subscriptions WHERE listing_id = OLD.listing_id AND status = 'active') WHERE id = OLD.listing_id;
END;

-- Lists: a sector in a town, a whole town, a whole sector; paying businesses first, then A-Z
DROP INDEX IF EXISTS idx_dir_listings_where;
DROP INDEX IF EXISTS idx_dir_listings_place;
CREATE INDEX idx_dir_listings_sector_place ON dir_listings (site_id, status, sector_id, place_id, paid DESC, name);
CREATE INDEX idx_dir_listings_place_list ON dir_listings (site_id, status, place_id, paid DESC, name);
CREATE INDEX idx_dir_listings_sector_list ON dir_listings (site_id, status, sector_id, paid DESC, name);
-- Sector counts within a town (the town page's sector list, and every sector+town page)
CREATE INDEX idx_dir_listings_place_sector ON dir_listings (site_id, status, place_id, sector_id);
-- "Recently added"
CREATE INDEX idx_dir_listings_recent ON dir_listings (site_id, status, created_at DESC);
-- Same-name duplicate checks during imports
CREATE INDEX idx_dir_listings_place_name ON dir_listings (site_id, place_id, name COLLATE NOCASE);

-- Places: biggest first, and "near" lookups by latitude
CREATE INDEX idx_dir_places_pop ON dir_places (site_id, population DESC);
CREATE INDEX idx_dir_places_lat ON dir_places (site_id, lat);
