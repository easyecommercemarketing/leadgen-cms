import type { Env, Site } from '../types'

// Listing stats for the directory: how often a business was seen and how many people tried to contact it.
//
// Pages are served from the edge cache, so the Worker doesn't run on most views. A small script on each
// page sends one beacon to /api/stats instead (see STATS_JS in the layout). Each count is one data point in
// Workers Analytics Engine, which is built for this and costs nothing at this volume; it is never a D1 write.
// Once a day the totals are copied into D1 (dir_listing_daily), where accounts, emails and reports read them.

const DATASET = 'leadgen_dir_stats'
const MAX_POINTS = 25 // per beacon
const BOT_UA = /bot|crawl|spider|slurp|facebookexternalhit|preview|headless|lighthouse|python|curl|wget|java\/|go-http|axios|node-fetch/i

const METHODS = ['phone', 'email', 'website'] as const
type Method = (typeof METHODS)[number]
const okId = (v: unknown) => Number.isInteger(v) && (v as number) > 0 && (v as number) < 1e9
const okMethod = (v: unknown): v is Method => METHODS.includes(v as Method)

/**
 * POST /api/stats  body: {"v":id, "s":[ids], "a":[id,"phone"], "c":[id,"website"]}
 *   v = business page viewed, s = listings shown on a list page, a = greyed contact button clicked, c = shown contact clicked
 */
export async function handleStatsBeacon(req: Request, env: Env, site: Site): Promise<Response> {
  const done = new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } })
  if (req.method !== 'POST' || !env.DIR_STATS) return done
  if (BOT_UA.test(req.headers.get('user-agent') || '')) return done
  let b: any
  try {
    const text = await req.text()
    if (text.length > 4000) return done
    b = JSON.parse(text)
  } catch {
    return done
  }
  const points: [string, string, number][] = []
  if (okId(b?.v)) points.push(['view', '', b.v])
  if (Array.isArray(b?.s)) for (const id of new Set(b.s)) if (okId(id)) points.push(['shown', '', id as number])
  if (Array.isArray(b?.a) && okId(b.a[0]) && okMethod(b.a[1])) points.push(['attempt', b.a[1], b.a[0]])
  if (Array.isArray(b?.c) && okId(b.c[0]) && okMethod(b.c[1])) points.push(['contact', b.c[1], b.c[0]])
  for (const [ev, m, id] of points.slice(0, MAX_POINTS)) {
    env.DIR_STATS.writeDataPoint({ blobs: [ev, m], doubles: [site.id, id], indexes: [String(id)] })
  }
  return done
}

// ---------------------------------------------------------------- daily copy into D1

const day = (d: Date) => d.toISOString().slice(0, 10)
const addDays = (d: string, n: number) => day(new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400_000))

async function aeQuery(env: Env, sql: string): Promise<any[]> {
  const base = (env.STATS_API || 'https://api.cloudflare.com').replace(/\/$/, '')
  const r = await fetch(`${base}/client/v4/accounts/${env.CF_ACCOUNT_ID}/analytics_engine/sql`, {
    method: 'POST',
    headers: { authorization: `Bearer ${env.CF_ANALYTICS_TOKEN}` },
    body: sql,
  })
  const text = await r.text()
  if (!r.ok) throw new Error(`Analytics Engine ${r.status}: ${text.slice(0, 300)}`)
  return (JSON.parse(text).data as any[]) || []
}

type DayRow = { views: number; shown: number; attempt_phone: number; attempt_email: number; attempt_website: number; contacts: number }

/** Copies one day's counts for a site from Analytics Engine into dir_listing_daily (safe to run again). */
async function copyDay(env: Env, site: Site, d: string) {
  const per = new Map<number, DayRow>()
  let cursor = 0
  const LIMIT = 5000
  for (let page = 0; page < 40; page++) {
    const rows = await aeQuery(
      env,
      `SELECT double2 AS lid, blob1 AS ev, blob2 AS m, SUM(_sample_interval) AS n FROM ${DATASET}
       WHERE double1 = ${site.id} AND double2 > ${cursor}
         AND timestamp >= toDateTime('${d} 00:00:00') AND timestamp < toDateTime('${addDays(d, 1)} 00:00:00')
       GROUP BY lid, ev, m ORDER BY lid LIMIT ${LIMIT} FORMAT JSON`,
    )
    let use = rows
    const full = rows.length === LIMIT
    if (full) {
      // the last listing's rows may continue on the next page: leave it for the next query
      const last = Number(rows[rows.length - 1].lid)
      use = rows.filter((r) => Number(r.lid) !== last)
      if (!use.length) use = rows // a single listing filled the page (can't happen with 6 event kinds, but never loop)
    }
    for (const r of use) {
      const id = Number(r.lid)
      const n = Math.round(Number(r.n) || 0)
      if (!okId(id) || !n) continue
      const row = per.get(id) || { views: 0, shown: 0, attempt_phone: 0, attempt_email: 0, attempt_website: 0, contacts: 0 }
      if (r.ev === 'view') row.views += n
      else if (r.ev === 'shown') row.shown += n
      else if (r.ev === 'contact') row.contacts += n
      else if (r.ev === 'attempt' && okMethod(r.m)) row[`attempt_${r.m as Method}`] += n
      per.set(id, row)
      cursor = Math.max(cursor, id)
    }
    if (!full) break
  }
  const stmts = [...per.entries()].map(([id, x]) =>
    env.DB.prepare(
      `INSERT INTO dir_listing_daily (listing_id, day, site_id, views, shown, attempt_phone, attempt_email, attempt_website, contacts)
       SELECT ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM dir_listings WHERE id = ? AND site_id = ?)
       ON CONFLICT (listing_id, day) DO UPDATE SET views = excluded.views, shown = excluded.shown, attempt_phone = excluded.attempt_phone,
         attempt_email = excluded.attempt_email, attempt_website = excluded.attempt_website, contacts = excluded.contacts`,
    ).bind(id, d, site.id, x.views, x.shown, x.attempt_phone, x.attempt_email, x.attempt_website, x.contacts, id, site.id),
  )
  for (let i = 0; i < stmts.length; i += 100) await env.DB.batch(stmts.slice(i, i + 100))
  return per.size
}

