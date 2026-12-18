import type { DirAddon, DirPremium, DirectoryConfig, Env, Site } from '../types'

// Business directory queries. Pages are /<sector>, /<sector>/<place>, /locations/<place> and /business/<slug>.

export type Sector = { id: number; site_id: number; slug: string; name: string; singular: string; grp: string; icon: string; intro: string; sort: number }
export type Place = {
  id: number
  site_id: number
  slug: string
  name: string
  county: string
  region: string
  lat: number | null
  lng: number | null
  population: number
}

export type Listing = {
  id: number
  site_id: number
  owner_id: number | null
  slug: string
  name: string
  sector_id: number | null
  place_id: number | null
  tagline: string
  description: string
  address: string
  postcode: string
  website: string
  email: string
  phone: string
  logo: string
  hours: string
  status: 'pending' | 'published' | 'rejected' | 'suspended'
  paid: number // active paid extras (kept by database triggers)
  verified: number // 1 = the business has claimed/confirmed this listing and an admin approved it
  verified_at: string | null
  external_id: string // where an imported listing came from, e.g. osm:node/123
  admin_note: string
  source: string
  created_at: string
  updated_at: string
  // joined
  sector_name?: string
  sector_slug?: string
  sector_singular?: string
  place_name?: string
  place_slug?: string
  county?: string
  addons?: string | null // comma separated active add-on keys
  premium?: string | null // comma separated active premium package keys (anywhere)
}

export type Sub = {
  id: number
  site_id: number
  listing_id: number
  kind: string
  package: string
  sector_id: number | null
  place_id: number | null
  price: number
  status: 'pending' | 'active' | 'canceled'
  source: 'stripe' | 'manual'
  checkout_session_id: string
  stripe_subscription_id: string
  stripe_item_id: string
  stripe_price_id: string
  current_period_end: string | null
  ending: number
  trial_end: string | null // set while a free trial runs: when it starts charging
  created_at: string
}

/** The three contact extras bundled at bundle_price, split across them so they add up exactly (e.g. 0.83 + 0.83 + 0.84). */
export function bundlePrices(site: Site): Record<string, number> | null {
  const cfg = dirConfig(site)
  const keys = ['website', 'email', 'phone'].filter((k) => cfg.addons.some((a) => a.key === k))
  if (!cfg.bundle_price || keys.length !== 3) return null
  const full = keys.reduce((t, k) => t + cfg.addons.find((a) => a.key === k)!.price, 0)
  if (cfg.bundle_price >= full) return null
  const pence = Math.round(cfg.bundle_price * 100)
  const each = Math.floor(pence / 3)
  return Object.fromEntries(keys.map((k, i) => [k, (i === 2 ? pence - 2 * each : each) / 100]))
}

export const DEFAULT_ADDONS: DirAddon[] = [
  { key: 'website', label: 'Website link', price: 1, description: 'A clickable link to your website on your listing' },
  { key: 'email', label: 'Email address', price: 1, description: 'Customers can email you straight from your listing' },
  { key: 'phone', label: 'Phone number', price: 1, description: 'Your number, with tap-to-call on mobiles' },
]

export function dirConfig(
  site: Site,
): Required<
  Pick<
    DirectoryConfig,
    'addons' | 'premium' | 'currency' | 'moderate' | 'per_page' | 'account_path' | 'add_path' | 'pricing_path' | 'copy' | 'trial_days' | 'bundle_price'
  >
> &
  DirectoryConfig {
  const d = site.settings.directory || {}
  return {
    ...d,
    addons: d.addons?.length ? d.addons : DEFAULT_ADDONS,
    premium: [...(d.premium || [])].sort((a, b) => (a.rank ?? 99) - (b.rank ?? 99)),
    currency: d.currency || 'gbp',
    moderate: d.moderate !== false,
    per_page: d.per_page || 20,
    account_path: d.account_path || '/account',
    add_path: d.add_path || '/add-listing',
    pricing_path: d.pricing_path || '/pricing',
    copy: d.copy || {},
    trial_days: Math.max(0, Math.min(90, Math.round(d.trial_days ?? 30))),
    bundle_price: Math.max(0, d.bundle_price ?? 2.5),
  }
}

