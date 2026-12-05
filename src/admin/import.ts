import { Hono } from "hono";
import type { Env } from "../types";
import { bumpCache, getSite } from "../lib/db";
import { normPath, slugify } from "../lib/util";
import { freeListingSlug } from "../lib/directory";
import { saveContent, type ContentInput } from "./save";
import { putMedia } from "../lib/media";

// JSON API used by scripts/import.mjs. It sits behind the same Cloudflare Access check as the admin,
// so production calls need an Access service token (CF-Access-Client-Id / CF-Access-Client-Secret headers).

export const importApi = new Hono<{
  Bindings: Env;
  Variables: { user: string };
}>();

importApi.get("/site/:slug", async (c) => {
  const r = await c.env.DB.prepare("SELECT id FROM sites WHERE slug = ?")
    .bind(c.req.param("slug"))
    .first<{ id: number }>();
  return r ? c.json(r) : c.json({ error: "no site with that slug" }, 404);
});

importApi.post("/site", async (c) => {
  const b = await c.req.json<{
    slug: string;
    name: string;
    domain: string;
    aliases?: string[];
    theme?: object;
    settings?: object;
  }>();
  // keep any aliases added in the admin (e.g. a preview hostname) rather than replacing them
  const existing = await c.env.DB.prepare(
    "SELECT aliases FROM sites WHERE slug = ?",
  )
    .bind(b.slug)
    .first<{ aliases: string }>();
  const merged = [
    ...new Set([
      ...(existing ? (JSON.parse(existing.aliases) as string[]) : []),
      ...(b.aliases || []),
    ]),
  ];
  b.aliases = merged;
  const r = await c.env.DB.prepare(
    `INSERT INTO sites (slug, name, domain, aliases, theme, settings) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (slug) DO UPDATE SET name = excluded.name, domain = excluded.domain, aliases = excluded.aliases,
       theme = excluded.theme, settings = excluded.settings, updated_at = datetime('now')
     RETURNING id`,
  )
    .bind(
      b.slug,
      b.name,
      b.domain,
      JSON.stringify(b.aliases || []),
      JSON.stringify(b.theme || {}),
      JSON.stringify(b.settings || {}),
    )
    .first<{ id: number }>();
  return c.json({ id: r!.id });
});

// Targeted settings changes that leave everything else untouched:
//   { nav_children: [{ href: "/services", children: [...] }],   set the dropdown under a menu item
//     append_unique: [{ path: "footer.links", items: [...] }],  add links not already there (matched by href)
//     set: { "forms.turnkey": {...} } }                          replace one key
importApi.post("/settings/:slug", async (c) => {
  const row = await c.env.DB.prepare(
    "SELECT id, settings FROM sites WHERE slug = ?",
  )
    .bind(c.req.param("slug"))
    .first<{ id: number; settings: string }>();
  if (!row) return c.json({ error: "no site with that slug" }, 404);
  const b = await c.req.json<{
    nav_children?: {
      href: string;
      children: { label: string; href: string }[];
    }[];
    append_unique?: {
      path: string;
      items: { label: string; href: string }[];
    }[];
    set?: Record<string, unknown>; // e.g. { "forms.turnkey": {...} } replaces just that key
  }>();
  const settings = JSON.parse(row.settings || "{}");
  const done: string[] = [];
  for (const [path, value] of Object.entries(b.set || {})) {
    const keys = path.split(".");
    let obj = settings;
    for (const k of keys.slice(0, -1)) obj = obj[k] ??= {};
    obj[keys[keys.length - 1]] = value;
    done.push(`${path}: set`);
  }
  for (const op of b.nav_children || []) {
    const item = (settings.nav || []).find(
      (n: { href: string }) => n.href === op.href,
    );
    if (!item) {
      done.push(`menu item ${op.href} not found, skipped`);
      continue;
    }
    item.children = op.children;
    done.push(`menu: ${op.children.length} dropdown links under ${item.label}`);
  }
  for (const op of b.append_unique || []) {
    const keys = op.path.split(".");
    let obj = settings;
    for (const k of keys.slice(0, -1)) obj = obj[k] ??= {};
    const list: { href: string }[] = (obj[keys[keys.length - 1]] ??= []);
    const add = op.items.filter((it) => !list.some((x) => x.href === it.href));
    // insert new links before any mailto/legal links at the end, else append
    const at = list.findIndex((x) => /^mailto:/.test(x.href));
    if (at >= 0) list.splice(at, 0, ...add);
    else list.push(...add);
    done.push(
      `${op.path}: added ${add.length}, ${op.items.length - add.length} already there`,
    );
  }
  await c.env.DB.prepare(
    "UPDATE sites SET settings = ?, updated_at = datetime('now') WHERE id = ?",
  )
    .bind(JSON.stringify(settings), row.id)
    .run();
  await bumpCache(c.env, row.id);
  return c.json({ ok: true, done });
});

