import type { Env, Site } from '../types'
import type { Owner } from './dirauth'
import { bumpCache } from './db'
import { dirConfig, type Sub } from './directory'

// Monthly billing for directory add-ons and premium placements, through Stripe subscriptions.
// Each business has ONE subscription holding every paid extra across their listings, so they get one
// card charge a month rather than one per £1 extra (Stripe's fixed fee per charge would eat a £1 sale).
// Every extra is its own subscription item with its own price, so the same extra can be on several listings.

const api = (env: Env) => (env.STRIPE_API || 'https://api.stripe.com').replace(/\/$/, '')

export const billingOn = (env: Env) => !!env.STRIPE_SECRET_KEY

async function stripe<T = any>(env: Env, method: string, path: string, params?: Record<string, string | number | undefined>, idem?: string): Promise<T> {
  const body = new URLSearchParams()
  for (const [k, v] of Object.entries(params || {})) if (v !== undefined && v !== '') body.append(k, String(v))
  const isGet = method === 'GET'
  const r = await fetch(`${api(env)}${path}${isGet && params ? `?${body}` : ''}`, {
    method,
    headers: {
      authorization: `Bearer ${env.STRIPE_SECRET_KEY}`,
      ...(isGet ? {} : { 'content-type': 'application/x-www-form-urlencoded' }),
      ...(idem ? { 'idempotency-key': idem } : {}),
    },
    body: isGet ? undefined : body,
  })
  const j = (await r.json()) as any
  if (!r.ok) throw new Error(`Stripe ${r.status} ${path}: ${j?.error?.message || 'error'}`)
  return j as T
}

/** One Stripe product per plan (e.g. "Help Me Search: Phone number"), created on first use. */
async function productFor(env: Env, site: Site, key: string, name: string) {
  const k = `${site.id}:product:${key}`
  const hit = await env.DB.prepare('SELECT price_id FROM dir_stripe_prices WHERE key = ?').bind(k).first<{ price_id: string }>()
  if (hit) return hit.price_id
  const p = await stripe<{ id: string }>(
    env,
    'POST',
    '/v1/products',
    { name: `${site.name}: ${name}`, 'metadata[site_id]': site.id, 'metadata[plan]': key },
    `product-${k}`,
  )
  await env.DB.prepare('INSERT OR REPLACE INTO dir_stripe_prices (key, price_id) VALUES (?, ?)').bind(k, p.id).run()
  return p.id
}

async function customerFor(env: Env, site: Site, owner: Owner) {
  if (owner.stripe_customer_id) return owner.stripe_customer_id
  const c = await stripe<{ id: string }>(
    env,
    'POST',
    '/v1/customers',
    { email: owner.email, name: owner.name || undefined, 'metadata[dir_owner]': owner.id, 'metadata[site_id]': site.id },
    `customer-${site.id}-${owner.id}`,
  )
  await env.DB.prepare('UPDATE dir_owners SET stripe_customer_id = ? WHERE id = ?').bind(c.id, owner.id).run()
  owner.stripe_customer_id = c.id
  return c.id
}

export type NewExtra = {
  listing_id: number
  kind: string // add-on key or 'premium'
  package?: string
  sector_id?: number | null
  place_id?: number | null
  price: number // pounds per month
  label: string // shown on the invoice
  plan: string // product key: the add-on key, or premium:<package>
  plan_name: string
}

/** A business's first paid extras come with a free trial (settings.directory.trial_days), once per account. */
export async function trialEligible(env: Env, site: Site, owner: Pick<Owner, 'id'>) {
  if (!dirConfig(site).trial_days) return false
  const had = await env.DB.prepare(
    `SELECT 1 FROM dir_subscriptions x JOIN dir_listings l ON l.id = x.listing_id WHERE l.owner_id = ? AND x.source = 'stripe' AND x.status != 'pending' LIMIT 1`,
  )
    .bind(owner.id)
    .first()
  return !had
}

/** The owner's live subscription, if they have one. */
async function liveSubscription(env: Env, owner: Owner) {
  const { results } = await env.DB.prepare(
    `SELECT DISTINCT x.stripe_subscription_id id FROM dir_subscriptions x JOIN dir_listings l ON l.id = x.listing_id
     WHERE l.owner_id = ? AND x.status = 'active' AND x.source = 'stripe' AND x.stripe_subscription_id != '' ORDER BY x.id DESC`,
  )
    .bind(owner.id)
    .all<{ id: string }>()
  for (const r of results) {
    const sub = await stripe(env, 'GET', `/v1/subscriptions/${r.id}`).catch(() => null)
    if (sub && ['active', 'trialing', 'past_due'].includes(sub.status) && !sub.cancel_at_period_end) return sub
  }
  return null
}