export const hasDirectory = (site: Site) => !!site.settings.directory

export const money = (n: number) => `£${Number.isInteger(n) ? n : n.toFixed(2)}`

// ---------------------------------------------------------------- sectors and places

export async function sectorBySlug(env: Env, siteId: number, slug: string) {
  return env.DB.prepare('SELECT * FROM dir_sectors WHERE site_id = ? AND slug = ?').bind(siteId, slug).first<Sector>()
}

export async function placeBySlug(env: Env, siteId: number, slug: string) {
  return env.DB.prepare('SELECT * FROM dir_places WHERE site_id = ? AND slug = ?').bind(siteId, slug).first<Place>()
}

export async function sectorById(env: Env, id: number | null) {
  return id ? env.DB.prepare('SELECT * FROM dir_sectors WHERE id = ?').bind(id).first<Sector>() : null
}
export async function placeById(env: Env, id: number | null) {
  return id ? env.DB.prepare('SELECT * FROM dir_places WHERE id = ?').bind(id).first<Place>() : null
}

/** Published-listing counts grouped by one column, read from an index in a single pass. */
async function countsBy(env: Env, siteId: number, col: 'sector_id' | 'place_id', where: { sectorId?: number; placeId?: number; placeIds?: number[] } = {}) {
  const cond = [`site_id = ?`, `status = 'published'`]
  const binds: unknown[] = [siteId]
  if (where.sectorId) (cond.push('sector_id = ?'), binds.push(where.sectorId))
  if (where.placeId) (cond.push('place_id = ?'), binds.push(where.placeId))
  if (where.placeIds) {
    if (!where.placeIds.length) return new Map<number, number>()
    ;(cond.push(`place_id IN (${where.placeIds.map(() => '?').join(',')})`), binds.push(...where.placeIds))
  }
  const { results } = await env.DB.prepare(`SELECT ${col} k, COUNT(*) n FROM dir_listings WHERE ${cond.join(' AND ')} GROUP BY ${col}`)
    .bind(...binds)
    .all<{ k: number; n: number }>()
  return new Map(results.map((r) => [r.k, r.n]))
}

/** Every sector with its number of published listings (optionally within one place). */
export async function listSectors(env: Env, siteId: number, placeId?: number) {
  const [{ results }, counts] = await Promise.all([
    env.DB.prepare('SELECT * FROM dir_sectors WHERE site_id = ? ORDER BY sort, name').bind(siteId).all<Sector>(),
    countsBy(env, siteId, 'sector_id', { placeId }),
  ])
  return results.map((s) => ({ ...s, n: counts.get(s.id) || 0 }))
}

/** Places ordered by size, with listing counts (optionally for one sector). */
export async function popularPlaces(env: Env, siteId: number, limit: number, sectorId?: number) {
  const { results } = await env.DB.prepare('SELECT * FROM dir_places WHERE site_id = ? ORDER BY population DESC LIMIT ?').bind(siteId, limit).all<Place>()
  const counts = await countsBy(env, siteId, 'place_id', { sectorId, placeIds: results.map((p) => p.id).slice(0, 90) })
  return results.map((p) => ({ ...p, n: counts.get(p.id) || 0 }))
}

/** Places that have published listings in a sector, busiest first. */
export async function placesWithListings(env: Env, siteId: number, sectorId: number) {
  const counts = [...(await countsBy(env, siteId, 'place_id', { sectorId })).entries()].sort((a, b) => b[1] - a[1]).slice(0, 200)
  if (!counts.length) return []
  const { results } = await env.DB.prepare(`SELECT * FROM dir_places WHERE id IN (${counts.map(() => '?').join(',')})`)
    .bind(...counts.map(([id]) => id))
    .all<Place>()
  const byId = new Map(results.map((p) => [p.id, p]))
  return counts.filter(([id]) => byId.has(id)).map(([id, n]) => ({ ...byId.get(id)!, n }))
}

