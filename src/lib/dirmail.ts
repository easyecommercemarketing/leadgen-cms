import type { Env, Site } from '../types'
import { createLoginLink, emailButton, emailShell, randomToken, type Owner } from './dirauth'
import { trialEligible } from './dirbilling'
import { bundlePrices, dirConfig, money, premiumTaken, type Listing } from './directory'
import { getSite } from './db'
import { competition, copyStats, lastDays, lastMonth, sumTotals, totalsFor, zeroTotals, type Totals } from './dirstats'

// Follow-up emails that turn free directory listings into paying ones, and the monthly listing report.
// Sent by the daily job (cron in wrangler.jsonc), a few at a time to stay inside Resend's free daily allowance.
//
//   day 0   the "your listing is live / verified" email (sent by the admin when approving), with the free-month offer
//   day 3   quick wins: fill in what's missing on the listing (skipped when it's complete)
//   day 7   first-week numbers (skipped when there's too little to show)
//   day 14  switch on your contact details, with the all-three bundle
//   day 21  a featured spot is free on their page (only when one is)
//   monthly report on the 1st (sent over the first days of the month), to every business, paying or not
//
// The follow-ups stop as soon as a business pays for anything, and never go to anyone who unsubscribed.
// Settings (top level of the site's Settings JSON): nurture_emails, monthly_reports, email_daily_cap, email_footer.

const STEPS = [3, 7, 14, 21] as const
const LOGIN_LINK_HOURS = 72

const esc = (s: string) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)
const n = (v: number) => v.toLocaleString('en-GB')
const plural = (v: number, one: string, many: string) => `${n(v)} ${v === 1 ? one : many}`

/** A setting that may sit at the top level of Settings or (by mistake) inside "directory". */
function setting<T>(site: Site, key: 'nurture_emails' | 'monthly_reports' | 'email_daily_cap' | 'email_footer'): T | undefined {
  const s = site.settings as any
  return s[key] ?? s.directory?.[key]
}

export const nurtureOn = (site: Site) => setting<boolean>(site, 'nurture_emails') === true
export const reportsOn = (site: Site) => setting<boolean>(site, 'monthly_reports') === true

/** Starts the follow-up emails for an owner (first listing approved or claim verified). Safe to call again. */
export function nurtureStart(env: Env, ownerId: number) {
  return env.DB.prepare(
    `UPDATE dir_owners SET nurture_from = COALESCE(nurture_from, datetime('now')),
       email_key = CASE WHEN email_key = '' THEN lower(hex(randomblob(16))) ELSE email_key END WHERE id = ?`,
  ).bind(ownerId)
}

/** The line about the free first month for "you're live" emails, when it applies. */
export async function offerLine(env: Env, site: Site, ownerId: number) {
  const cfg = dirConfig(site)
  const phone = cfg.addons.find((a) => a.key === 'phone') || cfg.addons[0]
  if (!phone) return ''
  if (cfg.trial_days && (await trialEligible(env, site, { id: ownerId })))
    return `<p><b>Your first ${cfg.trial_days === 30 ? 'month' : `${cfg.trial_days} days`} free:</b> switch on your phone number, email or website and customers can contact you straight from your listing. After that it's ${money(phone.price)} a month each. Cancel any time from your account.</p>`
  return ''
}

// ---------------------------------------------------------------- unsubscribe

async function emailKey(env: Env, owner: Owner & { email_key?: string }) {
  if (owner.email_key) return owner.email_key
  const k = randomToken(16)
  await env.DB.prepare(`UPDATE dir_owners SET email_key = ? WHERE id = ? AND email_key = ''`).bind(k, owner.id).run()
  const now = await env.DB.prepare('SELECT email_key FROM dir_owners WHERE id = ?').bind(owner.id).first<{ email_key: string }>()
  return now?.email_key || k
}

export function unsubscribePath(site: Site, ownerId: number, key: string) {
  return `${dirConfig(site).account_path}/emails-off?o=${ownerId}&k=${key}`
}

/** Turns follow-up emails and reports off for an owner, if the key matches. */
export async function unsubscribe(env: Env, site: Site, ownerId: number, key: string, off = true) {
  if (!ownerId || !/^[a-f0-9]{16,64}$/.test(key)) return false
  const r = await env.DB.prepare(`UPDATE dir_owners SET emails_off = ? WHERE id = ? AND site_id = ? AND email_key = ? RETURNING id`)
    .bind(off ? 1 : 0, ownerId, site.id, key)
    .first()
  return !!r
}