/**
 * Adds paid extras. With a live subscription they're added to it straight away (charged pro rata on the next
 * invoice) and { added } is returned. Otherwise a Stripe Checkout page is created and { url } is returned.
 */
export async function buyExtras(
  env: Env,
  site: Site,
  owner: Owner,
  extras: NewExtra[],
  urls: { success: string; cancel: string },
): Promise<{ url?: string; added?: number; trialEnd?: string | null }> {
  const cfg = dirConfig(site)
  const currency = cfg.currency
  for (const x of extras) (x as any).product = await productFor(env, site, x.plan, x.plan_name)
  const live = await liveSubscription(env, owner)

  if (live) {
    for (const x of extras) {
      const item = await stripe(env, 'POST', '/v1/subscription_items', {
        subscription: live.id,
        'price_data[currency]': currency,
        'price_data[product]': (x as any).product,
        'price_data[unit_amount]': Math.round(x.price * 100),
        'price_data[recurring][interval]': 'month',
        proration_behavior: 'create_prorations',
        'metadata[listing_id]': x.listing_id,
        'metadata[kind]': x.kind,
      })
      await insertRow(env, site, x, 'active', { sub: live.id, item: item.id, price: item.price?.id || '', end: periodEnd(live, item), trial: trialEnd(live) })
    }
    await bumpCache(env, site.id)
    return { added: extras.length, trialEnd: trialEnd(live) }
  }

  const customer = await customerFor(env, site, owner)
  const params: Record<string, string | number | undefined> = {
    mode: 'subscription',
    customer,
    success_url: urls.success,
    cancel_url: urls.cancel,
    allow_promotion_codes: 'true',
    'metadata[dir_site]': site.id,
    'metadata[dir_owner]': owner.id,
    'subscription_data[metadata][dir_site]': site.id,
    'subscription_data[metadata][dir_owner]': owner.id,
  }
  // first-time customers: free for trial_days, then monthly. Stripe still takes card details, so it carries on unless cancelled.
  if (await trialEligible(env, site, owner)) params['subscription_data[trial_period_days]'] = cfg.trial_days
  extras.forEach((x, i) => {
    params[`line_items[${i}][quantity]`] = 1
    params[`line_items[${i}][price_data][currency]`] = currency
    params[`line_items[${i}][price_data][product]`] = (x as any).product
    params[`line_items[${i}][price_data][unit_amount]`] = Math.round(x.price * 100)
    params[`line_items[${i}][price_data][recurring][interval]`] = 'month'
  })
  const session = await stripe<{ id: string; url: string }>(env, 'POST', '/v1/checkout/sessions', params)
  for (const x of extras) await insertRow(env, site, x, 'pending', { session: session.id })
  return { url: session.url }
}