/** Listing counts for a set of places in one sector (for "near" links). */
export async function sectorCountsIn(env: Env, siteId: number, sectorId: number, placeIds: number[]) {
  return countsBy(env, siteId, 'place_id', { sectorId, placeIds })
}

/** Every place with its listing count, for /locations. One pass over the index. */
export async function allPlacesWithCounts(env: Env, siteId: number) {
  const [{ results }, counts] = await Promise.all([
    env.DB.prepare('SELECT id, slug, name, county, region FROM dir_places WHERE site_id = ? ORDER BY region, name')
      .bind(siteId)
      .all<{ id: number; slug: string; name: string; county: string; region: string }>(),
    countsBy(env, siteId, 'place_id'),
  ])
  return results.map((p) => ({ ...p, n: counts.get(p.id) || 0 }))
}

/** The nearest places to a place, by straight-line distance. */
export async function nearbyPlaces(env: Env, place: Place, limit = 12) {
  if (place.lat == null || place.lng == null) {
    const { results } = await env.DB.prepare(
      "SELECT * FROM dir_places WHERE site_id = ? AND county = ? AND id != ? AND county != '' ORDER BY population DESC LIMIT ?",
    )
      .bind(place.site_id, place.county, place.id, limit)
      .all<Place>()
    return results
  }
  const k = Math.cos((place.lat * Math.PI) / 180)
  const { results } = await env.DB.prepare(
    `SELECT *, ((lat - ?) * (lat - ?) + ((lng - ?) * ?) * ((lng - ?) * ?)) d FROM dir_places
     WHERE site_id = ? AND id != ? AND lat BETWEEN ? AND ? AND lng BETWEEN ? AND ? ORDER BY d LIMIT ?`,
  )
    .bind(place.lat, place.lat, place.lng, k, place.lng, k, place.site_id, place.id, place.lat - 0.5, place.lat + 0.5, place.lng - 0.8, place.lng + 0.8, limit)
    .all<Place>()
  return results
}

export async function suggestPlaces(env: Env, siteId: number, q: string, limit = 8) {
  const { results } = await env.DB.prepare(
    `SELECT name, slug, county FROM dir_places WHERE site_id = ? AND name LIKE ? ORDER BY (name LIKE ?) DESC, population DESC LIMIT ?`,
  )
    .bind(siteId, `%${q}%`, `${q}%`, limit)
    .all<{ name: string; slug: string; county: string }>()
  return results
}

// ---------------------------------------------------------------- listings

const LISTING_SELECT = `
  SELECT l.*, s.name sector_name, s.slug sector_slug, s.singular sector_singular, p.name place_name, p.slug place_slug, p.county,
    (SELECT group_concat(DISTINCT x.kind) FROM dir_subscriptions x WHERE x.listing_id = l.id AND x.status = 'active' AND x.kind != 'premium') addons,
    (SELECT group_concat(DISTINCT x.package) FROM dir_subscriptions x WHERE x.listing_id = l.id AND x.status = 'active' AND x.kind = 'premium') premium
  FROM dir_listings l
  LEFT JOIN dir_sectors s ON s.id = l.sector_id
  LEFT JOIN dir_places p ON p.id = l.place_id`

export async function listingBySlug(env: Env, siteId: number, slug: string, any = false) {
  return env.DB.prepare(`${LISTING_SELECT} WHERE l.site_id = ? AND l.slug = ? ${any ? '' : "AND l.status = 'published'"}`)
    .bind(siteId, slug)
    .first<Listing>()
}

export async function listingById(env: Env, id: number) {
  return env.DB.prepare(`${LISTING_SELECT} WHERE l.id = ?`).bind(id).first<Listing>()
}

export const COUNT_CAP = 1000 // counts above this show as "1,000+" (counting every row costs a read per row)