// ---------------------------------------------------------------- sending

type Sent = 'sent' | 'failed' | 'quota'

async function send(env: Env, site: Site, owner: Owner, subject: string, inner: string): Promise<Sent> {
  const key = await emailKey(env, owner as any)
  const origin = `https://${site.domain}`
  const unsub = origin + unsubscribePath(site, owner.id, key)
  const footer = `${esc(setting<string>(site, 'email_footer') || site.name)}<br>You're getting this because you listed a business on ${esc(site.name)}. <a href="${unsub}" style="color:#888">Unsubscribe from these emails</a>`
  const html = emailShell(site, inner, footer)
  if (!env.RESEND_API_KEY || !site.settings.email_from) {
    console.log(`follow-up email to ${owner.email} not sent (${!env.RESEND_API_KEY ? 'RESEND_API_KEY' : 'email_from'} missing): ${subject}`)
    return 'failed'
  }
  try {
    const r = await fetch(`${(env.RESEND_API || 'https://api.resend.com').replace(/\/$/, '')}/emails`, {
      method: 'POST',
      headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        from: site.settings.email_from,
        to: [owner.email],
        subject,
        html,
        headers: { 'List-Unsubscribe': `<${unsub}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
      }),
    })
    if (r.status === 429) return 'quota'
    if (!r.ok) console.error(`follow-up email to ${owner.email} rejected by Resend (${r.status}): ${(await r.text()).slice(0, 300)}`)
    return r.ok ? 'sent' : 'failed'
  } catch (e) {
    console.error(`follow-up email to ${owner.email}: could not reach Resend: ${e}`)
    return 'quota' // try again tomorrow
  }
}

const log = (env: Env, site: Site, ownerId: number, kind: string, status: string) =>
  env.DB.prepare(`INSERT INTO dir_email_log (site_id, owner_id, kind, status) VALUES (?, ?, ?, ?) ON CONFLICT (owner_id, kind) DO NOTHING`).bind(
    site.id,
    ownerId,
    kind,
    status,
  )

// ---------------------------------------------------------------- the emails

type Ctx = { env: Env; site: Site; owner: Owner; l: Listing; now: Date }

async function link(c: Ctx, next: string) {
  return createLoginLink(c.env, `https://${c.site.domain}`, '', c.owner, next, LOGIN_LINK_HOURS * 60)
}

function hi(owner: Owner) {
  return `<p>Hi ${esc(owner.name.split(' ')[0] || 'there')},</p>`
}

const loginNote = `<p style="color:#666;font-size:13px">The button logs you straight in and works once within ${LOGIN_LINK_HOURS / 24} days. After that, log in with your email address on the website.</p>`

async function priceLine(c: Ctx) {
  const cfg = dirConfig(c.site)
  const phone = cfg.addons.find((a) => a.key === 'phone') || cfg.addons[0]
  const trial = cfg.trial_days && (await trialEligible(c.env, c.site, c.owner))
  return {
    trial: !!trial,
    text: trial
      ? `<b>Your first ${cfg.trial_days === 30 ? 'month is' : `${cfg.trial_days} days are`} free</b>, then it's ${money(phone.price)} a month. Cancel any time from your account.`
      : `It's ${money(phone.price)} a month. Cancel any time from your account.`,
  }
}

const where = (l: Listing) => `${l.sector_name || 'businesses'} in ${l.place_name || 'your area'}`

/** Day 3: what's missing on the listing. */
async function day3(c: Ctx) {
  const l = c.l
  const missing = [
    !l.tagline && 'a one-line summary that appears under your name in every list',
    !l.description && 'a few sentences about what you do and the areas you cover',
    !l.hours && 'your opening hours',
    !l.address && !l.postcode && 'your address or postcode, so people can see how close you are',
  ].filter(Boolean) as string[]
  if (missing.length < 2) return null
  return {
    subject: `${missing.length} quick wins for your ${c.site.name} listing`,
    html: `${hi(c.owner)}<p><b>${esc(l.name)}</b> is live on the ${esc(where(l))} page. Listings with more detail get more clicks, and these take a couple of minutes:</p><ul>${missing
      .map((m) => `<li>Add ${m}</li>`)
      .join('')}</ul>${emailButton(c.site, await link(c, `${dirConfig(c.site).account_path}/listing/${l.id}`), 'Update my listing')}${loginNote}`,
  }
}

/** Day 7: the first week's numbers. Skipped when there's too little to show. */
async function day7(c: Ctx) {
  const l = c.l
  const [from, to] = lastDays(7, c.now)
  const t = (await totalsFor(c.env, [l.id], from, to)).get(l.id) || zeroTotals()
  if (t.views + t.shown < 5) return null
  const comp = await competition(c.env, c.site.id, l.sector_id, l.place_id, l.id)
  const price = await priceLine(c)
  const subject = t.attempts
    ? `Your first week: customers tried to contact ${l.name} ${t.attempts === 1 ? 'once' : `${n(t.attempts)} times`}`
    : `Your first week on ${c.site.name}: ${plural(t.views + t.shown, 'view', 'views')}`
  const lines = [
    t.views ? `<li><b>${n(t.views)}</b> ${t.views === 1 ? 'view' : 'views'} of your listing</li>` : '',
    t.shown ? `<li>You were shown <b>${n(t.shown)}</b> times on ${esc(c.site.name)}'s lists of ${esc(where(l))}</li>` : '',
    t.attempts ? `<li><b>${n(t.attempts)}</b> ${t.attempts === 1 ? 'time' : 'times'} someone looked for your ${attemptWords(t)}</li>` : '',
  ].join('')
  return {
    subject,
    html: `${hi(c.owner)}<p>Here's how <b>${esc(l.name)}</b> did in the last week:</p><ul>${lines}</ul>${
      t.attempts
        ? `<p>They couldn't reach you, because the contact details on a free listing are hidden.${
            comp.paying
              ? ` ${plural(comp.paying, `other ${l.sector_singular || 'business'}`, `other ${(l.sector_name || 'businesses').toLowerCase()}`)} in ${esc(l.place_name || '')} already ${comp.paying === 1 ? 'shows' : 'show'} theirs.`
              : ''
          }</p>`
        : `<p>At the moment people who find you can't call, email or visit your website: the contact details on a free listing are hidden.</p>`
    }<p>Switch on your phone number so customers can call you straight from the page. ${price.text}</p>${emailButton(
      c.site,
      await link(c, `${dirConfig(c.site).account_path}/listing/${l.id}`),
      price.trial ? 'Show my phone number free' : 'Show my phone number',
    )}${loginNote}`,
  }
}

function attemptWords(t: Totals) {
  const w = [t.attempt_phone && 'phone number', t.attempt_email && 'email address', t.attempt_website && 'website'].filter(Boolean) as string[]
  return w.length > 1 ? `${w.slice(0, -1).join(', ')} or ${w.at(-1)}` : w[0] || 'contact details'
}

/** Day 14: switch on contact details, with the bundle. */
async function day14(c: Ctx) {
  const l = c.l
  const cfg = dirConfig(c.site)
  const bundle = bundlePrices(c.site)
  const price = await priceLine(c)
  const list = cfg.addons.map((a) => `<li><b>${esc(a.label)}</b>: ${esc(a.description || '')} (${money(a.price)} a month)</li>`).join('')
  return {
    subject: `Let customers contact ${l.name} directly`,
    html: `${hi(c.owner)}<p>Your listing on the ${esc(where(l))} page is free, and it stays free. The one thing a free listing doesn't do is let people get in touch: your contact details are hidden until you switch them on.</p><ul>${list}</ul>${
      bundle ? `<p><b>Or all three for ${money(cfg.bundle_price)} a month.</b></p>` : ''
    }<p>${price.text}</p>${emailButton(c.site, await link(c, `${cfg.account_path}/listing/${l.id}`), 'Choose what to show')}${loginNote}`,
  }
}

/** Day 21: a featured spot is free on their sector + town page. */
async function day21(c: Ctx) {
  const l = c.l
  const cfg = dirConfig(c.site)
  if (!l.sector_id || !l.place_id || !l.sector_slug || !l.place_slug) return null
  for (const p of cfg.premium.filter((x) => x.scope === 'sector_place')) {
    const taken = await premiumTaken(c.env, c.site.id, p.key, l.sector_id, l.place_id)
    if (taken >= p.slots) continue
    const left = p.slots - taken
    return {
      subject: `A featured spot is free: ${l.sector_name} in ${l.place_name}`,
      html: `${hi(c.owner)}<p>There ${left === 1 ? 'is 1 featured spot' : `are ${left} featured spots`} free at the top of the <a href="https://${c.site.domain}/${l.sector_slug}/${l.place_slug}">${esc(
        where(l),
      )}</a> page. A featured business shows above every other listing on the page${p.includes?.length ? ', with its contact details switched on' : ''}.</p><p><b>${esc(p.label)}</b>: ${money(p.price)} a month, and only ${plural(
        p.slots,
        'business',
        'businesses',
      )} can hold it on each page.</p>${emailButton(
        c.site,
        await link(c, `${cfg.account_path}/premium?listing=${l.id}&place=${l.place_slug}&sector=${l.sector_slug}`),
        'See the featured spot',
      )}${loginNote}`,
    }
  }
  return null
}

const STEP_EMAIL: Record<number, (c: Ctx) => Promise<{ subject: string; html: string } | null>> = { 3: day3, 7: day7, 14: day14, 21: day21 }

/** The monthly report: one block per listing. Skipped when every listing had almost no activity. */
async function report(env: Env, site: Site, owner: Owner, listings: Listing[], paying: boolean, now: Date) {
  const [from, to, , label] = lastMonth(now)
  const totals = await totalsFor(
    env,
    listings.map((l) => l.id),
    from,
    to,
  )
  const all = sumTotals([...totals.values()])
  if (all.views + all.shown < 3) return null
  const cfg = dirConfig(site)
  const blocks = listings
    .slice(0, 10)
    .map((l) => {
      const t = totals.get(l.id) || zeroTotals()
      const free = !l.paid
      const rows = [
        [`Views of your listing`, t.views],
        [`Times shown on ${esc(where(l))} and other lists`, t.shown],
        ...(free ? [[`Times someone looked for your ${attemptWords(t)}`, t.attempts]] : [[`Clicks on your phone, email or website`, t.contacts]]),
      ] as [string, number][]
      return `<h3 style="margin:22px 0 6px">${esc(l.name)}</h3><table style="width:100%;border-collapse:collapse">${rows
        .map(
          ([k, v]) =>
            `<tr><td style="padding:6px 0;border-bottom:1px solid #eee">${k}</td><td style="padding:6px 0;border-bottom:1px solid #eee;text-align:right"><b>${n(v)}</b></td></tr>`,
        )
        .join('')}</table>`
    })
    .join('')
  const first = listings[0]
  const anyFree = listings.some((l) => !l.paid)
  return {
    subject: `Your ${site.name} report for ${label}`,
    html: `${hi(owner)}<p>Here's how your listing${listings.length > 1 ? 's' : ''} did in ${label}.</p>${blocks}${
      anyFree && all.attempts
        ? `<p style="margin-top:20px">Customers tried to contact you ${all.attempts === 1 ? 'once' : `${n(all.attempts)} times`} but couldn't, because the details on a free listing are hidden. ${(await priceLine({ env, site, owner, l: first, now })).text}</p>`
        : ''
    }${emailButton(site, await createLoginLink(env, `https://${site.domain}`, '', owner, cfg.account_path, LOGIN_LINK_HOURS * 60), anyFree && !paying ? 'Switch on my contact details' : 'Manage my listing')}${loginNote}`,
  }
}

// ---------------------------------------------------------------- the daily run

async function ownedListings(env: Env, ownerId: number) {
  const { results } = await env.DB.prepare(
    `SELECT l.*, s.name sector_name, s.slug sector_slug, s.singular sector_singular, p.name place_name, p.slug place_slug FROM dir_listings l
     LEFT JOIN dir_sectors s ON s.id = l.sector_id LEFT JOIN dir_places p ON p.id = l.place_id
     WHERE l.owner_id = ? AND l.status = 'published' ORDER BY l.paid DESC, COALESCE(l.verified_at, l.created_at) DESC`,
  )
    .bind(ownerId)
    .all<Listing>()
  return results
}

/** Sends the follow-up emails and monthly reports that are due, up to the daily cap. Returns a line for the log. */
export async function sendDueEmails(env: Env, site: Site, now = new Date()): Promise<string> {
  const nurture = nurtureOn(site)
  const reports = reportsOn(site)
  if (!nurture && !reports) return 'emails: off (nurture_emails and monthly_reports not set)'
  const cap = Math.max(0, Math.min(95, Number(setting(site, 'email_daily_cap') ?? 60) || 0))
  const today = await env.DB.prepare(`SELECT COUNT(*) n FROM dir_email_log WHERE site_id = ? AND status = 'sent' AND sent_at >= date('now')`)
    .bind(site.id)
    .first<{ n: number }>()
  let budget = cap - (today?.n || 0)
  const counts: Record<string, number> = {}
  const bump = (k: string) => (counts[k] = (counts[k] || 0) + 1)
  let stopped = ''

  if (nurture && budget > 0) {
    const { results: owners } = await env.DB.prepare(
      `SELECT o.* FROM dir_owners o WHERE o.site_id = ? AND o.emails_off = 0 AND o.nurture_from IS NOT NULL AND o.nurture_from > datetime('now', '-35 days')
         AND NOT EXISTS (SELECT 1 FROM dir_subscriptions x JOIN dir_listings l ON l.id = x.listing_id WHERE l.owner_id = o.id AND x.status = 'active')
       ORDER BY o.nurture_from LIMIT 500`,
    )
      .bind(site.id)
      .all<Owner & { nurture_from: string }>()
    for (const owner of owners) {
      if (budget <= 0 || stopped) break
      const days = Math.floor((now.getTime() - Date.parse(owner.nurture_from.replace(' ', 'T') + 'Z')) / 86400_000)
      const step = [...STEPS].reverse().find((d) => d <= days)
      if (!step) continue
      const { results: done } = await env.DB.prepare(`SELECT kind FROM dir_email_log WHERE owner_id = ?`).bind(owner.id).all<{ kind: string }>()
      const had = new Set(done.map((d) => d.kind))
      if (had.has(`day${step}`)) continue
      // only the latest step that's due goes out; earlier ones that were missed are skipped, never sent in a burst
      const skip = STEPS.filter((d) => d < step && !had.has(`day${d}`)).map((d) => log(env, site, owner.id, `day${d}`, 'skipped'))
      if (skip.length) await env.DB.batch(skip)
      const l = (await ownedListings(env, owner.id))[0]
      const email = l ? await STEP_EMAIL[step]({ env, site, owner, l, now }) : null
      if (!email) {
        await log(env, site, owner.id, `day${step}`, 'skipped').run()
        bump(`day${step} skipped`)
        continue
      }
      const res = await send(env, site, owner, email.subject, email.html)
      if (res === 'quota') {
        stopped = 'Resend quota reached'
        break
      }
      await log(env, site, owner.id, `day${step}`, res).run()
      bump(`day${step} ${res}`)
      if (res === 'sent') budget--
    }
  }

  // monthly reports go out over the first 10 days of the month
  if (reports && budget > 0 && !stopped && now.getUTCDate() <= 10) {
    const [, , month] = lastMonth(now)
    const kind = `report:${month}`
    const { results: owners } = await env.DB.prepare(
      `SELECT o.* FROM dir_owners o WHERE o.site_id = ? AND o.emails_off = 0
         AND EXISTS (SELECT 1 FROM dir_listings l WHERE l.owner_id = o.id AND l.status = 'published' AND l.created_at < ?)
         AND NOT EXISTS (SELECT 1 FROM dir_email_log e WHERE e.owner_id = o.id AND e.kind = ?)
       ORDER BY o.id LIMIT ?`,
    )
      .bind(site.id, `${month}-28`, kind, Math.max(budget * 3, 30))
      .all<Owner>()
    for (const owner of owners) {
      if (budget <= 0) break
      const listings = await ownedListings(env, owner.id)
      const paying = listings.some((l) => l.paid > 0)
      const email = listings.length ? await report(env, site, owner, listings, paying, now) : null
      if (!email) {
        await log(env, site, owner.id, kind, 'skipped').run()
        bump('report skipped')
        continue
      }
      const res = await send(env, site, owner, email.subject, email.html)
      if (res === 'quota') {
        stopped = 'Resend quota reached'
        break
      }
      await log(env, site, owner.id, kind, res).run()
      bump(`report ${res}`)
      if (res === 'sent') budget--
    }
  }
  const summary = Object.entries(counts)
    .map(([k, v]) => `${k}: ${v}`)
    .join(', ')
  return `emails: ${summary || 'nothing due'}${stopped ? ` (${stopped})` : ''}`
}

/** The daily job for every directory site (or one site). Returns a log line per site. */
export async function runDaily(env: Env, onlySiteId?: number, now = new Date()) {
  const { results } = await env.DB.prepare('SELECT * FROM sites').all<any>()
  const out: string[] = []
  for (const row of results) {
    if (onlySiteId && row.id !== onlySiteId) continue
    const site = await getSite(env, row.id)
    if (!site?.settings.directory) continue
    const parts: string[] = []
    for (const job of [() => copyStats(env, site, now), () => sendDueEmails(env, site, now)]) {
      try {
        parts.push(await job())
      } catch (e) {
        parts.push(`error: ${e}`)
        console.error(`daily job for ${site.domain}: ${e}`)
      }
    }
    out.push(`${site.domain}: ${parts.join('; ')}`)
  }
  console.log(out.join('\n'))
  return out
}