async function insertRow(
  env: Env,
  site: Site,
  x: NewExtra,
  status: string,
  s: { session?: string; sub?: string; item?: string; price?: string; end?: string | null; trial?: string | null },
) {
  await env.DB.prepare(
    `INSERT INTO dir_subscriptions (site_id, listing_id, kind, package, sector_id, place_id, price, status, source, checkout_session_id,
       stripe_subscription_id, stripe_item_id, stripe_price_id, current_period_end, trial_end)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'stripe', ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      site.id,
      x.listing_id,
      x.kind,
      x.package || '',
      x.sector_id ?? null,
      x.place_id ?? null,
      x.price,
      status,
      s.session || '',
      s.sub || '',
      s.item || '',
      s.price || '',
      s.end || null,
      s.trial || null,
    )
    .run()
}

const sqlTime = (t: number) => new Date(t * 1000).toISOString().slice(0, 19).replace('T', ' ')
const trialEnd = (sub: any) => (sub?.status === 'trialing' && sub.trial_end ? sqlTime(sub.trial_end) : null)

function periodEnd(sub: any, item?: any): string | null {
  const t = item?.current_period_end ?? sub?.current_period_end ?? sub?.items?.data?.[0]?.current_period_end
  return t ? sqlTime(t) : null
}

/**
 * Brings our rows in line with a Stripe subscription. Called by the webhook and after checkout.
 * With a checkout session id, that checkout's pending rows are matched to the new subscription's items.
 */
export async function syncSubscription(env: Env, subId: string, sessionId?: string) {
  const sub = await stripe(env, 'GET', `/v1/subscriptions/${subId}`, { 'expand[]': 'items.data.price' })
  const alive = ['active', 'trialing', 'past_due'].includes(sub.status)
  const items: any[] = sub.items?.data || []
  const siteIds = new Set<number>()

  if (sessionId) {
    const { results: pending } = await env.DB.prepare(`SELECT * FROM dir_subscriptions WHERE checkout_session_id = ? AND status = 'pending' ORDER BY id`)
      .bind(sessionId)
      .all<Sub>()
    const taken = new Set(
      (
        await env.DB.prepare('SELECT stripe_item_id FROM dir_subscriptions WHERE stripe_subscription_id = ?').bind(subId).all<{ stripe_item_id: string }>()
      ).results.map((r) => r.stripe_item_id),
    )
    for (const row of pending) {
      // match by product and amount, in order
      const plan = row.kind === 'premium' ? `premium:${row.package}` : row.kind
      const productId = (
        await env.DB.prepare('SELECT price_id FROM dir_stripe_prices WHERE key = ?').bind(`${row.site_id}:product:${plan}`).first<{ price_id: string }>()
      )?.price_id
      const item = items.find(
        (it) =>
          !taken.has(it.id) &&
          (it.price?.product === productId || it.price?.product?.id === productId) &&
          it.price?.unit_amount === Math.round(row.price * 100),
      )
      if (!item) continue
      taken.add(item.id)
      await env.DB.prepare(
        `UPDATE dir_subscriptions SET status = ?, stripe_subscription_id = ?, stripe_item_id = ?, stripe_price_id = ?, current_period_end = ?, trial_end = ?, updated_at = datetime('now') WHERE id = ?`,
      )
        .bind(alive ? 'active' : 'canceled', subId, item.id, item.price?.id || '', periodEnd(sub, item), trialEnd(sub), row.id)
        .run()
      siteIds.add(row.site_id)
    }
  }

  const { results: rows } = await env.DB.prepare(`SELECT * FROM dir_subscriptions WHERE stripe_subscription_id = ? AND status != 'pending'`)
    .bind(subId)
    .all<Sub>()
  for (const row of rows) {
    const item = items.find((it) => it.id === row.stripe_item_id)
    const status = alive && item ? 'active' : 'canceled'
    const ending = sub.cancel_at_period_end ? 1 : 0
    await env.DB.prepare(
      `UPDATE dir_subscriptions SET status = ?, ending = ?, current_period_end = ?, trial_end = ?, updated_at = datetime('now') WHERE id = ?`,
    )
      .bind(status, status === 'active' ? ending : 0, periodEnd(sub, item) || row.current_period_end, trialEnd(sub), row.id)
      .run()
    siteIds.add(row.site_id)
  }
  for (const id of siteIds) await bumpCache(env, id)
  return { status: sub.status, rows: rows.length }
}

/** Turns off one paid extra. Other extras are removed at once with a credit; the last one runs to the end of the month paid for. */
export async function cancelExtra(env: Env, site: Site, row: Sub): Promise<string> {
  if (row.source === 'manual' || !row.stripe_subscription_id) {
    await env.DB.prepare(`UPDATE dir_subscriptions SET status = 'canceled', updated_at = datetime('now') WHERE id = ?`).bind(row.id).run()
    await bumpCache(env, site.id)
    return 'Removed.'
  }
  const sub = await stripe(env, 'GET', `/v1/subscriptions/${row.stripe_subscription_id}`)
  const items: any[] = sub.items?.data || []
  if (items.length > 1) {
    await stripe(env, 'DELETE', `/v1/subscription_items/${row.stripe_item_id}`, { proration_behavior: 'create_prorations' })
    await env.DB.prepare(`UPDATE dir_subscriptions SET status = 'canceled', updated_at = datetime('now') WHERE id = ?`).bind(row.id).run()
    await bumpCache(env, site.id)
    return 'Removed. Any unused time is credited against your next bill.'
  }
  await stripe(env, 'POST', `/v1/subscriptions/${row.stripe_subscription_id}`, { cancel_at_period_end: 'true' })
  await env.DB.prepare(`UPDATE dir_subscriptions SET ending = 1, updated_at = datetime('now') WHERE id = ?`).bind(row.id).run()
  return `Cancelled. It stays on until ${row.current_period_end ? row.current_period_end.slice(0, 10) : 'the end of the month you have paid for'}.`
}

/** Stripe's hosted page for changing card details, seeing invoices and cancelling. */
export async function portalUrl(env: Env, owner: Owner, returnUrl: string) {
  if (!owner.stripe_customer_id) return null
  const s = await stripe<{ url: string }>(env, 'POST', '/v1/billing_portal/sessions', { customer: owner.stripe_customer_id, return_url: returnUrl })
  return s.url
}

export async function getCheckoutSession(env: Env, id: string) {
  return stripe(env, 'GET', `/v1/checkout/sessions/${id}`)
}