export const statsReadable = (env: Env) => !!(env.CF_ACCOUNT_ID && env.CF_ANALYTICS_TOKEN)

/** Copies every finished day not copied yet (up to a month back) into D1. Returns a line for the log. */
export async function copyStats(env: Env, site: Site, now = new Date()): Promise<string> {
  if (!statsReadable(env)) return 'stats: CF_ANALYTICS_TOKEN not set, skipped'
  const yesterday = addDays(day(now), -1)
  const last = (await env.DB.prepare(`SELECT value FROM dir_jobs WHERE site_id = ? AND job = 'stats_day'`).bind(site.id).first<{ value: string }>())?.value
  // catch up on missed days (Analytics Engine keeps three months), at most a month back
  let d = last && last >= addDays(yesterday, -31) ? addDays(last, 1) : addDays(yesterday, last ? -31 : 0)
  const out: string[] = []
  for (; d <= yesterday; d = addDays(d, 1)) {
    const n = await copyDay(env, site, d)
    await env.DB.prepare(
      `INSERT INTO dir_jobs (site_id, job, value) VALUES (?, 'stats_day', ?) ON CONFLICT (site_id, job) DO UPDATE SET value = excluded.value`,
    )
      .bind(site.id, d)
      .run()
    out.push(`${d}: ${n} listings`)
  }
  return `stats: ${out.join(', ') || 'up to date'}`
}

// ---------------------------------------------------------------- reading stats back

export type Totals = DayRow & { attempts: number }

const ZERO: Totals = { views: 0, shown: 0, attempt_phone: 0, attempt_email: 0, attempt_website: 0, contacts: 0, attempts: 0 }

/** Totals per listing between two days (inclusive). */
export async function totalsFor(env: Env, ids: number[], from: string, to: string): Promise<Map<number, Totals>> {
  const out = new Map<number, Totals>()
  if (!ids.length) return out
  for (let i = 0; i < ids.length; i += 90) {
    const chunk = ids.slice(i, i + 90)
    const { results } = await env.DB.prepare(
      `SELECT listing_id, SUM(views) views, SUM(shown) shown, SUM(attempt_phone) attempt_phone, SUM(attempt_email) attempt_email,
         SUM(attempt_website) attempt_website, SUM(contacts) contacts
       FROM dir_listing_daily WHERE listing_id IN (${chunk.map(() => '?').join(',')}) AND day >= ? AND day <= ? GROUP BY listing_id`,
    )
      .bind(...chunk, from, to)
      .all<DayRow & { listing_id: number }>()
    for (const r of results) out.set(r.listing_id, { ...r, attempts: r.attempt_phone + r.attempt_email + r.attempt_website })
  }
  return out
}

export const zeroTotals = () => ({ ...ZERO })

export function sumTotals(list: Totals[]): Totals {
  const t = zeroTotals()
  for (const x of list) for (const k of Object.keys(t) as (keyof Totals)[]) t[k] += x[k]
  return t
}

/** The last n finished days, as [from, to]. */
export function lastDays(n: number, now = new Date()): [string, string] {
  const to = addDays(day(now), -1)
  return [addDays(to, -(n - 1)), to]
}

/** The calendar month before `now`, as [from, to, "2026-12", "December 2026"]. */
export function lastMonth(now = new Date()): [string, string, string, string] {
  const first = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1))
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 0))
  return [day(first), day(end), day(first).slice(0, 7), first.toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' })]
}

/** How many businesses share a listing's sector and town, and how many of them pay for extras. */
export async function competition(env: Env, siteId: number, sectorId: number | null, placeId: number | null, exceptId: number) {
  if (!sectorId || !placeId) return { others: 0, paying: 0 }
  const r = await env.DB.prepare(
    `SELECT COUNT(*) n, COALESCE(SUM(paid > 0), 0) p FROM dir_listings WHERE site_id = ? AND status = 'published' AND sector_id = ? AND place_id = ? AND id != ?`,
  )
    .bind(siteId, sectorId, placeId, exceptId)
    .first<{ n: number; p: number }>()
  return { others: r?.n || 0, paying: r?.p || 0 }
}