importApi.post("/content", async (c) => {
  const b = await c.req.json<{
    site_id: number;
    items: (ContentInput & { only_if_unedited_since?: string })[];
  }>();
  const ids: number[] = [];
  const errors: { path: string; error: string }[] = [];
  const skipped: string[] = [];
  for (const it of b.items) {
    try {
      // updates to existing pages can ask to be skipped if the page was edited in the CMS since a given time
      if (it.only_if_unedited_since) {
        const cur = await c.env.DB.prepare(
          "SELECT updated_at FROM content WHERE site_id = ? AND path = ?",
        )
          .bind(b.site_id, normPath(it.path))
          .first<{ updated_at: string }>();
        if (cur && cur.updated_at > it.only_if_unedited_since) {
          skipped.push(it.path);
          continue;
        }
      }
      ids.push(await saveContent(c.env, b.site_id, it));
    } catch (e: any) {
      errors.push({ path: it.path, error: e.message });
    }
  }
  return c.json({ saved: ids.length, errors, skipped });
});

importApi.post("/shared", async (c) => {
  const b = await c.req.json<{
    site_id: number;
    items: { key: string; label?: string; blocks: unknown[] }[];
  }>();
  await c.env.DB.batch(
    b.items.map((it) =>
      c.env.DB.prepare(
        "INSERT INTO shared_blocks (site_id, key, label, blocks) VALUES (?, ?, ?, ?) ON CONFLICT (site_id, key) DO UPDATE SET label = excluded.label, blocks = excluded.blocks",
      ).bind(b.site_id, it.key, it.label || "", JSON.stringify(it.blocks)),
    ),
  );
  return c.json({ saved: b.items.length });
});

importApi.post("/redirects", async (c) => {
  const b = await c.req.json<{
    site_id: number;
    items: { from: string; to: string; code?: number }[];
  }>();
  if (b.items.length)
    await c.env.DB.batch(
      b.items.map((it) =>
        c.env.DB.prepare(
          "INSERT INTO redirects (site_id, from_path, to_path, code) VALUES (?, ?, ?, ?) ON CONFLICT (site_id, from_path) DO UPDATE SET to_path = excluded.to_path, code = excluded.code",
        ).bind(b.site_id, normPath(it.from), it.to, it.code || 301),
      ),
    );
  return c.json({ saved: b.items.length });
});

// Which media files already exist, so re-runs skip uploads
importApi.get("/media/:sid", async (c) => {
  const { results } = await c.env.DB.prepare(
    "SELECT filename, size FROM media WHERE site_id = ?",
  )
    .bind(Number(c.req.param("sid")))
    .all();
  return c.json(results);
});

importApi.put("/media/:sid", async (c) => {
  const site = await getSite(c.env, Number(c.req.param("sid")));
  if (!site) return c.json({ error: "no site" }, 404);
  const filename = c.req.query("filename") || "";
  if (!/^[A-Za-z0-9._-]+$/.test(filename))
    return c.json({ error: "bad filename" }, 400);
  const buf = await c.req.arrayBuffer();
  const w = c.req.query("w") ? Number(c.req.query("w")) : undefined;
  const h = c.req.query("h") ? Number(c.req.query("h")) : undefined;
  await putMedia(
    c.env,
    site,
    filename,
    buf,
    c.req.header("content-type") || "application/octet-stream",
    buf.byteLength,
    w,
    h,
    c.req.query("alt") || "",
  );
  return c.json({ ok: true, url: `/media/${filename}` });
});