/** Published listings for a sector and/or place, businesses paying for extras first, then A-Z. */
export async function findListings(
  env: Env,
  siteId: number,
  o: { sectorId?: number; placeId?: number; placeIds?: number[]; q?: string; exclude?: number[]; limit: number; offset?: number },
) {
  const where = [`l.site_id = ?`, `l.status = 'published'`]
  const binds: unknown[] = [siteId]
  if (o.sectorId) (where.push('l.sector_id = ?'), binds.push(o.sectorId))
  if (o.placeId) (where.push('l.place_id = ?'), binds.push(o.placeId))
  if (o.placeIds?.length) (where.push(`l.place_id IN (${o.placeIds.map(() => '?').join(',')})`), binds.push(...o.placeIds))
  if (o.q) {
    // Search reads only what an index can reach (see Cloudflare's D1 guidance on LIKE '%term%'):
    // within a town, any word in the name or summary (only that town's rows are read);
    // otherwise names starting with the words typed, as an index range.
    const q = o.q
      .replace(/[%_\\]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
    if (o.placeId) {
      where.push('(l.name LIKE ? OR l.tagline LIKE ?)')
      binds.push(`%${q}%`, `%${q}%`)
    } else {
      where.push('l.name >= ? COLLATE NOCASE AND l.name < ? COLLATE NOCASE')
      binds.push(q, `${q}\uffff`)
    }
  }
  if (o.exclude?.length) (where.push(`l.id NOT IN (${o.exclude.map(() => '?').join(',')})`), binds.push(...o.exclude))
  const w = where.join(' AND ')
  const [list, count] = await env.DB.batch([
    env.DB.prepare(`${LISTING_SELECT} WHERE ${w} ORDER BY l.paid DESC, l.name LIMIT ? OFFSET ?`).bind(...binds, o.limit, o.offset || 0),
    env.DB.prepare(`SELECT COUNT(*) n FROM (SELECT 1 FROM dir_listings l WHERE ${w} LIMIT ${COUNT_CAP + 1})`).bind(...binds),
  ])
  return { listings: (list.results as Listing[]) || [], total: ((count.results?.[0] as { n: number }) || { n: 0 }).n }
}

/** Published listings in a sector and town that pay for extras (read from the paying end of the list index). */
export async function payingListings(env: Env, siteId: number, sectorId: number, placeId: number, exceptId: number, limit = 12) {
  const { results } = await env.DB.prepare(
    `${LISTING_SELECT} WHERE l.site_id = ? AND l.status = 'published' AND l.sector_id = ? AND l.place_id = ? AND l.paid > 0 AND l.id != ? ORDER BY l.paid DESC, l.name LIMIT ?`,
  )
    .bind(siteId, sectorId, placeId, exceptId, limit)
    .all<Listing>()
  return results
}

/** Listings holding an active premium placement on a page, best package first. */
export async function premiumFor(env: Env, site: Site, sectorId: number | null, placeId: number) {
  // the small subscriptions table first (indexed); most pages have no featured businesses at all
  const pk = await env.DB.prepare(
    `SELECT listing_id, package, MIN(created_at) since FROM dir_subscriptions WHERE site_id = ? AND kind = 'premium' AND status = 'active' AND place_id = ? AND ${
      sectorId ? 'sector_id = ?' : 'sector_id IS NULL'
    } GROUP BY listing_id, package`,
  )
    .bind(...(sectorId ? [site.id, placeId, sectorId] : [site.id, placeId]))
    .all<{ listing_id: number; package: string; since: string }>()
  if (!pk.results.length) return [] as (Listing & { page_package: string })[]
  const ids = [...new Set(pk.results.map((r) => r.listing_id))]
  const { results } = await env.DB.prepare(`${LISTING_SELECT} WHERE l.id IN (${ids.map(() => '?').join(',')}) AND l.status = 'published'`)
    .bind(...ids)
    .all<Listing>()
  const cfg = dirConfig(site)
  const rank = (k: string) => cfg.premium.find((p) => p.key === k)?.rank ?? 99
  const best = new Map<number, { pkg: string; since: string }>()
  for (const r of pk.results) {
    const cur = best.get(r.listing_id)
    if (!cur || rank(r.package) < rank(cur.pkg)) best.set(r.listing_id, { pkg: r.package, since: r.since })
  }
  return results
    .map((l) => ({ ...l, page_package: best.get(l.id)?.pkg || '' }))
    .sort((a, b) => rank(a.page_package) - rank(b.page_package) || (best.get(a.id)!.since < best.get(b.id)!.since ? -1 : 1))
}

/** Taken premium slots for a package on a page (active, plus checkouts started in the last 30 minutes). */
export async function premiumTaken(env: Env, siteId: number, pkg: string, sectorId: number | null, placeId: number, exceptListing = 0) {
  const r = await env.DB.prepare(
    `SELECT COUNT(DISTINCT listing_id) n FROM dir_subscriptions WHERE site_id = ? AND kind = 'premium' AND package = ? AND place_id = ?
       AND ${sectorId ? 'sector_id = ?' : 'sector_id IS NULL'} AND listing_id != ?
       AND (status = 'active' OR (status = 'pending' AND created_at > datetime('now', '-30 minutes')))`,
  )
    .bind(...(sectorId ? [siteId, pkg, placeId, sectorId, exceptListing] : [siteId, pkg, placeId, exceptListing]))
    .first<{ n: number }>()
  return r?.n || 0
}

/** Which contact details a listing may show: its active add-ons plus anything its premium packages include. */
export function visibleContact(site: Site, l: Listing) {
  const cfg = dirConfig(site)
  const on = new Set((l.addons || '').split(',').filter(Boolean))
  for (const pk of (l.premium || '').split(',').filter(Boolean)) for (const k of cfg.premium.find((p) => p.key === pk)?.includes || []) on.add(k)
  const website = on.has('website') && l.website ? (/^https?:\/\//.test(l.website) ? l.website : `https://${l.website}`) : ''
  return {
    website,
    email: on.has('email') ? l.email : '',
    phone: on.has('phone') ? l.phone : '',
    on,
  }
}

export async function listingSubs(env: Env, listingId: number) {
  const { results } = await env.DB.prepare(
    `SELECT x.*, s.name sector_name, s.slug sector_slug, p.name place_name, p.slug place_slug FROM dir_subscriptions x
     LEFT JOIN dir_sectors s ON s.id = x.sector_id LEFT JOIN dir_places p ON p.id = x.place_id
     WHERE x.listing_id = ? AND x.status != 'canceled' ORDER BY x.kind, x.created_at`,
  )
    .bind(listingId)
    .all<Sub & { sector_name?: string; sector_slug?: string; place_name?: string; place_slug?: string }>()
  return results
}

/** A URL-safe slug for a new listing that isn't taken yet. */
export async function freeListingSlug(env: Env, siteId: number, base: string) {
  let slug = base || 'business'
  for (let i = 2; i < 200; i++) {
    const hit = await env.DB.prepare('SELECT 1 FROM dir_listings WHERE site_id = ? AND slug = ?').bind(siteId, slug).first()
    if (!hit) return slug
    slug = `${base}-${i}`
  }
  return `${base}-${Date.now().toString(36)}`
}

export function listingPath(l: Pick<Listing, 'slug'>) {
  return `/business/${l.slug}`
}

export function paragraphs(text: string) {
  return text
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean)
}

/** Fill {{sector}}, {{sector_lower}}, {{singular}}, {{place}}, {{county}} in directory copy. */
export function fillCopy(tpl: string, v: { sector?: Sector | null; place?: Place | null }) {
  const vars: Record<string, string> = {
    sector: v.sector?.name || 'Businesses',
    sector_lower: (v.sector?.name || 'businesses').toLowerCase(),
    singular: v.sector?.singular || (v.sector?.name || 'business').toLowerCase().replace(/s$/, ''),
    place: v.place?.name || 'the UK',
    a: '',
    county: v.place?.county || v.place?.region || '',
    region: v.place?.region || '',
  }
  vars.a = aOrAn(vars.singular) // "{{a}} {{singular}}" → "an accountant"
  return tpl.replace(/\{\{\s*(\w+)\s*\}\}/g, (m, k) => (k in vars ? vars[k] : m))
}

export function aOrAn(word: string) {
  return /^[aeiou]/i.test(word) ? 'an' : 'a'
}
