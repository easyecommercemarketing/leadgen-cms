import { raw } from 'hono/html'
import type { Env, Site } from '../types'
import { bumpCache } from '../lib/db'
import { slugify } from '../lib/util'
import { verifyTurnstile } from './lead'
import {
  clearCookie,
  consumeLoginToken,
  createLoginLink,
  currentOwner,
  emailButton,
  emailShell,
  endSession,
  findOrCreateOwner,
  normEmail,
  ownerByEmail,
  safeNext,
  sendEmail,
  sessionCookie,
  startSession,
  type Owner,
} from '../lib/dirauth'
import {
  bundlePrices,
  dirConfig,
  freeListingSlug,
  payingListings,
  visibleContact,
  listingById,
  listingPath,
  listingSubs,
  money,
  placeBySlug,
  premiumTaken,
  sectorBySlug,
  suggestPlaces,
  type Listing,
  type Place,
  type Sector,
  type Sub,
} from '../lib/directory'
import { billingOn, buyExtras, cancelExtra, getCheckoutSession, portalUrl, syncSubscription, trialEligible, type NewExtra } from '../lib/dirbilling'
import { competition, handleStatsBeacon, lastDays, totalsFor, zeroTotals, type Totals } from '../lib/dirstats'
import { unsubscribe } from '../lib/dirmail'
import { Layout } from '../render/layout'
import { renderSearch } from '../render/directory'

// Business accounts for the directory: adding a listing, logging in by email link, editing listings,
// and buying or cancelling paid extras. None of these pages are cached.

type Req = { req: Request; env: Env; site: Site; ctx: ExecutionContext; url: URL; base: string }

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)

function go(r: Req, path: string, params: Record<string, string> = {}, headers: Record<string, string> = {}) {
  const u = new URL(r.base + path, r.url)
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v)
  return new Response(null, { status: 303, headers: { location: u.toString(), 'cache-control': 'no-store', ...headers } })
}

async function page(r: Req, title: string, body: any, status = 200) {
  const node = (
    <Layout site={r.site} seo={{ title: `${title} | ${r.site.name}`, path: '/account', noindex: true }} bodyClass="dir">
      <section class="acct">
        <div class="wrap">{body}</div>
      </section>
    </Layout>
  )
  return new Response('<!doctype html>' + (await Promise.resolve(node)).toString(), {
    status,
    headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' },
  })
}

function Flash(props: { url: URL }) {
  const msg = props.url.searchParams.get('msg')
  const err = props.url.searchParams.get('err')
  return (
    <>
      {msg ? <div class="flash">{msg}</div> : null}
      {err ? <div class="flash err">{err}</div> : null}
    </>
  )
}

// ---------------------------------------------------------------- validation helpers