// Directory data: sectors, places and listings (all upserts by slug; existing listings keep their status and owner)
importApi.post("/directory", async (c) => {
  const b = await c.req.json<{
    site_id: number;
    sectors?: {
      slug: string;
      name: string;
      singular?: string;
      grp?: string;
      icon?: string;
      intro?: string;
      sort?: number;
    }[];
    places?: {
      slug: string;
      name: string;
      county?: string;
      region?: string;
      lat?: number;
      lng?: number;
      population?: number;
    }[];
    listings?: {
      slug: string;
      name: string;
      sector: string;
      place: string;
      tagline?: string;
      description?: string;
      address?: string;
      postcode?: string;
      website?: string;
      email?: string;
      phone?: string;
      logo?: string;
      hours?: string;
      status?: string;
      owner_email?: string;
      addons?: string[];
      external_id?: string; // e.g. osm:node/123: matched on this instead of slug
    }[];
    mode?: "new_only"; // only add listings that aren't there yet
  }>();
  const sid = b.site_id;
  const DB = c.env.DB;
  const run = async (stmts: D1PreparedStatement[]) => {
    for (let i = 0; i < stmts.length; i += 80)
      await DB.batch(stmts.slice(i, i + 80));
  };
  await run(
    (b.sectors || []).map((x, i) =>
      DB.prepare(
        `INSERT INTO dir_sectors (site_id, slug, name, singular, grp, icon, intro, sort) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (site_id, slug) DO UPDATE SET name = excluded.name, singular = excluded.singular, grp = excluded.grp, icon = excluded.icon,
           intro = CASE WHEN dir_sectors.intro = '' THEN excluded.intro ELSE dir_sectors.intro END, sort = excluded.sort`,
      ).bind(
        sid,
        x.slug,
        x.name,
        x.singular || "",
        x.grp || "",
        x.icon || "",
        x.intro || "",
        x.sort ?? i,
      ),
    ),
  );
  await run(
    (b.places || []).map((x) =>
      DB.prepare(
        `INSERT INTO dir_places (site_id, slug, name, county, region, lat, lng, population) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (site_id, slug) DO NOTHING`,
      ).bind(
        sid,
        x.slug,
        x.name,
        x.county || "",
        x.region || "",
        x.lat ?? null,
        x.lng ?? null,
        x.population || 0,
      ),
    ),
  );
  // Listings. With external_id (open-data imports) a listing is matched on that id; otherwise on slug.
  // A listing someone owns or has verified is never overwritten, and anything in dir_suppressed is skipped.
  let listings = 0;
  const missing: string[] = [];
  const skipped = { suppressed: 0, duplicate: 0, owned: 0 };
  let updated = 0;
  for (const x of b.listings || []) {
    const sec = await DB.prepare(
      "SELECT id FROM dir_sectors WHERE site_id = ? AND slug = ?",
    )
      .bind(sid, x.sector)
      .first<{ id: number }>();
    const pl = await DB.prepare(
      "SELECT id, slug FROM dir_places WHERE site_id = ? AND (slug = ? OR lower(name) = lower(?)) ORDER BY population DESC LIMIT 1",
    )
      .bind(sid, x.place, x.place)
      .first<{ id: number; slug: string }>();
    if (!pl) {
      missing.push(`${x.slug}: no place "${x.place}"`);
      continue;
    }
    const nameKey = `${x.name.trim().toLowerCase()}|${pl.slug}`;
    const ext = (x.external_id || "").trim();
    const supp = await DB.prepare(
      `SELECT 1 FROM dir_suppressed WHERE site_id = ? AND key IN (?, ?)`,
    )
      .bind(sid, ext || "-", nameKey)
      .first();
    if (supp) {
      skipped.suppressed++;
      continue;
    }
    const fields = [
      x.name,
      sec?.id ?? null,
      pl.id,
      x.tagline || "",
      x.description || "",
      x.address || "",
      x.postcode || "",
      x.website || "",
      x.email || "",
      x.phone || "",
      x.logo || "",
      x.hours || "",
    ];

    if (ext) {
      const cur = await DB.prepare(
        "SELECT id, owner_id, verified FROM dir_listings WHERE site_id = ? AND external_id = ?",
      )
        .bind(sid, ext)
        .first<{ id: number; owner_id: number | null; verified: number }>();
      if (cur) {
        if (cur.owner_id || cur.verified) {
          skipped.owned++;
          continue;
        }
        if (b.mode === "new_only") continue;
        await DB.prepare(
          `UPDATE dir_listings SET name = ?, sector_id = ?, place_id = ?, tagline = ?, description = ?, address = ?, postcode = ?, website = ?, email = ?, phone = ?, logo = ?, hours = ?,
             updated_at = datetime('now') WHERE id = ?`,
        )
          .bind(...fields, cur.id)
          .run();
        updated++;
        continue;
      }
      // the business may already be listed (signed up itself, or imported from somewhere else)
      const dupe = await DB.prepare(
        "SELECT 1 FROM dir_listings WHERE site_id = ? AND place_id = ? AND lower(name) = lower(?)",
      )
        .bind(sid, pl.id, x.name.trim())
        .first();
      if (dupe) {
        skipped.duplicate++;
        continue;
      }
      const slug = await freeListingSlug(
        c.env,
        sid,
        slugify(x.slug || `${x.name} ${pl.slug}`),
      );
      await DB.prepare(
        `INSERT INTO dir_listings (name, sector_id, place_id, tagline, description, address, postcode, website, email, phone, logo, hours, site_id, slug, status, source, external_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'import', ?)`,
      )
        .bind(...fields, sid, slug, x.status || "published", ext)
        .run();
      listings++;
      continue;
    }

    let ownerId: number | null = null;
    if (x.owner_email) {
      const o = await DB.prepare(
        `INSERT INTO dir_owners (site_id, email) VALUES (?, lower(?)) ON CONFLICT (site_id, email) DO UPDATE SET email = excluded.email RETURNING id`,
      )
        .bind(sid, x.owner_email)
        .first<{ id: number }>();
      ownerId = o?.id ?? null;
    }
    const r = await DB.prepare(
      `INSERT INTO dir_listings (site_id, owner_id, slug, name, sector_id, place_id, tagline, description, address, postcode, website, email, phone, logo, hours, status, source)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'import')
       ON CONFLICT (site_id, slug) DO UPDATE SET name = excluded.name, sector_id = excluded.sector_id, place_id = excluded.place_id, tagline = excluded.tagline,
         description = excluded.description, address = excluded.address, postcode = excluded.postcode, website = excluded.website, email = excluded.email,
         phone = excluded.phone, logo = excluded.logo, hours = excluded.hours, owner_id = COALESCE(dir_listings.owner_id, excluded.owner_id), updated_at = datetime('now')
       WHERE dir_listings.owner_id IS NULL AND dir_listings.verified = 0
       RETURNING id`,
    )
      .bind(
        sid,
        ownerId,
        x.slug,
        x.name,
        sec?.id ?? null,
        pl.id,
        x.tagline || "",
        x.description || "",
        x.address || "",
        x.postcode || "",
        x.website || "",
        x.email || "",
        x.phone || "",
        x.logo || "",
        x.hours || "",
        x.status || "published",
      )
      .first<{ id: number }>();
    if (!r) {
      skipped.owned++;
      continue;
    }
    // complimentary add-ons (e.g. to honour what a business had on the old site)
    for (const k of x.addons || []) {
      await DB.prepare(
        `INSERT INTO dir_subscriptions (site_id, listing_id, kind, price, status, source) SELECT ?, ?, ?, 0, 'active', 'manual'
         WHERE NOT EXISTS (SELECT 1 FROM dir_subscriptions WHERE listing_id = ? AND kind = ? AND status = 'active')`,
      )
        .bind(sid, r.id, k, r.id, k)
        .run();
    }
    listings++;
  }
  return c.json({
    sectors: b.sectors?.length || 0,
    places: b.places?.length || 0,
    listings,
    updated,
    skipped,
    missing,
  });
});

importApi.post("/finish/:sid", async (c) => {
  await bumpCache(c.env, Number(c.req.param("sid")));
  return c.json({ ok: true });
});