function cleanUrl(v: string) {
  let s = v.trim()
  if (!s) return ''
  if (!/^https?:\/\//i.test(s)) s = `https://${s}`
  try {
    const u = new URL(s)
    return /\./.test(u.hostname) ? u.toString().replace(/\/$/, '') : null
  } catch {
    return null
  }
}

function cleanPhone(v: string) {
  const s = v.trim()
  if (!s) return ''
  const digits = s.replace(/[^\d]/g, '')
  return digits.length >= 9 && digits.length <= 15 && /^[\d\s+()-]+$/.test(s) ? s.replace(/\s+/g, ' ') : null
}

async function resolvePlace(env: Env, siteId: number, v: string): Promise<Place | null> {
  const s = v.trim().toLowerCase()
  if (!s) return null
  return (
    (await env.DB.prepare('SELECT * FROM dir_places WHERE site_id = ? AND (lower(name) = ? OR slug = ?) ORDER BY population DESC LIMIT 1')
      .bind(siteId, s, slugify(s))
      .first<Place>()) || null
  )
}

const str = (f: FormData, k: string, max = 200) =>
  String(f.get(k) ?? '')
    .trim()
    .slice(0, max)

type ListingFields = {
  name: string
  tagline: string
  description: string
  address: string
  postcode: string
  website: string
  email: string
  phone: string
  hours: string
  logo?: string
}

async function readListingForm(r: Req, f: FormData): Promise<{ v?: ListingFields & { sector: Sector; place: Place }; error?: string }> {
  const name = str(f, 'name', 120)
  const sector = await sectorBySlug(r.env, r.site.id, str(f, 'sector', 80))
  const place = await resolvePlace(r.env, r.site.id, str(f, 'place', 80))
  if (!name) return { error: 'Please enter your business name.' }
  if (!sector) return { error: 'Please choose a sector.' }
  if (!place) return { error: `We couldn't find the town “${str(f, 'place', 80)}”. Start typing and pick it from the list, or choose the nearest town.` }
  const website = cleanUrl(str(f, 'website'))
  if (website === null) return { error: 'That website address doesn’t look right.' }
  const emailRaw = str(f, 'email')
  const email = emailRaw ? normEmail(emailRaw) : ''
  if (emailRaw && !email) return { error: 'That email address doesn’t look right.' }
  const phone = cleanPhone(str(f, 'phone', 30))
  if (phone === null) return { error: 'That phone number doesn’t look right.' }
  return {
    v: {
      name,
      sector,
      place,
      tagline: str(f, 'tagline', 140),
      description: str(f, 'description', 3000),
      address: str(f, 'address', 160),
      postcode: str(f, 'postcode', 10).toUpperCase(),
      website,
      email,
      phone,
      hours: str(f, 'hours', 600),
    },
  }
}

function addonExtra(site: Site, listing: { id: number; name: string }, key: string, price?: number): NewExtra | null {
  const a = dirConfig(site).addons.find((x) => x.key === key)
  if (!a) return null
  return { listing_id: listing.id, kind: a.key, price: price ?? a.price, label: `${a.label}: ${listing.name}`, plan: a.key, plan_name: a.label }
}

const shortDate = (sql: string | null) => {
  const d = sql ? new Date(sql.replace(' ', 'T') + 'Z') : null
  return d && !isNaN(d.getTime()) ? d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' }) : ''
}
const inFuture = (sql: string | null) => !!sql && Date.parse(sql.replace(' ', 'T') + 'Z') > Date.now()
const trialWords = (days: number) => (days === 30 ? 'first month' : `first ${days} days`)

/** Query params that make the page record GA4 conversion events once it loads (see GA_EVENTS_JS in the layout). */
function ev(names: string[], o: { value?: number; tid?: string; items?: { key: string; price: number }[] } = {}): Record<string, string> {
  return {
    ev: names.join(','),
    ...(o.value ? { ev_value: String(o.value) } : {}),
    ...(o.tid ? { ev_tid: o.tid } : {}),
    ...(o.items?.length ? { ev_items: o.items.map((i) => `${i.key}:${i.price}`).join(',') } : {}),
  }
}

const itemKey = (x: { kind: string; package?: string }) => (x.kind === 'premium' ? `premium-${x.package}` : x.kind)

function checkoutUrls(r: Req, cancelPath: string, signup = false) {
  return {
    success: `${r.url.origin}${r.base}${dirConfig(r.site).account_path}/checkout-done?session_id={CHECKOUT_SESSION_ID}${signup ? '&signup=1' : ''}`,
    cancel: `${r.url.origin}${r.base}${cancelPath}`,
  }
}

async function notifyAdmin(r: Req, subject: string, html: string) {
  const to = r.site.settings.notify_email
  if (to) r.ctx.waitUntil(sendEmail(r.env, r.site, to, subject, emailShell(r.site, html)))
}

/** Sends (or in local dev, shows) a login link. Returns the link when it should be shown on screen. */
async function sendLoginLink(r: Req, owner: Owner, next: string, intro: string) {
  const link = await createLoginLink(r.env, r.url.origin, r.base, owner, next)
  const ok = await sendEmail(
    r.env,
    r.site,
    owner.email,
    `Your ${r.site.name} login link`,
    emailShell(
      r.site,
      `<p>Hi ${esc(owner.name.split(' ')[0] || 'there')},</p><p>${intro}</p>${emailButton(r.site, link, 'Log in to my account')}<p style="color:#666;font-size:13px">This link works once and expires in an hour. If you didn't ask for it, you can ignore this email.</p>`,
    ),
  )
  return !ok && r.env.DEV_SHOW_LOGIN_LINKS === 'true' ? link : ''
}

// ---------------------------------------------------------------- signup

async function signup(r: Req) {
  const cfg = dirConfig(r.site)
  const f = await r.req.formData()
  const back = (error: string) => go(r, cfg.add_path, { error })
  if (str(f, '_hp')) return go(r, `${cfg.account_path}/check-email`)
  if (r.env.TURNSTILE_SECRET && r.site.settings.turnstile_sitekey) {
    if (!(await verifyTurnstile(r.env, str(f, 'cf-turnstile-response', 4000), r.req.headers.get('cf-connecting-ip'))))
      return back('The spam check failed. Please try again.')
  }
  const { v, error } = await readListingForm(r, f)
  if (!v) return back(error!)
  if (!f.get('terms')) return back('Please agree to the terms.')

  let owner = await currentOwner(r.env, r.site, r.req)
  const loggedIn = !!owner
  if (!owner) {
    const email = normEmail(str(f, 'owner_email'))
    const ownerName = str(f, 'owner_name', 80)
    if (!email) return back('Please enter your email address so you can manage your listing.')
    if (!ownerName) return back('Please enter your name.')
    owner = await findOrCreateOwner(r.env, r.site.id, email, ownerName)
  }
  const n = await r.env.DB.prepare('SELECT COUNT(*) n FROM dir_listings WHERE owner_id = ?').bind(owner.id).first<{ n: number }>()
  if ((n?.n || 0) >= 25) return back('You have reached the maximum number of listings for one account. Contact us to add more.')
  const dupe = await r.env.DB.prepare('SELECT id FROM dir_listings WHERE owner_id = ? AND lower(name) = ? AND place_id = ?')
    .bind(owner.id, v.name.toLowerCase(), v.place.id)
    .first()
  if (dupe)
    return loggedIn
      ? go(r, cfg.account_path, { err: `You've already listed ${v.name} in ${v.place.name}.` })
      : back(`${v.name} in ${v.place.name} is already listed on this account. Log in to manage it.`)

  const addons = f
    .getAll('addons')
    .map(String)
    .filter((k) => cfg.addons.some((a) => a.key === k))
  for (const k of addons) if (!(v as any)[k]) return back(`Please fill in your ${cfg.addons.find((a) => a.key === k)!.label.toLowerCase()}, or untick it.`)

  const slug = await freeListingSlug(r.env, r.site.id, slugify(`${v.name} ${v.place.name}`))
  const status = !cfg.moderate && loggedIn ? 'published' : 'pending'
  const row = await r.env.DB.prepare(
    `INSERT INTO dir_listings (site_id, owner_id, slug, name, sector_id, place_id, tagline, description, address, postcode, website, email, phone, hours, status, source)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'signup') RETURNING id`,
  )
    .bind(
      r.site.id,
      owner.id,
      slug,
      v.name,
      v.sector.id,
      v.place.id,
      v.tagline,
      v.description,
      v.address,
      v.postcode,
      v.website,
      v.email,
      v.phone,
      v.hours,
      status,
    )
    .first<{ id: number }>()
  const listing = { id: row!.id, name: v.name }
  if (status === 'published') await bumpCache(r.env, r.site.id)

  await notifyAdmin(
    r,
    `New listing${cfg.moderate ? ' to approve' : ''}: ${v.name} (${v.sector.name}, ${v.place.name})`,
    `<p><b>${esc(v.name)}</b>: ${esc(v.sector.name)} in ${esc(v.place.name)}</p><p>Owner: ${esc(owner.name)} &lt;${esc(owner.email)}&gt;</p>${
      addons.length ? `<p>Add-ons chosen: ${esc(addons.join(', '))}</p>` : ''
    }<p>${cfg.moderate ? 'Approve it in the CMS under Directory.' : ''}</p>`,
  )

  // paid add-ons: straight to Stripe
  if (addons.length && billingOn(r.env)) {
    try {
      const bp = addons.length === 3 ? bundlePrices(r.site) : null
      const extras = addons.map((k) => addonExtra(r.site, listing, k, bp?.[k])!)
      const res = await buyExtras(
        r.env,
        r.site,
        owner,
        extras,
        checkoutUrls(r, `${cfg.account_path}/check-email?cancelled=1&ev=sign_up&e=${encodeURIComponent(owner.email)}`, true),
      )
      if (res.url) {
        // they'll be logged in when they come back from Stripe; still send the link in case they don't
        if (!loggedIn)
          r.ctx.waitUntil(
            sendLoginLink(r, owner, '', `Thanks for adding <b>${esc(v.name)}</b> to ${esc(r.site.name)}. Use this link to log in and manage your listing.`),
          )
        return new Response(null, { status: 303, headers: { location: res.url } })
      }
      return go(r, cfg.account_path, {
        msg: `${v.name} has been added with your extras.`,
        ...ev(['sign_up', 'purchase'], {
          value: extras.reduce((t, x) => t + x.price, 0),
          tid: `add-${listing.id}-${Date.now()}`,
          items: extras.map((x) => ({ key: itemKey(x), price: x.price })),
        }),
      })
    } catch (e) {
      console.error(`directory signup: checkout failed for listing ${listing.id}: ${e}`)
      if (loggedIn)
        return go(r, cfg.account_path, {
          err: 'Your listing was saved, but the payment page would not open. Please try switching the extras on again from your listing.',
        })
    }
  }

  if (loggedIn)
    return go(r, cfg.account_path, {
      msg: cfg.moderate ? `Thanks! ${v.name} will appear once we've checked it (usually within a day).` : `${v.name} is now live.`,
      ...ev(['sign_up']),
    })
  const shown = await sendLoginLink(
    r,
    owner,
    '',
    `Thanks for adding <b>${esc(v.name)}</b> to ${esc(r.site.name)}. Please confirm your email address with the button below. You can then manage your listing${
      addons.length ? ' and switch on your contact details' : ''
    }.`,
  )
  return go(r, `${cfg.account_path}/check-email`, {
    e: owner.email,
    ...(shown ? { dev_link: shown } : {}),
    ...(addons.length && !billingOn(r.env) ? { unpaid: '1' } : {}),
    ...ev(['sign_up']),
  })
}

// ---------------------------------------------------------------- pages

function LoginForm(props: { r: Req; next?: string; email?: string }) {
  const cfg = dirConfig(props.r.site)
  return (
    <div class="panel" style="max-width:520px;margin:0 auto">
      <h1 style="font-size:1.7rem">Log in to manage your listing</h1>
      <p class="muted">Enter the email address you used when you listed your business. We'll email you a link to log in. No password needed.</p>
      <form class="form" method="post" action={`${cfg.account_path}/login`}>
        <input type="hidden" name="next" value={props.next || ''} />
        <div class="full">
          <label for="l-email">Email address</label>
          <input id="l-email" name="email" type="email" required autocomplete="email" value={props.email || ''} />
        </div>
        <div class="full">
          <button class="btn lg block">Email me a login link</button>
        </div>
      </form>
      <p class="small muted" style="margin-top:16px">
        Not listed yet? <a href={cfg.add_path}>Add your business free</a>.
      </p>
    </div>
  )
}

function statusPill(s: string) {
  const map: Record<string, [string, string]> = {
    published: ['ok', 'Live'],
    pending: ['wait', 'Awaiting approval'],
    rejected: ['no', 'Not approved'],
    suspended: ['no', 'Suspended'],
  }
  const [c, label] = map[s] || ['', s]
  return <span class={`pill ${c}`}>{label}</span>
}

async function dashboard(r: Req, owner: Owner) {
  const cfg = dirConfig(r.site)
  const { results } = await r.env.DB.prepare(
    `SELECT l.*, s.name sector_name, p.name place_name,
       (SELECT group_concat(DISTINCT x.kind) FROM dir_subscriptions x WHERE x.listing_id = l.id AND x.status = 'active' AND x.kind != 'premium') addons,
       (SELECT COUNT(*) FROM dir_subscriptions x WHERE x.listing_id = l.id AND x.status = 'active' AND x.kind = 'premium') n_premium,
       (SELECT SUM(price) FROM dir_subscriptions x WHERE x.listing_id = l.id AND x.status = 'active' AND x.source = 'stripe' AND x.ending = 0) monthly
     FROM dir_listings l LEFT JOIN dir_sectors s ON s.id = l.sector_id LEFT JOIN dir_places p ON p.id = l.place_id
     WHERE l.owner_id = ? ORDER BY l.created_at DESC`,
  )
    .bind(owner.id)
    .all<Listing & { n_premium: number; monthly: number | null }>()
  const total = results.reduce((t, l) => t + (l.monthly || 0), 0)
  const [from, to] = lastDays(30)
  const stats = await totalsFor(
    r.env,
    results.map((l) => l.id),
    from,
    to,
  )
  const statLine = (l: Listing) => {
    const t = stats.get(l.id)
    if (!t || !(t.views + t.shown + t.attempts + t.contacts)) return <span class="muted">Numbers appear from the day after it goes live</span>
    return (
      <>
        {t.views.toLocaleString('en-GB')} views · shown {t.shown.toLocaleString('en-GB')} times
        {t.attempts ? <div class="nudge">Customers tried to contact you {t.attempts === 1 ? 'once' : `${t.attempts} times`}</div> : null}
        {t.contacts ? (
          <div>
            {t.contacts} {t.contacts === 1 ? 'click' : 'clicks'} on your contact details
          </div>
        ) : null}
      </>
    )
  }
  return page(
    r,
    'Your account',
    <>
      <div class="bar" style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:12px;margin-bottom:18px">
        <div>
          <h1 style="margin:0">Your listings</h1>
          <p class="muted" style="margin:0">
            Logged in as {owner.email}
            {total ? ` · ${money(total)} a month` : ''}
          </p>
        </div>
        <div class="btns" style="margin:0">
          <a class="btn" href={cfg.add_path}>
            + Add a business
          </a>
          {owner.stripe_customer_id && billingOn(r.env) ? (
            <a class="btn ghost" href={`${cfg.account_path}/billing`}>
              Billing and invoices
            </a>
          ) : null}
          <form method="post" action={`${cfg.account_path}/logout`} class="inline">
            <button class="linkbtn">Log out</button>
          </form>
        </div>
      </div>
      <Flash url={r.url} />
      {results.length ? (
        <div class="panel">
          <table>
            <thead>
              <tr>
                <th>Business</th>
                <th>Status</th>
                <th>Showing</th>
                <th>Last 30 days</th>
                <th>Per month</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {results.map((l) => (
                <tr>
                  <td>
                    {l.status === 'published' ? (
                      <a href={listingPath(l)}>
                        <b>{l.name}</b>
                      </a>
                    ) : (
                      <b>{l.name}</b>
                    )}
                    <div class="small muted">
                      {l.sector_name} · {l.place_name}
                    </div>
                  </td>
                  <td>
                    {statusPill(l.status)}{' '}
                    {l.verified ? (
                      <span class="pill ok">✓ Verified</span>
                    ) : l.status === 'published' ? (
                      <a class="small" href={`${cfg.account_path}/claim/${l.slug}`}>
                        Get verified
                      </a>
                    ) : null}
                  </td>
                  <td class="small">
                    {[
                      ...(l.addons || '')
                        .split(',')
                        .filter(Boolean)
                        .map((k) => cfg.addons.find((a) => a.key === k)?.label || k),
                      ...(l.n_premium ? [`${l.n_premium} featured ${l.n_premium === 1 ? 'spot' : 'spots'}`] : []),
                    ].join(', ') || <span class="muted">Free listing</span>}
                  </td>
                  <td class="small">{l.status === 'published' ? statLine(l) : null}</td>
                  <td>{l.monthly ? money(l.monthly) : '£0'}</td>
                  <td>
                    <a class="btn" style="padding:8px 16px" href={`${cfg.account_path}/listing/${l.id}`}>
                      Manage
                    </a>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div class="panel">
          <p>You haven't listed a business yet.</p>
          <a class="btn" href={cfg.add_path}>
            Add your business free
          </a>
        </div>
      )}
      {cfg.premium.length ? (
        <div class="panel" style="background:var(--c-cream)">
          <h2>Get to the top of your town's page</h2>
          <p>
            Featured spots put your business above every free listing on the page you choose, from {money(Math.min(...cfg.premium.map((p) => p.price)))} a
            month. <a href={`${cfg.account_path}/premium`}>Choose a page →</a>
          </p>
        </div>
      ) : null}
    </>,
  )
}

async function ownedListing(r: Req, owner: Owner, id: number) {
  const l = await listingById(r.env, id)
  return l && l.owner_id === owner.id && l.site_id === r.site.id ? l : null
}

async function sectorOptions(env: Env, siteId: number) {
  const { results } = await env.DB.prepare('SELECT * FROM dir_sectors WHERE site_id = ? ORDER BY grp, sort, name').bind(siteId).all<Sector>()
  return results
}

function StatsPanel(props: { t: Totals; comp: { others: number; paying: number }; l: Listing; anyOn: boolean }) {
  const { t, comp, l } = props
  const n = (v: number) => v.toLocaleString('en-GB')
  const where = (count: number) =>
    `${count === 1 ? l.sector_singular || 'business' : (l.sector_name || 'businesses').toLowerCase()} in ${l.place_name || 'your town'}`
  const empty = !(t.views + t.shown + t.attempts + t.contacts)
  return (
    <div class="panel">
      <h2 style="margin-bottom:4px">How your listing did in the last 30 days</h2>
      {empty ? (
        <p class="muted small">Your numbers appear here from the day after your listing goes live. They update once a day and only count real visitors.</p>
      ) : (
        <>
          <div class="statgrid">
            <div>
              <b>{n(t.views)}</b>
              <span>views of your listing</span>
            </div>
            <div>
              <b>{n(t.shown)}</b>
              <span>times shown in lists and searches</span>
            </div>
            {t.attempts || !props.anyOn ? (
              <div>
                <b>{n(t.attempts)}</b>
                <span>tries to find details you don't show</span>
              </div>
            ) : null}
            {props.anyOn ? (
              <div>
                <b>{n(t.contacts)}</b>
                <span>clicks on your phone, email or website</span>
              </div>
            ) : null}
          </div>
          <p class="small muted" style="margin:0">
            Updated once a day. Only real visitors are counted, not search engine robots.
          </p>
        </>
      )}
      {comp.others ? (
        <p class="small" style="margin:10px 0 0">
          {n(comp.others)} other {where(comp.others)} {comp.others === 1 ? 'is' : 'are'} listed
          {comp.paying ? `, and ${n(comp.paying)} of them ${comp.paying === 1 ? 'shows its' : 'show their'} contact details` : ''}.
        </p>
      ) : null}
    </div>
  )
}

async function listingPage(r: Req, owner: Owner, l: Listing) {
  const cfg = dirConfig(r.site)
  const [subs, sectors] = await Promise.all([listingSubs(r.env, l.id), sectorOptions(r.env, r.site.id)])
  const active = (k: string) => subs.find((x) => x.kind === k && x.status === 'active')
  const premium = subs.filter((x) => x.kind === 'premium' && x.status === 'active')
  const included = new Set(premium.flatMap((x) => cfg.premium.find((p) => p.key === x.package)?.includes || []))
  const [from, to] = lastDays(30)
  const [t, comp, trial] = await Promise.all([
    totalsFor(r.env, [l.id], from, to).then((m) => m.get(l.id) || zeroTotals()),
    competition(r.env, r.site.id, l.sector_id, l.place_id, l.id),
    billingOn(r.env) ? trialEligible(r.env, r.site, owner) : Promise.resolve(false),
  ])
  const bp = bundlePrices(r.site)
  const noneOn = cfg.addons.every((a) => !active(a.key) && !included.has(a.key))
  const attemptsFor = (k: string) => (t as any)[`attempt_${k}`] || 0
  const field = (name: string, label: string, value: string, o: { type?: string; max?: number; full?: boolean; help?: string } = {}) => (
    <div class={o.full ? 'full' : undefined}>
      <label for={`e-${name}`}>
        {label}
        {o.help ? (
          <span class="muted" style="font-weight:400">
            {' '}
            · {o.help}
          </span>
        ) : null}
      </label>
      {o.type === 'textarea' ? (
        <textarea id={`e-${name}`} name={name} maxlength={o.max}>
          {value}
        </textarea>
      ) : (
        <input id={`e-${name}`} name={name} type={o.type || 'text'} value={value} maxlength={o.max} />
      )}
    </div>
  )
  return page(
    r,
    l.name,
    <>
      <p class="small">
        <a href={cfg.account_path}>← Your listings</a>
      </p>
      <div style="display:flex;gap:12px;align-items:center;flex-wrap:wrap">
        <h1 style="margin:0">{l.name}</h1>
        {statusPill(l.status)}
        {l.verified ? (
          <span class="pill ok">✓ Verified</span>
        ) : l.status === 'published' ? (
          <a href={`${cfg.account_path}/claim/${l.slug}`}>Get the Verified badge</a>
        ) : null}
        {l.status === 'published' ? <a href={listingPath(l)}>View live listing ↗</a> : null}
      </div>
      {l.status === 'rejected' && l.admin_note ? <div class="flash err">{l.admin_note}</div> : null}
      <div style="height:16px"></div>
      <Flash url={r.url} />
      {l.status === 'published' ? <StatsPanel t={t} comp={comp} l={l} anyOn={!noneOn} /> : null}
      <div class="dgrid">
        <div class="panel">
          <h2>Listing details</h2>
          <form class="form" method="post" action={`${cfg.account_path}/listing/${l.id}`}>
            {field('name', 'Business name', l.name, { full: true, max: 120 })}
            <div>
              <label for="e-sector">Sector</label>
              <select id="e-sector" name="sector" required>
                {sectors.map((s) => (
                  <option value={s.slug} selected={s.id === l.sector_id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label for="e-place">Town or city</label>
              <input id="e-place" name="place" class="place-input" value={l.place_name || ''} required autocomplete="off" />
            </div>
            {field('tagline', 'One-line summary', l.tagline, { full: true, max: 140 })}
            {field('description', 'About your business', l.description, { type: 'textarea', full: true, max: 3000 })}
            {field('address', 'Street address', l.address, { max: 160 })}
            {field('postcode', 'Postcode', l.postcode, { max: 10 })}
            {field('hours', 'Opening hours', l.hours, { type: 'textarea', full: true, max: 600, help: 'one line per day or range' })}
            <h3 class="full" style="margin-top:6px">
              Contact details
            </h3>
            <p class="full small muted" style="margin:0">
              Saved now, shown on your listing while the matching extra below is switched on.
            </p>
            {field('phone', 'Phone number', l.phone, { type: 'tel', max: 30 })}
            {field('email', 'Email address', l.email, { type: 'email', max: 200 })}
            {field('website', 'Website', l.website, { type: 'url', full: true, max: 200 })}
            <div class="full">
              <button class="btn lg block">Save changes</button>
            </div>
          </form>
        </div>
        <aside class="dside">
          <div class="panel">
            <h2>Contact extras</h2>
            <table>
              <tbody>
                {cfg.addons.map((a) => {
                  const row = active(a.key)
                  const inc = included.has(a.key)
                  return (
                    <tr>
                      <td>
                        <b>{a.label}</b>
                        <div class="small muted">
                          {row
                            ? (row.ending
                                ? `Ends ${row.current_period_end?.slice(0, 10) || 'soon'}`
                                : row.source === 'manual'
                                  ? 'On (complimentary)'
                                  : inFuture(row.trial_end)
                                    ? `On · free until ${shortDate(row.trial_end)}, then ${money(row.price)}/month`
                                    : `On · ${money(row.price)}/month`) +
                              (inc && !row.ending && row.source !== 'manual' ? '. Your featured spot already includes this, so you can turn it off.' : '')
                            : inc
                              ? 'Included in your featured spot'
                              : trial
                                ? `Free for ${cfg.trial_days} days, then ${money(a.price)}/month`
                                : `${money(a.price)}/month`}
                        </div>
                        {!row && !inc && attemptsFor(a.key) ? (
                          <div class="nudge">
                            Someone looked for your {a.label.toLowerCase()} {attemptsFor(a.key) === 1 ? 'once' : `${attemptsFor(a.key)} times`} in the last 30
                            days
                          </div>
                        ) : null}
                      </td>
                      <td style="text-align:right">
                        {inc && !row ? (
                          <span class="pill ok">On</span>
                        ) : row && !row.ending ? (
                          <form
                            method="post"
                            action={`${cfg.account_path}/listing/${l.id}/addon`}
                            class="inline"
                            data-confirm={`Turn off ${a.label.toLowerCase()}?`}
                          >
                            <input type="hidden" name="key" value={a.key} />
                            <input type="hidden" name="action" value="off" />
                            <button class="linkbtn">Turn off</button>
                          </form>
                        ) : row ? (
                          <span class="pill wait">Ending</span>
                        ) : (
                          <form
                            method="post"
                            action={`${cfg.account_path}/listing/${l.id}/addon`}
                            class="inline"
                            data-ev="begin_checkout"
                            data-value={String(a.price)}
                          >
                            <input type="hidden" name="key" value={a.key} />
                            <input type="hidden" name="action" value="on" />
                            <button class="btn" style="padding:7px 14px;font-size:.88rem;white-space:nowrap">
                              {trial ? 'Try free' : 'Turn on'}
                            </button>
                          </form>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
            {bp && noneOn && billingOn(r.env) ? (
              l.phone && l.email && l.website ? (
                <form
                  method="post"
                  action={`${cfg.account_path}/listing/${l.id}/addon`}
                  style="margin-top:12px"
                  data-ev="begin_checkout"
                  data-value={String(cfg.bundle_price)}
                >
                  <input type="hidden" name="key" value="bundle" />
                  <input type="hidden" name="action" value="on" />
                  <button class="btn block">All three for {money(cfg.bundle_price)}/month</button>
                  {trial ? (
                    <p class="small muted center" style="margin:6px 0 0">
                      {trialWords(cfg.trial_days)} free, cancel any time
                    </p>
                  ) : null}
                </form>
              ) : (
                <p class="small muted" style="margin-top:10px">
                  Save your phone, email and website in the form to get all three for {money(cfg.bundle_price)}/month.
                </p>
              )
            ) : null}
            {!billingOn(r.env) ? <p class="small muted">Online payments are not switched on yet. Contact us to add extras.</p> : null}
          </div>
          {cfg.premium.length ? (
            <div class="panel">
              <h2>Featured spots</h2>
              {premium.length ? (
                <ul class="fb-contact">
                  {premium.map((x) => (
                    <li>
                      <b>{cfg.premium.find((p) => p.key === x.package)?.label || x.package}</b> on{' '}
                      <a href={x.sector_slug ? `/${x.sector_slug}/${x.place_slug}` : `/locations/${x.place_slug}`}>
                        {x.sector_name ? `${x.sector_name} in ${x.place_name}` : `Businesses in ${x.place_name}`}
                      </a>
                      <div class="small muted">
                        {x.ending
                          ? `Ends ${x.current_period_end?.slice(0, 10) || 'soon'}`
                          : x.source === 'manual'
                            ? 'Complimentary'
                            : `${money(x.price)}/month · `}
                        {!x.ending ? (
                          <form method="post" action={`${cfg.account_path}/extra/${x.id}/cancel`} class="inline" data-confirm="Cancel this featured spot?">
                            <button class="linkbtn">cancel</button>
                          </form>
                        ) : null}
                      </div>
                    </li>
                  ))}
                </ul>
              ) : (
                <p class="small">Appear above the free listings on your town's page.</p>
              )}
              <a class="btn block" href={`${cfg.account_path}/premium?listing=${l.id}`}>
                {premium.length ? 'Add another page' : 'Get featured'}
              </a>
            </div>
          ) : null}
        </aside>
      </div>
      {raw(
        `<script>document.querySelectorAll('form[data-confirm]').forEach(function(f){f.addEventListener('submit',function(e){if(!confirm(f.dataset.confirm))e.preventDefault()})})</script>`,
      )}
      {/* town suggestions */}
      {raw(
        `<script>(function(){var t,i=document.getElementById('e-place');if(!i)return;var d=document.createElement('datalist');d.id='pl-e';document.body.appendChild(d);i.setAttribute('list','pl-e');i.addEventListener('input',function(){clearTimeout(t);var v=i.value.trim();if(v.length<2)return;t=setTimeout(function(){fetch((window.DIR_BASE||'')+'/api/directory/places?q='+encodeURIComponent(v)).then(function(r){return r.json()}).then(function(a){d.innerHTML='';a.forEach(function(p){var o=document.createElement('option');o.value=p.name;o.label=p.county||'';d.appendChild(o)})})},180)})})()</script>`,
      )}
    </>,
  )
}

async function premiumPage(r: Req, owner: Owner) {
  const cfg = dirConfig(r.site)
  const { results: mine } = await r.env.DB.prepare(
    `SELECT l.id, l.name, l.status, l.sector_id, s.slug sector_slug, p.name place_name FROM dir_listings l
     LEFT JOIN dir_sectors s ON s.id = l.sector_id LEFT JOIN dir_places p ON p.id = l.place_id WHERE l.owner_id = ? ORDER BY l.name`,
  )
    .bind(owner.id)
    .all<{ id: number; name: string; status: string; sector_id: number; sector_slug: string; place_name: string }>()
  if (!mine.length) return go(r, cfg.add_path, { error: 'Add your business first, then you can choose a featured spot.' })
  const lid = Number(r.url.searchParams.get('listing')) || mine[0].id
  const l = mine.find((x) => x.id === lid) || mine[0]
  const sectorSlug = r.url.searchParams.get('sector') || l.sector_slug
  const placeSlug = r.url.searchParams.get('place') || ''
  const place = placeSlug ? await placeBySlug(r.env, r.site.id, placeSlug) : null
  const sectors = await sectorOptions(r.env, r.site.id)
  const sector = sectors.find((s) => s.slug === sectorSlug) || null

  // availability for the chosen page
  const avail: Record<string, number> = {}
  if (place)
    for (const p of cfg.premium)
      avail[p.key] = p.slots - (await premiumTaken(r.env, r.site.id, p.key, p.scope === 'sector_place' ? (sector?.id ?? null) : null, place.id, l.id))

  return page(
    r,
    'Get featured',
    <>
      <p class="small">
        <a href={cfg.account_path}>← Your listings</a>
      </p>
      <h1>Get featured</h1>
      <p class="lead">
        Featured businesses appear above every free listing on the page they choose, with a highlighted card and all their contact details showing.
      </p>
      <Flash url={r.url} />
      <div class="plans" style="margin:22px 0">
        {cfg.premium.map((p) => (
          <div class="plan">
            <h3>{p.label}</h3>
            <div class="price">
              {money(p.price)}
              <small> /month</small>
            </div>
            <ul>
              <li>
                {p.scope === 'sector_place'
                  ? 'On your sector page for one town, e.g. “Plumbers in Leeds”'
                  : 'On a town’s all-businesses page, e.g. “Businesses in Leeds”'}
              </li>
              {(p.perks || []).map((x) => (
                <li>{x}</li>
              ))}
              <li>{p.slots === 1 ? 'Exclusive: one business per page' : `Up to ${p.slots} businesses per page`}</li>
            </ul>
            {place ? (
              avail[p.key] > 0 ? (
                <span class="pill ok">
                  {avail[p.key]} left on {p.scope === 'sector_place' && sector ? `${sector.name} in ${place.name}` : place.name}
                </span>
              ) : (
                <span class="pill no">Taken on this page</span>
              )
            ) : null}
          </div>
        ))}
      </div>
      <div class="panel" style="max-width:720px">
        <h2>Choose your page</h2>
        <form class="form" method="post" action={`${cfg.account_path}/premium`} data-ev="begin_checkout">
          <div class="full">
            <label for="p-listing">Your business</label>
            <select id="p-listing" name="listing">
              {mine.map((x) => (
                <option value={String(x.id)} selected={x.id === l.id}>
                  {x.name} ({x.place_name})
                </option>
              ))}
            </select>
          </div>
          <div>
            <label for="p-package">Package</label>
            <select id="p-package" name="package">
              {cfg.premium.map((p) => (
                <option value={p.key} selected={r.url.searchParams.get('package') === p.key}>
                  {p.label} ({money(p.price)}/month)
                </option>
              ))}
            </select>
          </div>
          <div>
            <label for="p-sector">Sector page</label>
            <select id="p-sector" name="sector">
              {sectors.map((s) => (
                <option value={s.slug} selected={s.slug === sectorSlug}>
                  {s.name}
                </option>
              ))}
            </select>
          </div>
          <div class="full">
            <label for="p-place">Town or city</label>
            <input id="p-place" name="place" class="place-input" value={place?.name || l.place_name || ''} required autocomplete="off" />
          </div>
          <div class="full">
            <button class="btn lg block">{billingOn(r.env) ? 'Continue' : 'Request this spot'}</button>
          </div>
        </form>
      </div>
      {raw(
        `<script>(function(){var t,i=document.getElementById('p-place');var d=document.createElement('datalist');d.id='pl-p';document.body.appendChild(d);i.setAttribute('list','pl-p');i.addEventListener('input',function(){clearTimeout(t);var v=i.value.trim();if(v.length<2)return;t=setTimeout(function(){fetch((window.DIR_BASE||'')+'/api/directory/places?q='+encodeURIComponent(v)).then(function(r){return r.json()}).then(function(a){d.innerHTML='';a.forEach(function(p){var o=document.createElement('option');o.value=p.name;o.label=p.county||'';d.appendChild(o)})})},180)})})()</script>`,
      )}
    </>,
  )
}

async function buyPremium(r: Req, owner: Owner) {
  const cfg = dirConfig(r.site)
  const f = await r.req.formData()
  const l = await ownedListing(r, owner, Number(f.get('listing')))
  const pkg = cfg.premium.find((p) => p.key === str(f, 'package', 40))
  const place = await resolvePlace(r.env, r.site.id, str(f, 'place', 80))
  const sector = pkg?.scope === 'sector_place' ? await sectorBySlug(r.env, r.site.id, str(f, 'sector', 80)) : null
  const back = (err: string) => go(r, `${cfg.account_path}/premium`, { err, ...(l ? { listing: String(l.id) } : {}) })
  if (!l) return back('Choose one of your businesses.')
  if (!pkg) return back('Choose a package.')
  if (!place) return back('We couldn’t find that town. Start typing and pick it from the list.')
  if (pkg.scope === 'sector_place' && !sector) return back('Choose a sector.')
  if (l.status === 'rejected' || l.status === 'suspended') return back('This listing isn’t live, so it can’t be featured.')
  const already = await r.env.DB.prepare(
    `SELECT 1 FROM dir_subscriptions WHERE listing_id = ? AND kind = 'premium' AND package = ? AND place_id = ? AND ${sector ? 'sector_id = ?' : 'sector_id IS NULL'} AND status = 'active'`,
  )
    .bind(...(sector ? [l.id, pkg.key, place.id, sector.id] : [l.id, pkg.key, place.id]))
    .first()
  if (already) return back(`${l.name} already has this spot.`)
  const taken = await premiumTaken(r.env, r.site.id, pkg.key, sector?.id ?? null, place.id, l.id)
  if (taken >= pkg.slots)
    return back(`Sorry, ${pkg.label} on ${sector ? `${sector.name} in ${place.name}` : place.name} is taken. Try a nearby town or another package.`)
  const where = sector ? `${sector.name} in ${place.name}` : `Businesses in ${place.name}`
  if (!billingOn(r.env)) {
    await notifyAdmin(
      r,
      `Featured spot request: ${l.name}`,
      `<p>${esc(owner.name)} &lt;${esc(owner.email)}&gt; asked for <b>${esc(pkg.label)}</b> on <b>${esc(where)}</b> for ${esc(l.name)}.</p>`,
    )
    return go(r, `${cfg.account_path}/listing/${l.id}`, { msg: 'Thanks, we’ve received your request and will be in touch.' })
  }
  try {
    const res = await buyExtras(
      r.env,
      r.site,
      owner,
      [
        {
          listing_id: l.id,
          kind: 'premium',
          package: pkg.key,
          sector_id: sector?.id ?? null,
          place_id: place.id,
          price: pkg.price,
          label: `${pkg.label}: ${where}`,
          plan: `premium:${pkg.key}`,
          plan_name: pkg.label,
        },
      ],
      checkoutUrls(r, `${cfg.account_path}/listing/${l.id}`),
    )
    if (res.url) return new Response(null, { status: 303, headers: { location: res.url } })
    await notifyAdmin(
      r,
      `New featured spot: ${l.name} on ${where}`,
      `<p>${esc(l.name)} took <b>${esc(pkg.label)}</b> on ${esc(where)} (${money(pkg.price)}/month).</p>`,
    )
    return go(r, `${cfg.account_path}/listing/${l.id}`, {
      msg: `Done: ${l.name} is now featured on ${where}. It's been added to your monthly bill.`,
      ...ev(['purchase'], { value: pkg.price, tid: `prem-${l.id}-${Date.now()}`, items: [{ key: `premium-${pkg.key}`, price: pkg.price }] }),
    })
  } catch (e) {
    console.error(`premium purchase failed: ${e}`)
    return back('The payment page would not open. Please try again in a minute.')
  }
}

// ---------------------------------------------------------------- claiming

const ROLES = ['Owner', 'Director or partner', 'Manager', 'Employee', 'Marketing agency acting for the business']

async function claimable(r: Req, slug: string) {
  return r.env.DB.prepare(
    `SELECT l.*, s.name sector_name, p.name place_name FROM dir_listings l LEFT JOIN dir_sectors s ON s.id = l.sector_id LEFT JOIN dir_places p ON p.id = l.place_id
     WHERE l.site_id = ? AND l.slug = ? AND l.status IN ('published', 'pending')`,
  )
    .bind(r.site.id, slug)
    .first<Listing>()
}

async function claimPage(r: Req, owner: Owner, slug: string) {
  const A = dirConfig(r.site).account_path
  const l = await claimable(r, slug)
  if (!l) return go(r, A, { err: 'That listing could not be found.' })
  const mine = l.owner_id === owner.id
  if (l.verified && mine) return go(r, `${A}/listing/${l.id}`, { msg: 'This listing is already verified.' })
  if (l.verified)
    return page(
      r,
      'Already verified',
      <div class="panel" style="max-width:560px;margin:0 auto">
        <h1 style="font-size:1.6rem">{l.name} is already verified</h1>
        <p>
          Another account has already claimed and verified this listing. If you think that's wrong, <a href="/contact">contact us</a> and we'll look into it.
        </p>
      </div>,
    )
  const pending = await r.env.DB.prepare(`SELECT created_at FROM dir_claims WHERE listing_id = ? AND owner_id = ? AND status = 'pending'`)
    .bind(l.id, owner.id)
    .first<{ created_at: string }>()
  if (pending)
    return page(
      r,
      'Claim received',
      <div class="panel" style="max-width:560px;margin:0 auto;text-align:center">
        <div style="font-size:2.4rem">⏳</div>
        <h1 style="font-size:1.6rem">We're checking your claim</h1>
        <p>
          You asked to claim <b>{l.name}</b> on {pending.created_at.slice(0, 10)}. We'll email you as soon as it's approved, usually within one working day.
        </p>
        <a href={A}>Back to your account</a>
      </div>,
    )
  return page(
    r,
    `Claim ${l.name}`,
    <div style="max-width:640px;margin:0 auto">
      <p class="small">
        <a href={A}>← Your account</a>
      </p>
      <Flash url={r.url} />
      <h1 style="font-size:1.8rem">{mine ? `Get ${l.name} verified` : `Claim ${l.name}`}</h1>
      <p class="muted">
        {l.sector_name} · {l.place_name}
        {l.address ? ` · ${l.address}` : ''}
      </p>
      <p>
        Tell us how you're connected to the business. We check every claim, usually by calling the business, and approve it within one working day.
        {mine ? '' : ' Once approved, the listing moves into your account.'}
      </p>
      <div class="panel">
        <form class="form" method="post" action={`${A}/claim/${l.slug}`}>
          <div>
            <label for="c-name">Your name</label>
            <input id="c-name" name="name" required maxlength={80} value={owner.name} />
          </div>
          <div>
            <label for="c-role">Your role</label>
            <select id="c-role" name="role" required>
              <option value="">Choose…</option>
              {ROLES.map((x) => (
                <option>{x}</option>
              ))}
            </select>
          </div>
          <div class="full">
            <label for="c-phone">Business phone number we can call to check</label>
            <input id="c-phone" name="phone" type="tel" required maxlength={30} value={l.phone} />
          </div>
          <div class="full">
            <label for="c-msg">Anything that helps us confirm it's yours (optional)</label>
            <textarea
              id="c-msg"
              name="message"
              maxlength={1000}
              placeholder="e.g. your company number, or a link to your website or Google Business Profile"
            ></textarea>
          </div>
          <label class="chk full">
            <input type="checkbox" name="confirm" value="yes" required />
            <span>I confirm I'm authorised to manage this listing for {l.name}.</span>
          </label>
          <div class="full">
            <button class="btn lg block">{mine ? 'Request verification' : 'Claim this listing'}</button>
          </div>
        </form>
      </div>
      <p class="small muted">Logged in as {owner.email}.</p>
    </div>,
  )
}

async function submitClaim(r: Req, owner: Owner, slug: string) {
  const A = dirConfig(r.site).account_path
  const l = await claimable(r, slug)
  if (!l) return go(r, A, { err: 'That listing could not be found.' })
  if (l.verified) return go(r, `${A}/claim/${slug}`)
  const f = await r.req.formData()
  const name = str(f, 'name', 80)
  const role = str(f, 'role', 60)
  const phone = cleanPhone(str(f, 'phone', 30))
  if (!name || !role || !f.get('confirm')) return go(r, `${A}/claim/${slug}`, { err: 'Please fill in your name and role, and tick the box.' })
  if (!phone) return go(r, `${A}/claim/${slug}`, { err: 'Please give a phone number we can call to check the claim.' })
  const dupe = await r.env.DB.prepare(`SELECT 1 FROM dir_claims WHERE listing_id = ? AND owner_id = ? AND status = 'pending'`).bind(l.id, owner.id).first()
  if (dupe) return go(r, `${A}/claim/${slug}`)
  await r.env.DB.prepare(`INSERT INTO dir_claims (site_id, listing_id, owner_id, name, role, phone, message) VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .bind(r.site.id, l.id, owner.id, name, role, phone, str(f, 'message', 1000))
    .run()
  if (!owner.name) await r.env.DB.prepare('UPDATE dir_owners SET name = ? WHERE id = ?').bind(name, owner.id).run()
  await notifyAdmin(
    r,
    `Listing claim to check: ${l.name}`,
    `<p><b>${esc(name)}</b> (${esc(role)}) &lt;${esc(owner.email)}&gt; wants to ${l.owner_id === owner.id ? 'verify their listing' : 'claim'} <b>${esc(l.name)}</b> (${esc(l.sector_name || '')}, ${esc(l.place_name || '')}).</p><p>Phone to check: ${esc(phone)}</p>${
      str(f, 'message', 1000) ? `<p>${esc(str(f, 'message', 1000))}</p>` : ''
    }${l.owner_id && l.owner_id !== owner.id ? '<p><b>Note:</b> this listing already belongs to another account.</p>' : ''}<p>Approve or reject it in the CMS under Directory → Claims.</p>`,
  )
  return go(r, `${A}/claim/${slug}`, ev(['claim_listing']))
}

/**
 * GET /api/directory/alternatives?lid=&m=phone: up to three businesses in the same sector and town that show
 * the detail a free listing doesn't (shown when a visitor clicks a greyed button). Cached for an hour.
 */
async function alternatives(r: Req) {
  const id = Number(r.url.searchParams.get('lid')) || 0
  const m = r.url.searchParams.get('m') || ''
  if (!id || !['phone', 'email', 'website'].includes(m)) return Response.json([])
  const key = new Request(`https://${r.site.domain}/api/directory/alternatives?lid=${id}&m=${m}&v=${r.site.cache_version}`)
  const cache = (globalThis as any).caches?.default as Cache | undefined
  const hit = await cache?.match(key)
  if (hit) return hit
  const l = await r.env.DB.prepare('SELECT id, sector_id, place_id FROM dir_listings WHERE id = ? AND site_id = ?')
    .bind(id, r.site.id)
    .first<{ id: number; sector_id: number | null; place_id: number | null }>()
  const out: { id: number; name: string; slug: string; m: string; v: string }[] = []
  if (l?.sector_id && l.place_id) {
    for (const x of await payingListings(r.env, r.site.id, l.sector_id, l.place_id, l.id)) {
      const v = (visibleContact(r.site, x) as any)[m] as string
      if (v) out.push({ id: x.id, name: x.name, slug: x.slug, m, v })
      if (out.length >= 3) break
    }
  }
  const res = Response.json(out, { headers: { 'cache-control': 'public, max-age=3600' } })
  if (cache) r.ctx.waitUntil(cache.put(key, res.clone()))
  return res
}

// ---------------------------------------------------------------- router

/** Handles /search, /account/* and /api/directory/*. Returns null for anything else. */
export async function handleDirectory(req: Request, env: Env, site: Site, ctx: ExecutionContext, base = ''): Promise<Response | null> {
  if (!site.settings.directory) return null
  const url = new URL(req.url)
  const path = url.pathname.slice(base.length) || '/'
  const cfg = dirConfig(site)
  const A = cfg.account_path
  const r: Req = { req, env, site, ctx, url, base }
  const isPost = req.method === 'POST'

  if (path === '/search') return renderSearch(env, site, url, base)

  if (path === '/api/directory/places') {
    const q = (url.searchParams.get('q') || '').trim().slice(0, 40)
    const list = q.length >= 2 ? await suggestPlaces(env, site.id, q) : []
    return Response.json(list, { headers: { 'cache-control': 'public, max-age=3600' } })
  }
  if (path === '/api/directory/signup' && isPost) return signup(r)
  if (path === '/api/stats') return handleStatsBeacon(req, env, site)
  if (path === '/api/directory/alternatives') return alternatives(r)

  if (path !== A && !path.startsWith(A + '/')) return null
  const sub = path.slice(A.length) || '/'

  // ---- unsubscribe from follow-up emails and reports (link in every one of those emails)
  if (sub === '/emails-off') {
    const o = Number(url.searchParams.get('o')) || 0
    const k = url.searchParams.get('k') || ''
    if (isPost) {
      // a form post from the page below, or a mail app's one-click unsubscribe (List-Unsubscribe-Post)
      const f = await req.formData().catch(() => null)
      const on = f?.get('on') === '1'
      const ok = await unsubscribe(env, site, o, k, !on)
      return page(
        r,
        ok ? (on ? 'Emails back on' : 'Unsubscribed') : 'Link not recognised',
        <div class="panel" style="max-width:560px;margin:0 auto;text-align:center">
          <h1 style="font-size:1.6rem">{ok ? (on ? 'You’re subscribed again' : 'You’re unsubscribed') : 'That link isn’t recognised'}</h1>
          <p>
            {ok
              ? on
                ? `You'll get tips and your monthly listing report from ${site.name} again.`
                : `You won't get any more tips or monthly reports from ${site.name}. Login links and payment emails still arrive when you ask for them.`
              : 'Please use the link in your most recent email.'}
          </p>
          {ok && !on ? (
            <form method="post" action={`${A}/emails-off?o=${o}&k=${encodeURIComponent(k)}`}>
              <input type="hidden" name="on" value="1" />
              <button class="linkbtn">Changed your mind? Turn them back on</button>
            </form>
          ) : null}
        </div>,
      )
    }
    return page(
      r,
      'Unsubscribe',
      <div class="panel" style="max-width:560px;margin:0 auto;text-align:center">
        <h1 style="font-size:1.6rem">Stop tips and monthly reports?</h1>
        <p>You'll stop getting listing tips and your monthly report from {site.name}. Your listing stays as it is.</p>
        <form method="post" action={`${A}/emails-off?o=${o}&k=${encodeURIComponent(k)}`}>
          <button class="btn lg">Unsubscribe</button>
        </form>
      </div>,
    )
  }

  // ---- not logged in yet
  if (sub === '/login' && isPost) {
    const f = await req.formData()
    const email = normEmail(str(f, 'email'))
    const next = safeNext(str(f, 'next', 300))
    if (!email) return go(r, A, { err: 'Please enter a valid email address.' })
    const owner = await ownerByEmail(env, site.id, email)
    let shown = ''
    if (owner) {
      const recent = await env.DB.prepare(`SELECT COUNT(*) n FROM dir_login_tokens WHERE owner_id = ? AND expires_at > datetime('now', '+30 minutes')`)
        .bind(owner.id)
        .first<{ n: number }>()
      if ((recent?.n || 0) < 5) shown = await sendLoginLink(r, owner, next, `Here's your link to log in to ${esc(site.name)}.`)
    }
    return go(r, `${A}/check-email`, { e: email, ...(shown ? { dev_link: shown } : {}) })
  }
  if (sub === '/login') {
    const hit = await consumeLoginToken(env, site.id, url.searchParams.get('token') || '')
    if (!hit)
      return page(
        r,
        'Link expired',
        <>
          <LoginForm r={r} />
          <p class="center muted">That login link has expired or has already been used. Request a new one above.</p>
        </>,
        400,
      )
    if (!cfg.moderate) {
      await env.DB.prepare(`UPDATE dir_listings SET status = 'published', updated_at = datetime('now') WHERE owner_id = ? AND status = 'pending'`)
        .bind(hit.owner.id)
        .run()
      await bumpCache(env, site.id)
    }
    const sid = await startSession(env, hit.owner.id)
    return go(
      r,
      hit.next || A,
      { ...(hit.next ? {} : { msg: 'You’re logged in.' }), ...ev(['login']) },
      { 'set-cookie': sessionCookie(sid, base || '/', url.protocol === 'https:') },
    )
  }
  if (sub === '/check-email') {
    const e = url.searchParams.get('e') || ''
    const dev = url.searchParams.get('dev_link')
    return page(
      r,
      'Check your email',
      <div class="panel" style="max-width:560px;margin:0 auto;text-align:center">
        <div style="font-size:2.6rem">✉️</div>
        <h1 style="font-size:1.7rem">Check your email</h1>
        {url.searchParams.get('cancelled') ? (
          <p>Your listing is saved. Payment wasn't completed, so your contact details aren't showing yet. You can switch them on any time from your account.</p>
        ) : null}
        {url.searchParams.get('unpaid') ? <p>Your listing is saved. We'll be in touch about switching on your contact details.</p> : null}
        <p>If {e ? <b>{e}</b> : 'that address'} has an account with us, we've sent it a link to log in. The link works once and expires in an hour.</p>
        <p class="small muted">
          Nothing there? Check your spam folder, or <a href={A}>try again</a>.
        </p>
        {dev && env.DEV_SHOW_LOGIN_LINKS === 'true' ? (
          <p class="small">
            Local dev (email not sent): <a href={dev.replace(url.origin, url.origin + '')}>log in</a>
          </p>
        ) : null}
      </div>,
    )
  }
  if (sub === '/checkout-done') {
    // back from Stripe: record the payment, then log the business in (the session id proves it was them)
    const sid = url.searchParams.get('session_id') || ''
    try {
      const s = /^cs_[A-Za-z0-9_]+$/.test(sid) ? await getCheckoutSession(env, sid) : null
      if (s && Number(s.metadata?.dir_site) === site.id && s.status === 'complete') {
        if (s.subscription) await syncSubscription(env, typeof s.subscription === 'string' ? s.subscription : s.subscription.id, s.id)
        // GA4: the purchase (and the signup, when this checkout came straight from adding a listing)
        const { results: bought } = await env.DB.prepare('SELECT kind, package, price FROM dir_subscriptions WHERE checkout_session_id = ?')
          .bind(s.id)
          .all<{ kind: string; package: string; price: number }>()
        const conv = ev(url.searchParams.get('signup') ? ['sign_up', 'purchase'] : ['purchase'], {
          value: typeof s.amount_total === 'number' ? s.amount_total / 100 : bought.reduce((t, b) => t + b.price, 0),
          tid: s.id,
          items: bought.map((b) => ({ key: itemKey(b), price: b.price })),
        })
        const ownerId = Number(s.metadata?.dir_owner)
        const owner = ownerId ? await env.DB.prepare('SELECT * FROM dir_owners WHERE id = ? AND site_id = ?').bind(ownerId, site.id).first<Owner>() : null
        const current = await currentOwner(env, site, req)
        if (owner && (!current || current.id === owner.id)) {
          const created = s.created ? Number(s.created) * 1000 : 0
          // only auto-login for a fresh checkout
          if (current || Date.now() - created < 6 * 3600_000) {
            const sessionId = current ? '' : await startSession(env, owner.id)
            return go(
              r,
              A,
              { msg: 'Payment received, thank you! Your extras are now switched on.', ...conv },
              sessionId ? { 'set-cookie': sessionCookie(sessionId, base || '/', url.protocol === 'https:') } : {},
            )
          }
        }
        return go(r, A, { msg: 'Payment received, thank you! Log in to manage your listing.', ...conv })
      }
    } catch (e) {
      console.error(`checkout-done: ${e}`)
    }
    return go(r, A, { err: 'We couldn’t confirm that payment yet. If you were charged, your extras will switch on within a few minutes.' })
  }

  // ---- claiming a listing: new people confirm their email first, then fill in the claim
  const cm = sub.match(/^\/claim\/([a-z0-9-]+)$/)
  if (cm && !(await currentOwner(env, site, req))) {
    const l = await env.DB.prepare(`SELECT id, name, slug FROM dir_listings WHERE site_id = ? AND slug = ? AND status = 'published'`)
      .bind(site.id, cm[1])
      .first<{ id: number; name: string; slug: string }>()
    if (!l) return go(r, A, { err: 'That listing could not be found.' })
    if (isPost) {
      const f = await req.formData()
      const email = normEmail(str(f, 'email'))
      const name = str(f, 'name', 80)
      if (str(f, '_hp')) return go(r, `${A}/check-email`)
      if (!email || !name) return go(r, `${A}/claim/${l.slug}`, { err: 'Please enter your name and email address.' })
      const o = await findOrCreateOwner(env, site.id, email, name)
      const recent = await env.DB.prepare(`SELECT COUNT(*) n FROM dir_login_tokens WHERE owner_id = ? AND expires_at > datetime('now', '+30 minutes')`)
        .bind(o.id)
        .first<{ n: number }>()
      let shown = ''
      if ((recent?.n || 0) < 5)
        shown = await sendLoginLink(
          r,
          o,
          `${A}/claim/${l.slug}`,
          `To claim <b>${esc(l.name)}</b> on ${esc(site.name)}, confirm your email with the button below. You'll then be asked a couple of quick questions so we can check it's your business.`,
        )
      return go(r, `${A}/check-email`, { e: email, ...(shown ? { dev_link: shown } : {}) })
    }
    return page(
      r,
      `Claim ${l.name}`,
      <div class="panel" style="max-width:560px;margin:0 auto">
        <Flash url={url} />
        <h1 style="font-size:1.7rem">Claim {l.name}</h1>
        <p class="muted">
          Claiming is free. Once it's approved you can update the listing, switch on your phone, email and website, and it gets a Verified badge.
        </p>
        <p>
          <b>Step 1:</b> confirm your email. We'll send you a link that brings you back here.
        </p>
        <form class="form" method="post" action={`${A}/claim/${l.slug}`}>
          <div class="hp" aria-hidden="true">
            <input type="text" name="_hp" tabindex={-1} autocomplete="off" />
          </div>
          <div>
            <label for="c-name">Your name</label>
            <input id="c-name" name="name" required maxlength={80} autocomplete="name" />
          </div>
          <div>
            <label for="c-email">Your email</label>
            <input id="c-email" name="email" type="email" required maxlength={200} autocomplete="email" />
          </div>
          <div class="full">
            <button class="btn lg block">Email me a link</button>
          </div>
        </form>
        <p class="small muted" style="margin-top:14px">
          Tip: use an email address at your business's own domain if you have one. It makes your claim quicker to approve.
        </p>
      </div>,
    )
  }

  const owner = await currentOwner(env, site, req)
  if (!owner) {
    if (isPost) return go(r, A)
    return page(
      r,
      'Log in',
      <>
        <Flash url={url} />
        <LoginForm r={r} next={sub !== '/' ? A + sub + url.search : ''} />
      </>,
    )
  }

  // ---- logged in
  if (sub === '/' && !isPost) return dashboard(r, owner)
  if (sub === '/logout' && isPost) {
    await endSession(env, req)
    return go(r, A, { msg: 'You’ve logged out.' }, { 'set-cookie': clearCookie(base || '/') })
  }
  if (sub === '/billing') {
    try {
      const u = billingOn(env) ? await portalUrl(env, owner, `${url.origin}${base}${A}`) : null
      if (u) return new Response(null, { status: 303, headers: { location: u } })
    } catch (e) {
      console.error(`billing portal: ${e}`)
    }
    return go(r, A, { err: 'The billing page isn’t available right now.' })
  }
  if (sub === '/premium') return isPost ? buyPremium(r, owner) : premiumPage(r, owner)
  if (cm) return isPost ? submitClaim(r, owner, cm[1]) : claimPage(r, owner, cm[1])

  let m = sub.match(/^\/extra\/(\d+)\/cancel$/)
  if (m && isPost) {
    const row = await env.DB.prepare(
      `SELECT x.* FROM dir_subscriptions x JOIN dir_listings l ON l.id = x.listing_id WHERE x.id = ? AND l.owner_id = ? AND x.status = 'active'`,
    )
      .bind(Number(m[1]), owner.id)
      .first<Sub>()
    if (!row) return go(r, A)
    try {
      const msg = await cancelExtra(env, site, row)
      return go(r, `${A}/listing/${row.listing_id}`, { msg })
    } catch (e) {
      console.error(`cancel extra ${row.id}: ${e}`)
      return go(r, `${A}/listing/${row.listing_id}`, { err: 'That didn’t work. Please try again, or use Billing and invoices.' })
    }
  }

  m = sub.match(/^\/listing\/(\d+)(\/addon)?$/)
  if (m) {
    const l = await ownedListing(r, owner, Number(m[1]))
    if (!l) return go(r, A, { err: 'Listing not found.' })
    if (!isPost) return listingPage(r, owner, l)
    const f = await req.formData()
    if (m[2]) {
      const key = str(f, 'key', 40)
      const action = str(f, 'action', 10)
      const subs = await listingSubs(env, l.id)
      const row = subs.find((x) => x.kind === key && x.status === 'active')
      if (key === 'bundle' && action === 'on') {
        const bp = bundlePrices(site)
        if (!bp || !billingOn(env)) return go(r, `${A}/listing/${l.id}`)
        if (Object.keys(bp).some((k) => subs.some((x) => x.kind === k && x.status === 'active')))
          return go(r, `${A}/listing/${l.id}`, { err: 'One of these is already on. Switch on the others one at a time.' })
        if (Object.keys(bp).some((k) => !(l as any)[k]))
          return go(r, `${A}/listing/${l.id}`, { err: 'Add your phone number, email address and website in the form first and save, then switch them on.' })
        try {
          const extras = Object.entries(bp).map(([k, price]) => addonExtra(site, l, k, price)!)
          const res = await buyExtras(env, site, owner, extras, checkoutUrls(r, `${A}/listing/${l.id}`))
          if (res.url) return new Response(null, { status: 303, headers: { location: res.url } })
          return go(r, `${A}/listing/${l.id}`, {
            msg: res.trialEnd
              ? `Your phone number, email and website are on, free until ${shortDate(res.trialEnd)}, then ${money(cfg.bundle_price)} a month.`
              : `Your phone number, email and website are on. ${money(cfg.bundle_price)} a month has been added to your bill.`,
            ...ev(['purchase'], { value: cfg.bundle_price, tid: `bundle-${l.id}-${Date.now()}`, items: extras.map((x) => ({ key: x.kind, price: x.price })) }),
          })
        } catch (e) {
          console.error(`bundle on: ${e}`)
          return go(r, `${A}/listing/${l.id}`, { err: 'The payment page would not open. Please try again in a minute.' })
        }
      }
      const addon = cfg.addons.find((a) => a.key === key)
      if (!addon) return go(r, `${A}/listing/${l.id}`)
      if (action === 'off' && row) {
        try {
          return go(r, `${A}/listing/${l.id}`, { msg: await cancelExtra(env, site, row) })
        } catch (e) {
          console.error(`addon off: ${e}`)
          return go(r, `${A}/listing/${l.id}`, { err: 'That didn’t work. Please try again.' })
        }
      }
      if (action === 'on' && !row) {
        if (!(l as any)[key])
          return go(r, `${A}/listing/${l.id}`, { err: `Add your ${addon.label.toLowerCase()} in the form first and save, then switch it on.` })
        if (!billingOn(env)) {
          await notifyAdmin(r, `Add-on request: ${l.name}`, `<p>${esc(owner.email)} wants <b>${esc(addon.label)}</b> on ${esc(l.name)}.</p>`)
          return go(r, `${A}/listing/${l.id}`, { msg: 'Thanks, we’ll be in touch to switch that on.' })
        }
        try {
          const res = await buyExtras(env, site, owner, [addonExtra(site, l, key)!], checkoutUrls(r, `${A}/listing/${l.id}`))
          if (res.url) return new Response(null, { status: 303, headers: { location: res.url } })
          return go(r, `${A}/listing/${l.id}`, {
            msg: res.trialEnd
              ? `${addon.label} is on, free until ${shortDate(res.trialEnd)}, then ${money(addon.price)} a month.`
              : `${addon.label} is on. ${money(addon.price)} a month has been added to your bill.`,
            ...ev(['purchase'], { value: addon.price, tid: `addon-${l.id}-${key}-${Date.now()}`, items: [{ key, price: addon.price }] }),
          })
        } catch (e) {
          console.error(`addon on: ${e}`)
          return go(r, `${A}/listing/${l.id}`, { err: 'The payment page would not open. Please try again in a minute.' })
        }
      }
      return go(r, `${A}/listing/${l.id}`)
    }
    // save details
    const { v, error } = await readListingForm(r, f)
    if (!v) return go(r, `${A}/listing/${l.id}`, { err: error! })
    await env.DB.prepare(
      `UPDATE dir_listings SET name = ?, sector_id = ?, place_id = ?, tagline = ?, description = ?, address = ?, postcode = ?, website = ?, email = ?, phone = ?, hours = ?,
         status = CASE WHEN status = 'rejected' THEN 'pending' ELSE status END, updated_at = datetime('now') WHERE id = ?`,
    )
      .bind(v.name, v.sector.id, v.place.id, v.tagline, v.description, v.address, v.postcode, v.website, v.email, v.phone, v.hours, l.id)
      .run()
    if (l.status === 'published') await bumpCache(env, site.id)
    return go(r, `${A}/listing/${l.id}`, { msg: 'Saved.' })
  }

  return go(r, A)
}
