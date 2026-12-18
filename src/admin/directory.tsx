import { Hono } from 'hono'
import type { Env, Site } from '../types'
import { bumpCache, getSite } from '../lib/db'
import { slugify } from '../lib/util'
import { dirConfig, freeListingSlug, listingById, listingSubs, money, type Listing, type Place, type Sector } from '../lib/directory'
import { findOrCreateOwner, normEmail, sendEmail, emailShell, emailButton } from '../lib/dirauth'
import { nurtureOn, nurtureStart, offerLine, reportsOn, runDaily } from '../lib/dirmail'
import { lastDays, statsReadable, totalsFor } from '../lib/dirstats'
import { Admin, Field, Pager, page } from './ui'

// Admin for the business directory: approve listings, edit anything, manage sectors and places, see revenue.

type V = { Bindings: Env; Variables: { user: string } }
export const directoryAdmin = new Hono<V>()

async function siteFor(c: any): Promise<Site | null> {
  const s = await getSite(c.env, Number(c.req.param('sid')))
  return s && s.settings.directory ? s : null
}

function Tabs(props: { s: Site; on: string }) {
  const t = (k: string, href: string, label: string) => (
    <a href={`/sites/${props.s.id}/directory${href}`} class={props.on === k ? 'btn' : 'btn ghost'} style="margin-right:6px">
      {label}
    </a>
  )
  return (
    <div style="margin:0 0 18px">
      {t('listings', '', 'Listings')}
      {t('claims', '/claims', 'Claims')}
      {t('subs', '/subscriptions', 'Paid extras')}
      {t('sectors', '/sectors', 'Sectors')}
      {t('places', '/places', 'Places')}
      {t('owners', '/owners', 'Accounts')}
      {t('followup', '/followup', 'Follow-up')}
    </div>
  )
}

const PILL: Record<string, string> = {
  published: 'published',
  pending: 'draft',
  rejected: 'draft',
  suspended: 'draft',
}

// ---------------------------------------------------------------- listings

directoryAdmin.get('/sites/:sid/directory', async (c) => {
  const s = await siteFor(c)
  if (!s) return c.notFound()
  const q = (c.req.query('q') || '').trim()
  const status = c.req.query('status') || ''
  const sector = Number(c.req.query('sector')) || 0
  const pg = Math.max(1, Number(c.req.query('page')) || 1)
  const per = 50
  const where = ['l.site_id = ?']
  const binds: unknown[] = [s.id]
  if (status) (where.push('l.status = ?'), binds.push(status))
  if (sector) (where.push('l.sector_id = ?'), binds.push(sector))
  if (q) (where.push('(l.name LIKE ? OR o.email LIKE ? OR p.name LIKE ?)'), binds.push(`%${q}%`, `%${q}%`, `%${q}%`))
  const w = where.join(' AND ')
  const [list, count, stats, sectors] = await c.env.DB.batch([
    c.env.DB.prepare(
      `SELECT l.id, l.name, l.slug, l.status, l.verified, l.created_at, l.source, s.name sector_name, p.name place_name, o.email owner_email,
         (SELECT group_concat(DISTINCT x.kind) FROM dir_subscriptions x WHERE x.listing_id = l.id AND x.status = 'active') extras
       FROM dir_listings l LEFT JOIN dir_sectors s ON s.id = l.sector_id LEFT JOIN dir_places p ON p.id = l.place_id LEFT JOIN dir_owners o ON o.id = l.owner_id
       WHERE ${w} ORDER BY (l.status = 'pending') DESC, l.created_at DESC LIMIT ? OFFSET ?`,
    ).bind(...binds, per, (pg - 1) * per),
    c.env.DB.prepare(
      `SELECT COUNT(*) n FROM dir_listings l LEFT JOIN dir_places p ON p.id = l.place_id LEFT JOIN dir_owners o ON o.id = l.owner_id WHERE ${w}`,
    ).bind(...binds),
    c.env.DB.prepare(
      `SELECT (SELECT COUNT(*) FROM dir_listings WHERE site_id = ? AND status = 'published') live,
              (SELECT COUNT(*) FROM dir_listings WHERE site_id = ? AND status = 'pending') pending,
              (SELECT COUNT(*) FROM dir_owners WHERE site_id = ?) owners,
              (SELECT COALESCE(SUM(price), 0) FROM dir_subscriptions WHERE site_id = ? AND status = 'active' AND source = 'stripe') mrr,
              (SELECT COUNT(*) FROM dir_subscriptions WHERE site_id = ? AND status = 'active' AND kind = 'premium') premium,
              (SELECT COUNT(*) FROM dir_claims WHERE site_id = ? AND status = 'pending') claims,
              (SELECT COUNT(*) FROM dir_listings WHERE site_id = ? AND verified = 1) verified`,
    ).bind(s.id, s.id, s.id, s.id, s.id, s.id, s.id),
    c.env.DB.prepare('SELECT id, name FROM dir_sectors WHERE site_id = ? ORDER BY name').bind(s.id),
  ])
  const rows = list.results as any[]
  const total = (count.results[0] as any).n as number
  const st = stats.results[0] as any
  const qs = (n: number) =>
    `?${new URLSearchParams({ ...(q ? { q } : {}), ...(status ? { status } : {}), ...(sector ? { sector: String(sector) } : {}), page: String(n) })}`
  return page(
    <Admin title="Directory" site={s} active="directory" user={c.get('user')} flash={c.req.query('msg')}>
      <div class="bar">
        <h1>Directory</h1>
        <a class="btn" href={`/sites/${s.id}/directory/listings/new`}>
          + Add listing
        </a>
      </div>
      <Tabs s={s} on="listings" />
      <div class="stats">
        <div class="panel">
          <b>{st.live}</b>
          <span>live listings</span>
        </div>
        <div class="panel">
          <b>{st.pending ? <a href={`/sites/${s.id}/directory?status=pending`}>{st.pending}</a> : 0}</b>
          <span>waiting for approval</span>
        </div>
        <div class="panel">
          <b>{money(st.mrr)}</b>
          <span>per month (Stripe)</span>
        </div>
        <div class="panel">
          <b>{st.premium}</b>
          <span>featured spots</span>
        </div>
        <div class="panel">
          <b>{st.claims ? <a href={`/sites/${s.id}/directory/claims`}>{st.claims}</a> : 0}</b>
          <span>claims to check</span>
        </div>
        <div class="panel">
          <b>{st.verified}</b>
          <span>verified</span>
        </div>
      </div>
      <form class="filters" method="get">
        <input name="q" value={q} placeholder="Business, email or town" />
        <select name="status">
          <option value="">Any status</option>
          {['pending', 'published', 'rejected', 'suspended'].map((x) => (
            <option selected={status === x}>{x}</option>
          ))}
        </select>
        <select name="sector">
          <option value="">Any sector</option>
          {(sectors.results as any[]).map((x) => (
            <option value={String(x.id)} selected={sector === x.id}>
              {x.name}
            </option>
          ))}
        </select>
        <button class="btn ghost">Filter</button>
      </form>
      <table class="tbl">
        <thead>
          <tr>
            <th>Business</th>
            <th>Sector · town</th>
            <th>Account</th>
            <th>Extras</th>
            <th>Status</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          {rows.map((l) => (
            <tr>
              <td>
                <a href={`/sites/${s.id}/directory/listings/${l.id}`}>
                  <b>{l.name}</b>
                </a>
                <div class="muted small">
                  {l.created_at.slice(0, 10)} · {l.source}
                </div>
              </td>
              <td class="small">
                {l.sector_name || '—'} · {l.place_name || '—'}
              </td>
              <td class="small">{l.owner_email || <span class="muted">none</span>}</td>
              <td class="small">{l.extras || <span class="muted">free</span>}</td>
              <td>
                <span class={`pill ${PILL[l.status]}`}>{l.status}</span>
                {l.verified ? (
                  <div class="small" style="color:#147049;font-weight:600">
                    ✓ verified
                  </div>
                ) : null}
              </td>
              <td style="white-space:nowrap">
                {l.status === 'pending' ? (
                  <>
                    <form method="post" action={`/sites/${s.id}/directory/listings/${l.id}/status`} class="inline">
                      <input type="hidden" name="status" value="published" />
                      <button class="btn" style="padding:5px 12px">
                        Approve
                      </button>
                    </form>{' '}
                    <a href={`/sites/${s.id}/directory/listings/${l.id}#moderate`}>Reject…</a>
                  </>
                ) : l.status === 'published' ? (
                  <a href={`/preview/${s.id}/business/${l.slug}`} target="_blank">
                    View
                  </a>
                ) : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {!rows.length ? <p class="muted">No listings match.</p> : null}
      <Pager page={pg} pages={Math.ceil(total / per)} href={(n) => qs(n)} />
    </Admin>,
  )
})

async function moderationEmail(env: Env, s: Site, l: Listing, status: string, note: string) {
  const owner = l.owner_id
    ? await env.DB.prepare('SELECT email, name FROM dir_owners WHERE id = ?').bind(l.owner_id).first<{ email: string; name: string }>()
    : null
  if (!owner) return
  const cfg = dirConfig(s)
  const live = `https://${s.domain}/business/${l.slug}`
  const html =
    status === 'published'
      ? `<p>Good news: <b>${l.name}</b> is now live on ${s.name}.</p>${emailButton(s, live, 'See your listing')}<p>Right now people who find you can read about you, but they can't call, email or visit your website: contact details are hidden on a free listing. Switch them on from <a href="https://${s.domain}${cfg.account_path}">your account</a>.</p>${await offerLine(env, s, l.owner_id!)}`
      : `<p>We couldn't approve <b>${l.name}</b> on ${s.name}.</p>${note ? `<p><b>Why:</b> ${note}</p>` : ''}<p>You can update it from <a href="https://${s.domain}${cfg.account_path}">your account</a> and it will be checked again.</p>`
  await sendEmail(env, s, owner.email, status === 'published' ? `${l.name} is live on ${s.name}` : `About your ${s.name} listing`, emailShell(s, html))
}

directoryAdmin.post('/sites/:sid/directory/listings/:id/status', async (c) => {
  const s = await siteFor(c)
  if (!s) return c.notFound()
  const f = await c.req.parseBody()
  const status = String(f.status)
  if (!['published', 'pending', 'rejected', 'suspended'].includes(status)) return c.text('bad status', 400)
  const l = await listingById(c.env, Number(c.req.param('id')))
  if (!l || l.site_id !== s.id) return c.notFound()
  const note = String(f.note || '').trim()
  const verified = f.verified === undefined ? l.verified : f.verified === '1' ? 1 : 0
  await c.env.DB.prepare(
    `UPDATE dir_listings SET status = ?, admin_note = ?, verified = ?, verified_at = CASE WHEN ? = 1 AND verified = 0 THEN datetime('now') WHEN ? = 0 THEN NULL ELSE verified_at END,
       updated_at = datetime('now') WHERE id = ?`,
  )
    .bind(status, note, verified, verified, verified, l.id)
    .run()
  await bumpCache(c.env, s.id)
  if (status === 'published' && l.owner_id) await nurtureStart(c.env, l.owner_id).run()
  if (l.status !== status && (status === 'published' || status === 'rejected') && f.notify !== 'no')
    c.executionCtx.waitUntil(moderationEmail(c.env, s, l, status, note))
  return c.redirect(`/sites/${s.id}/directory?msg=${encodeURIComponent(`${l.name}: ${status}`)}${status === 'published' ? '&status=pending' : ''}`)
})

async function sectorsAndPlace(env: Env, siteId: number) {
  const { results } = await env.DB.prepare('SELECT * FROM dir_sectors WHERE site_id = ? ORDER BY name').bind(siteId).all<Sector>()
  return results
}

function ListingForm(props: { s: Site; l?: Listing | null; sectors: Sector[]; ownerEmail?: string }) {
  const l = props.l
  return (
    <form method="post" class="form" action={`/sites/${props.s.id}/directory/listings/${l ? l.id : 'new'}`}>
      <div class="grid2">
        <Field label="Business name" name="name" value={l?.name} required />
        <Field label="URL slug" name="slug" value={l?.slug} help="/business/…, blank = from the name" />
        <label class="field">
          <span>Sector</span>
          <select name="sector_id">
            {props.sectors.map((x) => (
              <option value={String(x.id)} selected={x.id === l?.sector_id}>
                {x.name}
              </option>
            ))}
          </select>
        </label>
        <Field label="Town or city" name="place" value={l?.place_name} required help="exact place name" />
        <Field label="Account email" name="owner_email" value={props.ownerEmail} help="who can manage it; blank = nobody" />
        <Field label="Logo URL" name="logo" value={l?.logo} help="/media/… from the Media tab" />
      </div>
      <Field label="One-line summary" name="tagline" value={l?.tagline} />
      <Field label="Description" name="description" type="textarea" rows={6} value={l?.description} />
      <div class="grid2">
        <Field label="Street address" name="address" value={l?.address} />
        <Field label="Postcode" name="postcode" value={l?.postcode} />
        <Field label="Phone" name="phone" value={l?.phone} help="shown with the phone add-on" />
        <Field label="Email" name="email" value={l?.email} help="shown with the email add-on" />
        <Field label="Website" name="website" value={l?.website} help="shown with the website add-on" />
      </div>
      <Field label="Opening hours" name="hours" type="textarea" rows={3} value={l?.hours} />
      <button class="btn">Save listing</button>
    </form>
  )
}

directoryAdmin.get('/sites/:sid/directory/listings/:id', async (c) => {
  const s = await siteFor(c)
  if (!s) return c.notFound()
  const isNew = c.req.param('id') === 'new'
  const l = isNew ? null : await listingById(c.env, Number(c.req.param('id')))
  if (!isNew && (!l || l.site_id !== s.id)) return c.notFound()
  const sectors = await sectorsAndPlace(c.env, s.id)
  const owner = l?.owner_id ? await c.env.DB.prepare('SELECT * FROM dir_owners WHERE id = ?').bind(l.owner_id).first<any>() : null
  const subs = l ? await listingSubs(c.env, l.id) : []
  const cfg = dirConfig(s)
  return page(
    <Admin title={l?.name || 'New listing'} site={s} active="directory" user={c.get('user')} flash={c.req.query('msg')}>
      <p>
        <a href={`/sites/${s.id}/directory`}>← Directory</a>
      </p>
      <div class="bar">
        <h1>{l?.name || 'New listing'}</h1>
        {l ? <span class={`pill ${PILL[l.status]}`}>{l.status}</span> : null}
        {l?.status === 'published' ? (
          <a href={`/preview/${s.id}/business/${l.slug}`} target="_blank">
            Preview ↗
          </a>
        ) : null}
      </div>
      {l ? (
        <div class="panel" id="moderate" style="margin-bottom:18px">
          <h3 style="margin-top:0">Status</h3>
          <form method="post" action={`/sites/${s.id}/directory/listings/${l.id}/status`} class="form">
            <div class="grid2">
              <label class="field">
                <span>Status</span>
                <select name="status">
                  {['pending', 'published', 'rejected', 'suspended'].map((x) => (
                    <option selected={l.status === x}>{x}</option>
                  ))}
                </select>
              </label>
              <label class="field">
                <span>Email the owner?</span>
                <select name="notify">
                  <option value="yes">Yes, when approved or rejected</option>
                  <option value="no">No</option>
                </select>
              </label>
            </div>
            <label class="field">
              <span>Verified badge</span>
              <select name="verified">
                <option value="0" selected={!l.verified}>
                  Not verified (shows “Claim your business listing”)
                </option>
                <option value="1" selected={!!l.verified}>
                  Verified
                </option>
              </select>
            </label>
            <Field label="Note to the owner" name="note" value={l.admin_note} help="shown in their account if rejected" />
            <button class="btn">Update status</button>
          </form>
        </div>
      ) : null}
      <ListingForm s={s} l={l} sectors={sectors} ownerEmail={owner?.email} />
      {l ? (
        <div class="panel" style="margin-top:22px">
          <h3 style="margin-top:0">Paid extras</h3>
          <table class="tbl">
            <thead>
              <tr>
                <th>Extra</th>
                <th>Page</th>
                <th>£/month</th>
                <th>Source</th>
                <th>Status</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {subs.map((x) => (
                <tr>
                  <td>
                    {x.kind === 'premium'
                      ? cfg.premium.find((p) => p.key === x.package)?.label || x.package
                      : cfg.addons.find((a) => a.key === x.kind)?.label || x.kind}
                  </td>
                  <td class="small">
                    {x.kind === 'premium' ? (x.sector_name ? `${x.sector_name} in ${x.place_name}` : `All businesses in ${x.place_name}`) : '—'}
                  </td>
                  <td>{money(x.price)}</td>
                  <td class="small">
                    {x.source}
                    {x.stripe_subscription_id ? <div class="muted">{x.stripe_subscription_id}</div> : null}
                  </td>
                  <td>
                    {x.status}
                    {x.ending ? ` (ends ${x.current_period_end?.slice(0, 10) || ''})` : ''}
                  </td>
                  <td>
                    {x.source === 'manual' || x.status === 'pending' ? (
                      <form method="post" action={`/sites/${s.id}/directory/extras/${x.id}/remove`} class="inline">
                        <button class="btn ghost" style="padding:4px 10px">
                          Remove
                        </button>
                      </form>
                    ) : (
                      <span class="muted small">cancel in Stripe or by the owner</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <form method="post" action={`/sites/${s.id}/directory/listings/${l.id}/grant`} class="filters" style="margin-top:12px">
            <select name="what">
              {cfg.addons.map((a) => (
                <option value={a.key}>{a.label}</option>
              ))}
              {cfg.premium.map((p) => (
                <option value={`premium:${p.key}`}>{p.label} (featured)</option>
              ))}
            </select>
            <input name="place" placeholder="Town (featured only)" />
            <select name="sector_id">
              <option value="">Sector page (featured only)</option>
              {sectors.map((x) => (
                <option value={String(x.id)}>{x.name}</option>
              ))}
            </select>
            <button class="btn ghost">Give free</button>
          </form>
          <p class="muted small">Free extras don't go through Stripe. Use them for trials, partners or customers who pay you another way.</p>
        </div>
      ) : null}
      {l ? (
        <>
          <form
            method="post"
            action={`/sites/${s.id}/directory/listings/${l.id}/delete`}
            onsubmit="return confirm('Delete this listing for good? Cancel any Stripe billing for it first.')"
            style="margin-top:22px"
          >
            <label class="chk" style="display:block;margin-bottom:10px">
              <input type="checkbox" name="suppress" value="no" /> Allow imports to add this business again later (leave unticked for removal requests)
            </label>
            <button class="btn danger">Delete listing</button>
          </form>
          {l.external_id ? (
            <p class="muted small">
              Imported from{' '}
              {l.external_id.startsWith('osm:') ? (
                <a href={`https://www.openstreetmap.org/${l.external_id.slice(4)}`} target="_blank">
                  OpenStreetMap ({l.external_id.slice(4)})
                </a>
              ) : (
                l.external_id
              )}
            </p>
          ) : null}
        </>
      ) : null}
      {owner ? (
        <p class="muted small" style="margin-top:14px">
          Account: {owner.name} &lt;{owner.email}&gt; · last login {owner.last_login_at || 'never'}
          {owner.stripe_customer_id ? (
            <>
              {' '}
              · Stripe{' '}
              <a href={`https://dashboard.stripe.com/customers/${owner.stripe_customer_id}`} target="_blank">
                {owner.stripe_customer_id}
              </a>
            </>
          ) : null}
        </p>
      ) : null}
    </Admin>,
  )
})

directoryAdmin.post('/sites/:sid/directory/listings/:id', async (c) => {
  const s = await siteFor(c)
  if (!s) return c.notFound()
  const f = await c.req.parseBody()
  const v = (k: string, max = 3000) =>
    String(f[k] ?? '')
      .trim()
      .slice(0, max)
  const isNew = c.req.param('id') === 'new'
  const place = await c.env.DB.prepare('SELECT * FROM dir_places WHERE site_id = ? AND (lower(name) = lower(?) OR slug = ?) ORDER BY population DESC LIMIT 1')
    .bind(s.id, v('place'), slugify(v('place')))
    .first<Place>()
  if (!place) return c.text(`No place called "${v('place')}". Add it under Directory → Places first.`, 400)
  const email = normEmail(v('owner_email'))
  const owner = email ? await findOrCreateOwner(c.env, s.id, email) : null
  let slug = slugify(v('slug') || '')
  const fields = [
    v('name', 120),
    Number(v('sector_id')) || null,
    place.id,
    v('tagline', 140),
    v('description'),
    v('address', 160),
    v('postcode', 10).toUpperCase(),
    v('website', 200),
    v('email', 200),
    v('phone', 30),
    v('hours', 600),
    v('logo', 300),
    owner?.id ?? null,
  ]
  let id: number
  if (isNew) {
    slug = await freeListingSlug(c.env, s.id, slug || slugify(`${v('name')} ${place.name}`))
    const r = await c.env.DB.prepare(
      `INSERT INTO dir_listings (name, sector_id, place_id, tagline, description, address, postcode, website, email, phone, hours, logo, owner_id, site_id, slug, status, source)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'published', 'admin') RETURNING id`,
    )
      .bind(...fields, s.id, slug)
      .first<{ id: number }>()
    id = r!.id
  } else {
    id = Number(c.req.param('id'))
    const cur = await listingById(c.env, id)
    if (!cur || cur.site_id !== s.id) return c.notFound()
    if (slug && slug !== cur.slug) {
      const taken = await c.env.DB.prepare('SELECT 1 FROM dir_listings WHERE site_id = ? AND slug = ? AND id != ?').bind(s.id, slug, id).first()
      if (taken) return c.text(`The slug "${slug}" is already used by another listing.`, 400)
      // keep the old address working
      await c.env.DB.prepare('INSERT OR REPLACE INTO redirects (site_id, from_path, to_path, code) VALUES (?, ?, ?, 301)')
        .bind(s.id, `/business/${cur.slug}`, `/business/${slug}`)
        .run()
    }
    await c.env.DB.prepare(
      `UPDATE dir_listings SET name = ?, sector_id = ?, place_id = ?, tagline = ?, description = ?, address = ?, postcode = ?, website = ?, email = ?, phone = ?, hours = ?, logo = ?, owner_id = ?,
         slug = ?, updated_at = datetime('now') WHERE id = ?`,
    )
      .bind(...fields, slug || cur.slug, id)
      .run()
  }
  await bumpCache(c.env, s.id)
  return c.redirect(`/sites/${s.id}/directory/listings/${id}?msg=Saved`)
})

directoryAdmin.post('/sites/:sid/directory/listings/:id/delete', async (c) => {
  const s = await siteFor(c)
  if (!s) return c.notFound()
  const l = await listingById(c.env, Number(c.req.param('id')))
  if (!l || l.site_id !== s.id) return c.notFound()
  const f = await c.req.parseBody()
  // unless told otherwise, a deleted listing is never re-added by a later import
  if (f.suppress !== 'no') {
    const keys = [`${l.name.trim().toLowerCase()}|${l.place_slug || ''}`, ...(l.external_id ? [l.external_id] : [])]
    await c.env.DB.batch(
      keys.map((k) => c.env.DB.prepare(`INSERT OR IGNORE INTO dir_suppressed (site_id, key, reason) VALUES (?, ?, 'deleted in admin')`).bind(s.id, k)),
    )
  }
  await c.env.DB.prepare('DELETE FROM dir_listings WHERE id = ? AND site_id = ?').bind(l.id, s.id).run()
  await bumpCache(c.env, s.id)
  return c.redirect(`/sites/${s.id}/directory?msg=Deleted`)
})

directoryAdmin.post('/sites/:sid/directory/listings/:id/grant', async (c) => {
  const s = await siteFor(c)
  if (!s) return c.notFound()
  const l = await listingById(c.env, Number(c.req.param('id')))
  if (!l || l.site_id !== s.id) return c.notFound()
  const f = await c.req.parseBody()
  const what = String(f.what || '')
  const cfg = dirConfig(s)
  if (what.startsWith('premium:')) {
    const pkg = cfg.premium.find((p) => p.key === what.slice(8))
    const place = await c.env.DB.prepare('SELECT * FROM dir_places WHERE site_id = ? AND lower(name) = lower(?) ORDER BY population DESC LIMIT 1')
      .bind(s.id, String(f.place || '').trim())
      .first<Place>()
    const sectorId = pkg?.scope === 'sector_place' ? Number(f.sector_id) || l.sector_id : null
    if (!pkg || !place) return c.text('Choose a featured package and type an exact town name.', 400)
    await c.env.DB.prepare(
      `INSERT INTO dir_subscriptions (site_id, listing_id, kind, package, sector_id, place_id, price, status, source) VALUES (?, ?, 'premium', ?, ?, ?, 0, 'active', 'manual')`,
    )
      .bind(s.id, l.id, pkg.key, sectorId, place.id)
      .run()
  } else {
    if (!cfg.addons.some((a) => a.key === what)) return c.text('Unknown add-on', 400)
    await c.env.DB.prepare(`INSERT INTO dir_subscriptions (site_id, listing_id, kind, price, status, source) VALUES (?, ?, ?, 0, 'active', 'manual')`)
      .bind(s.id, l.id, what)
      .run()
  }
  await bumpCache(c.env, s.id)
  return c.redirect(`/sites/${s.id}/directory/listings/${l.id}?msg=Added`)
})

directoryAdmin.post('/sites/:sid/directory/extras/:xid/remove', async (c) => {
  const s = await siteFor(c)
  if (!s) return c.notFound()
  const x = await c.env.DB.prepare('SELECT listing_id FROM dir_subscriptions WHERE id = ? AND site_id = ?')
    .bind(Number(c.req.param('xid')), s.id)
    .first<{ listing_id: number }>()
  if (!x) return c.notFound()
  await c.env.DB.prepare(`UPDATE dir_subscriptions SET status = 'canceled', updated_at = datetime('now') WHERE id = ?`)
    .bind(Number(c.req.param('xid')))
    .run()
  await bumpCache(c.env, s.id)
  return c.redirect(`/sites/${s.id}/directory/listings/${x.listing_id}?msg=Removed`)
})

// ---------------------------------------------------------------- claims

directoryAdmin.get('/sites/:sid/directory/claims', async (c) => {
  const s = await siteFor(c)
  if (!s) return c.notFound()
  const show = c.req.query('show') === 'all' ? 'all' : 'pending'
  const { results } = await c.env.DB.prepare(
    `SELECT cl.*, l.name listing, l.slug, l.verified, l.owner_id current_owner, o.email,
       (SELECT email FROM dir_owners WHERE id = l.owner_id) current_email, sc.name sector_name, p.name place_name
     FROM dir_claims cl JOIN dir_listings l ON l.id = cl.listing_id JOIN dir_owners o ON o.id = cl.owner_id
     LEFT JOIN dir_sectors sc ON sc.id = l.sector_id LEFT JOIN dir_places p ON p.id = l.place_id
     WHERE cl.site_id = ? ${show === 'pending' ? "AND cl.status = 'pending'" : ''} ORDER BY cl.status = 'pending' DESC, cl.created_at DESC LIMIT 300`,
  )
    .bind(s.id)
    .all<any>()
  return page(
    <Admin title="Claims" site={s} active="directory" user={c.get('user')} flash={c.req.query('msg')}>
      <h1>Listing claims</h1>
      <Tabs s={s} on="claims" />
      <p class="muted">
        Approving a claim moves the listing into the claimant's account and gives it the Verified badge. Check it first, for example by calling the business on
        its own published number. {show === 'pending' ? <a href="?show=all">Show decided claims too</a> : <a href="?">Only pending</a>}
      </p>
      <table class="tbl">
        <thead>
          <tr>
            <th>Listing</th>
            <th>Claimed by</th>
            <th>Details</th>
            <th>Status</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          {results.map((x) => (
            <tr>
              <td>
                <a href={`/sites/${s.id}/directory/listings/${x.listing_id}`}>
                  <b>{x.listing}</b>
                </a>
                <div class="muted small">
                  {x.sector_name} · {x.place_name}
                </div>
                {x.current_owner && x.current_owner !== x.owner_id ? (
                  <div class="small" style="color:#b45309">
                    Already in account {x.current_email}
                  </div>
                ) : null}
                {x.current_owner === x.owner_id ? <div class="small muted">Their own listing (verification)</div> : null}
              </td>
              <td class="small">
                <b>{x.name}</b> · {x.role}
                <div>{x.email}</div>
                <div>☎ {x.phone}</div>
              </td>
              <td class="small" style="max-width:280px">
                {x.message || <span class="muted">—</span>}
                <div class="muted">{x.created_at.slice(0, 16)}</div>
              </td>
              <td>
                <span class={`pill ${x.status === 'approved' ? 'published' : 'draft'}`}>{x.status}</span>
                {x.admin_note ? <div class="small muted">{x.admin_note}</div> : null}
              </td>
              <td style="white-space:nowrap">
                {x.status === 'pending' ? (
                  <form method="post" action={`/sites/${s.id}/directory/claims/${x.id}`} class="inline">
                    <button class="btn" name="decision" value="approved" style="padding:5px 12px">
                      Approve
                    </button>{' '}
                    <input name="note" placeholder="Reason if rejecting" style="width:150px" />{' '}
                    <button class="btn ghost" name="decision" value="rejected" style="padding:5px 12px">
                      Reject
                    </button>
                  </form>
                ) : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {!results.length ? <p class="muted">No claims waiting.</p> : null}
    </Admin>,
  )
})

directoryAdmin.post('/sites/:sid/directory/claims/:id', async (c) => {
  const s = await siteFor(c)
  if (!s) return c.notFound()
  const f = await c.req.parseBody()
  const decision = String(f.decision)
  const note = String(f.note || '')
    .trim()
    .slice(0, 500)
  const cl = await c.env.DB.prepare(
    `SELECT cl.*, o.email, l.name listing, l.slug FROM dir_claims cl JOIN dir_owners o ON o.id = cl.owner_id JOIN dir_listings l ON l.id = cl.listing_id
     WHERE cl.id = ? AND cl.site_id = ? AND cl.status = 'pending'`,
  )
    .bind(Number(c.req.param('id')), s.id)
    .first<any>()
  if (!cl || !['approved', 'rejected'].includes(decision)) return c.redirect(`/sites/${s.id}/directory/claims`)
  const stmts = [c.env.DB.prepare(`UPDATE dir_claims SET status = ?, admin_note = ?, decided_at = datetime('now') WHERE id = ?`).bind(decision, note, cl.id)]
  if (decision === 'approved') {
    stmts.push(
      // the listing moves to the claimant; it's published if it was waiting, and verified
      c.env.DB.prepare(
        `UPDATE dir_listings SET owner_id = ?, verified = 1, verified_at = datetime('now'), status = CASE WHEN status = 'pending' THEN 'published' ELSE status END,
           updated_at = datetime('now') WHERE id = ?`,
      ).bind(cl.owner_id, cl.listing_id),
      // other people's claims on the same listing are closed
      c.env.DB.prepare(
        `UPDATE dir_claims SET status = 'rejected', admin_note = 'Another claim was approved', decided_at = datetime('now') WHERE listing_id = ? AND status = 'pending' AND id != ?`,
      ).bind(cl.listing_id, cl.id),
    )
  }
  if (decision === 'approved') stmts.push(nurtureStart(c.env, cl.owner_id))
  await c.env.DB.batch(stmts)
  await bumpCache(c.env, s.id)
  const cfg = dirConfig(s)
  const acct = `https://${s.domain}${cfg.account_path}`
  const offer = decision === 'approved' ? await offerLine(c.env, s, cl.owner_id) : ''
  c.executionCtx.waitUntil(
    sendEmail(
      c.env,
      s,
      cl.email,
      decision === 'approved' ? `${cl.listing} is now verified on ${s.name}` : `About your claim for ${cl.listing}`,
      emailShell(
        s,
        decision === 'approved'
          ? `<p>Hi ${cl.name.split(' ')[0] || 'there'},</p><p>Your claim has been approved: <b>${cl.listing}</b> is now in your account and shows a <b>Verified</b> badge.</p>${emailButton(s, acct, 'Manage your listing')}<p>From your account you can update the details and switch on your phone number, email address and website link, so customers can contact you straight from the page.</p>${offer}`
          : `<p>Hi ${cl.name.split(' ')[0] || 'there'},</p><p>We couldn't approve your claim for <b>${cl.listing}</b>.</p>${note ? `<p><b>Why:</b> ${note}</p>` : ''}<p>If you think this is a mistake, reply to this email or contact us through the website.</p>`,
      ),
    ),
  )
  return c.redirect(`/sites/${s.id}/directory/claims?msg=${encodeURIComponent(`${cl.listing}: claim ${decision}`)}`)
})

// ---------------------------------------------------------------- paid extras

directoryAdmin.get('/sites/:sid/directory/subscriptions', async (c) => {
  const s = await siteFor(c)
  if (!s) return c.notFound()
  const cfg = dirConfig(s)
  const { results } = await c.env.DB.prepare(
    `SELECT x.*, l.name listing, l.id lid, o.email, sc.name sector_name, p.name place_name FROM dir_subscriptions x
     JOIN dir_listings l ON l.id = x.listing_id LEFT JOIN dir_owners o ON o.id = l.owner_id
     LEFT JOIN dir_sectors sc ON sc.id = x.sector_id LEFT JOIN dir_places p ON p.id = x.place_id
     WHERE x.site_id = ? AND x.status = 'active' ORDER BY x.created_at DESC LIMIT 1000`,
  )
    .bind(s.id)
    .all<any>()
  const byKind = new Map<string, { n: number; sum: number }>()
  for (const r of results) {
    const k =
      r.kind === 'premium' ? cfg.premium.find((p) => p.key === r.package)?.label || r.package : cfg.addons.find((a) => a.key === r.kind)?.label || r.kind
    const e = byKind.get(k) || { n: 0, sum: 0 }
    e.n++
    if (r.source === 'stripe') e.sum += r.price
    byKind.set(k, e)
  }
  return page(
    <Admin title="Paid extras" site={s} active="directory" user={c.get('user')}>
      <h1>Paid extras</h1>
      <Tabs s={s} on="subs" />
      <div class="stats">
        {[...byKind.entries()].map(([k, e]) => (
          <div class="panel">
            <b>{e.n}</b>
            <span>
              {k} · {money(e.sum)}/mo
            </span>
          </div>
        ))}
      </div>
      <table class="tbl">
        <thead>
          <tr>
            <th>Listing</th>
            <th>Extra</th>
            <th>Page</th>
            <th>£/month</th>
            <th>Since</th>
            <th>Source</th>
          </tr>
        </thead>
        <tbody>
          {results.map((r) => (
            <tr>
              <td>
                <a href={`/sites/${s.id}/directory/listings/${r.lid}`}>{r.listing}</a>
                <div class="muted small">{r.email}</div>
              </td>
              <td>{r.kind === 'premium' ? cfg.premium.find((p) => p.key === r.package)?.label || r.package : r.kind}</td>
              <td class="small">{r.kind === 'premium' ? (r.sector_name ? `${r.sector_name} in ${r.place_name}` : r.place_name) : ''}</td>
              <td>{money(r.price)}</td>
              <td class="small">
                {r.created_at.slice(0, 10)}
                {r.ending ? <div class="muted">ends {r.current_period_end?.slice(0, 10)}</div> : null}
              </td>
              <td class="small">{r.source}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Admin>,
  )
})

// ---------------------------------------------------------------- sectors

directoryAdmin.get('/sites/:sid/directory/sectors', async (c) => {
  const s = await siteFor(c)
  if (!s) return c.notFound()
  const { results } = await c.env.DB.prepare(
    `SELECT x.*, (SELECT COUNT(*) FROM dir_listings l WHERE l.sector_id = x.id) n FROM dir_sectors x WHERE x.site_id = ? ORDER BY x.grp, x.sort, x.name`,
  )
    .bind(s.id)
    .all<Sector & { n: number }>()
  const edit = c.req.query('edit') ? results.find((x) => x.id === Number(c.req.query('edit'))) : null
  return page(
    <Admin title="Sectors" site={s} active="directory" user={c.get('user')} flash={c.req.query('msg')}>
      <h1>Sectors</h1>
      <Tabs s={s} on="sectors" />
      <div class="grid2" style="align-items:start">
        <table class="tbl">
          <thead>
            <tr>
              <th>Sector</th>
              <th>Group</th>
              <th>Listings</th>
            </tr>
          </thead>
          <tbody>
            {results.map((x) => (
              <tr>
                <td>
                  <a href={`?edit=${x.id}`}>
                    {x.icon && !x.icon.startsWith('/') ? `${x.icon} ` : ''}
                    <b>{x.name}</b>
                  </a>
                  <div class="muted small">/{x.slug}</div>
                </td>
                <td class="small">{x.grp}</td>
                <td>{x.n}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div>
          <div class="panel">
            <h3 style="margin-top:0">{edit ? `Edit ${edit.name}` : 'Add a sector'}</h3>
            <form method="post" class="form" action={`/sites/${s.id}/directory/sectors`}>
              <input type="hidden" name="id" value={edit ? String(edit.id) : ''} />
              <Field label="Name (plural)" name="name" value={edit?.name} required help="Accountants" />
              <Field label="Singular" name="singular" value={edit?.singular} help="accountant" />
              <Field label="URL slug" name="slug" value={edit?.slug} help="blank = from the name. Changing it adds a redirect" />
              <Field label="Group" name="grp" value={edit?.grp} help="Trades, Professional services…" />
              <Field label="Icon" name="icon" value={edit?.icon} help="an emoji or /media/… image" />
              <Field label="Sort" name="sort" value={edit?.sort ?? 0} />
              <Field
                label="Intro (markdown-free text)"
                name="intro"
                type="textarea"
                rows={5}
                value={edit?.intro}
                help="top of the sector page; blank = standard copy"
              />
              <button class="btn">{edit ? 'Save' : 'Add sector'}</button>
              {edit && !edit.n ? (
                <button class="btn danger" name="delete" value="1" style="margin-left:8px" onclick="return confirm('Delete this sector?')">
                  Delete
                </button>
              ) : null}
            </form>
          </div>
          <div class="panel" style="margin-top:18px">
            <h3 style="margin-top:0">Add many</h3>
            <form method="post" class="form" action={`/sites/${s.id}/directory/sectors/bulk`}>
              <Field
                label="One per line"
                name="lines"
                type="textarea"
                rows={8}
                mono
                help="Name | singular | group | icon"
                placeholder="Plumbers | plumber | Trades | 🔧"
              />
              <button class="btn ghost">Add sectors</button>
            </form>
          </div>
        </div>
      </div>
    </Admin>,
  )
})

directoryAdmin.post('/sites/:sid/directory/sectors', async (c) => {
  const s = await siteFor(c)
  if (!s) return c.notFound()
  const f = await c.req.parseBody()
  const id = Number(f.id) || 0
  if (f.delete && id) {
    await c.env.DB.prepare('DELETE FROM dir_sectors WHERE id = ? AND site_id = ? AND NOT EXISTS (SELECT 1 FROM dir_listings WHERE sector_id = ?)')
      .bind(id, s.id, id)
      .run()
    await bumpCache(c.env, s.id)
    return c.redirect(`/sites/${s.id}/directory/sectors?msg=Deleted`)
  }
  const name = String(f.name || '').trim()
  const slug = slugify(String(f.slug || '') || name)
  const vals = [
    name,
    String(f.singular || '').trim(),
    String(f.grp || '').trim(),
    String(f.icon || '').trim(),
    String(f.intro || '').trim(),
    Number(f.sort) || 0,
  ]
  if (id) {
    const cur = await c.env.DB.prepare('SELECT slug FROM dir_sectors WHERE id = ? AND site_id = ?').bind(id, s.id).first<{ slug: string }>()
    if (cur && cur.slug !== slug) {
      // old sector URLs keep working
      await c.env.DB.prepare('INSERT OR REPLACE INTO redirects (site_id, from_path, to_path, code) VALUES (?, ?, ?, 301)')
        .bind(s.id, `/${cur.slug}`, `/${slug}`)
        .run()
    }
    await c.env.DB.prepare('UPDATE dir_sectors SET name = ?, singular = ?, grp = ?, icon = ?, intro = ?, sort = ?, slug = ? WHERE id = ? AND site_id = ?')
      .bind(...vals, slug, id, s.id)
      .run()
  } else {
    await c.env.DB.prepare(
      'INSERT INTO dir_sectors (name, singular, grp, icon, intro, sort, slug, site_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (site_id, slug) DO NOTHING',
    )
      .bind(...vals, slug, s.id)
      .run()
  }
  await bumpCache(c.env, s.id)
  return c.redirect(`/sites/${s.id}/directory/sectors?msg=Saved`)
})

directoryAdmin.post('/sites/:sid/directory/sectors/bulk', async (c) => {
  const s = await siteFor(c)
  if (!s) return c.notFound()
  const f = await c.req.parseBody()
  const lines = String(f.lines || '')
    .split('\n')
    .map((x) => x.trim())
    .filter(Boolean)
  const stmts = lines.map((line) => {
    const [name, singular = '', grp = '', icon = ''] = line.split('|').map((x) => x.trim())
    return c.env.DB.prepare(
      'INSERT INTO dir_sectors (site_id, slug, name, singular, grp, icon) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (site_id, slug) DO NOTHING',
    ).bind(s.id, slugify(name), name, singular, grp, icon)
  })
  if (stmts.length) await c.env.DB.batch(stmts)
  await bumpCache(c.env, s.id)
  return c.redirect(`/sites/${s.id}/directory/sectors?msg=${encodeURIComponent(`${stmts.length} lines processed`)}`)
})

// ---------------------------------------------------------------- places

directoryAdmin.get('/sites/:sid/directory/places', async (c) => {
  const s = await siteFor(c)
  if (!s) return c.notFound()
  const q = (c.req.query('q') || '').trim()
  const { results } = await c.env.DB.prepare(
    `SELECT p.*, (SELECT COUNT(*) FROM dir_listings l WHERE l.place_id = p.id) n FROM dir_places p WHERE p.site_id = ? ${q ? 'AND (p.name LIKE ? OR p.county LIKE ?)' : ''}
     ORDER BY p.population DESC LIMIT 200`,
  )
    .bind(...(q ? [s.id, `%${q}%`, `%${q}%`] : [s.id]))
    .all<Place & { n: number }>()
  const total = await c.env.DB.prepare('SELECT COUNT(*) n FROM dir_places WHERE site_id = ?').bind(s.id).first<{ n: number }>()
  const edit = c.req.query('edit')
    ? await c.env.DB.prepare('SELECT * FROM dir_places WHERE id = ? AND site_id = ?')
        .bind(Number(c.req.query('edit')), s.id)
        .first<Place>()
    : null
  return page(
    <Admin title="Places" site={s} active="directory" user={c.get('user')} flash={c.req.query('msg')}>
      <h1>Places ({total?.n || 0})</h1>
      <Tabs s={s} on="places" />
      <div class="grid2" style="align-items:start">
        <div>
          <form class="filters" method="get">
            <input name="q" value={q} placeholder="Town or county" />
            <button class="btn ghost">Search</button>
          </form>
          <table class="tbl">
            <thead>
              <tr>
                <th>Place</th>
                <th>County</th>
                <th>Region</th>
                <th>Listings</th>
              </tr>
            </thead>
            <tbody>
              {results.map((p) => (
                <tr>
                  <td>
                    <a href={`?edit=${p.id}${q ? `&q=${encodeURIComponent(q)}` : ''}`}>
                      <b>{p.name}</b>
                    </a>
                    <div class="muted small">/locations/{p.slug}</div>
                  </td>
                  <td class="small">{p.county}</td>
                  <td class="small">{p.region}</td>
                  <td>{p.n}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p class="muted small">Showing the {results.length} largest matches.</p>
        </div>
        <div>
          <div class="panel">
            <h3 style="margin-top:0">{edit ? `Edit ${edit.name}` : 'Add a place'}</h3>
            <form method="post" class="form" action={`/sites/${s.id}/directory/places`}>
              <input type="hidden" name="id" value={edit ? String(edit.id) : ''} />
              <Field label="Name" name="name" value={edit?.name} required />
              <Field label="URL slug" name="slug" value={edit?.slug} help="blank = from the name" />
              <Field label="County" name="county" value={edit?.county} />
              <Field label="Region" name="region" value={edit?.region} help="North East, Scotland…" />
              <div class="grid2">
                <Field label="Latitude" name="lat" value={edit?.lat} />
                <Field label="Longitude" name="lng" value={edit?.lng} />
              </div>
              <Field label="Population" name="population" value={edit?.population} help="orders lists; bigger first" />
              <button class="btn">{edit ? 'Save' : 'Add place'}</button>
            </form>
          </div>
          <div class="panel" style="margin-top:18px">
            <h3 style="margin-top:0">Import many</h3>
            <form method="post" class="form" action={`/sites/${s.id}/directory/places/bulk`}>
              <Field
                label="CSV, one per line"
                name="lines"
                type="textarea"
                rows={8}
                mono
                help="name,county,region,lat,lng,population"
                placeholder="Guisborough,North Yorkshire,North East,54.535,-1.056,17777"
              />
              <button class="btn ghost">Import places</button>
            </form>
          </div>
        </div>
      </div>
    </Admin>,
  )
})

directoryAdmin.post('/sites/:sid/directory/places', async (c) => {
  const s = await siteFor(c)
  if (!s) return c.notFound()
  const f = await c.req.parseBody()
  const id = Number(f.id) || 0
  const name = String(f.name || '').trim()
  const slug = slugify(String(f.slug || '') || name)
  const num = (k: string) => (String(f[k] ?? '').trim() === '' ? null : Number(f[k]))
  const vals = [name, slug, String(f.county || '').trim(), String(f.region || '').trim(), num('lat'), num('lng'), Number(f.population) || 0]
  if (id) {
    const cur = await c.env.DB.prepare('SELECT slug FROM dir_places WHERE id = ? AND site_id = ?').bind(id, s.id).first<{ slug: string }>()
    if (cur && cur.slug !== slug)
      await c.env.DB.prepare('INSERT OR REPLACE INTO redirects (site_id, from_path, to_path, code) VALUES (?, ?, ?, 301)')
        .bind(s.id, `/locations/${cur.slug}`, `/locations/${slug}`)
        .run()
    await c.env.DB.prepare('UPDATE dir_places SET name = ?, slug = ?, county = ?, region = ?, lat = ?, lng = ?, population = ? WHERE id = ? AND site_id = ?')
      .bind(...vals, id, s.id)
      .run()
  } else
    await c.env.DB.prepare(
      'INSERT INTO dir_places (name, slug, county, region, lat, lng, population, site_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (site_id, slug) DO NOTHING',
    )
      .bind(...vals, s.id)
      .run()
  await bumpCache(c.env, s.id)
  return c.redirect(`/sites/${s.id}/directory/places?msg=Saved`)
})

directoryAdmin.post('/sites/:sid/directory/places/bulk', async (c) => {
  const s = await siteFor(c)
  if (!s) return c.notFound()
  const f = await c.req.parseBody()
  const lines = String(f.lines || '')
    .split('\n')
    .map((x) => x.trim())
    .filter(Boolean)
  const stmts = lines
    .map((line) => line.split(',').map((x) => x.trim()))
    .filter((p) => p[0])
    .map(([name, county = '', region = '', lat = '', lng = '', pop = '']) =>
      c.env.DB.prepare(
        'INSERT INTO dir_places (site_id, slug, name, county, region, lat, lng, population) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (site_id, slug) DO NOTHING',
      ).bind(s.id, slugify(name), name, county, region, lat ? Number(lat) : null, lng ? Number(lng) : null, Number(pop) || 0),
    )
  for (let i = 0; i < stmts.length; i += 100) await c.env.DB.batch(stmts.slice(i, i + 100))
  await bumpCache(c.env, s.id)
  return c.redirect(`/sites/${s.id}/directory/places?msg=${encodeURIComponent(`${stmts.length} places processed (existing slugs skipped)`)}`)
})

// ---------------------------------------------------------------- accounts

directoryAdmin.get('/sites/:sid/directory/owners', async (c) => {
  const s = await siteFor(c)
  if (!s) return c.notFound()
  const q = (c.req.query('q') || '').trim()
  const { results } = await c.env.DB.prepare(
    `SELECT o.*, (SELECT COUNT(*) FROM dir_listings l WHERE l.owner_id = o.id) n,
       (SELECT COALESCE(SUM(x.price), 0) FROM dir_subscriptions x JOIN dir_listings l ON l.id = x.listing_id WHERE l.owner_id = o.id AND x.status = 'active' AND x.source = 'stripe') mrr
     FROM dir_owners o WHERE o.site_id = ? ${q ? 'AND (o.email LIKE ? OR o.name LIKE ?)' : ''} ORDER BY o.created_at DESC LIMIT 300`,
  )
    .bind(...(q ? [s.id, `%${q}%`, `%${q}%`] : [s.id]))
    .all<any>()
  return page(
    <Admin title="Accounts" site={s} active="directory" user={c.get('user')}>
      <h1>Business accounts</h1>
      <Tabs s={s} on="owners" />
      <form class="filters" method="get">
        <input name="q" value={q} placeholder="Email or name" />
        <button class="btn ghost">Search</button>
      </form>
      <table class="tbl">
        <thead>
          <tr>
            <th>Account</th>
            <th>Listings</th>
            <th>£/month</th>
            <th>Joined</th>
            <th>Last login</th>
          </tr>
        </thead>
        <tbody>
          {results.map((o) => (
            <tr>
              <td>
                <a href={`/sites/${s.id}/directory?q=${encodeURIComponent(o.email)}`}>
                  <b>{o.email}</b>
                </a>
                <div class="muted small">{o.name}</div>
              </td>
              <td>{o.n}</td>
              <td>{money(o.mrr)}</td>
              <td class="small">{o.created_at.slice(0, 10)}</td>
              <td class="small">{o.last_login_at?.slice(0, 10) || 'never'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Admin>,
  )
})

// ---------------------------------------------------------------- follow-up: who to contact first

type FollowOwner = {
  id: number
  email: string
  name: string
  notes: string
  emails_off: number
  nurture_from: string | null
  created_at: string
  mrr: number
  abandoned: number
  claim_phone: string | null
  last_email: string | null
}

/** "day7 on 2026-12-18" → "Day 7 email, 2026-12-18"; "report:2026-12 on …" → "December 2026 report, …" */
function emailName(v: string) {
  const [kind, date] = v.split(' on ')
  const m = kind.match(/^report:(\d{4})-(\d{2})$/)
  const name = m
    ? `${new Date(Date.UTC(+m[1], +m[2] - 1, 1)).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' })} report`
    : kind.replace(/^day(\d+)$/, 'Day $1 email')
  return `${name}, ${date || ''}`
}

directoryAdmin.get('/sites/:sid/directory/followup', async (c) => {
  const s = await siteFor(c)
  if (!s) return c.notFound()
  const env = c.env
  const show = c.req.query('show') || 'todo'
  const { results: owners } = await env.DB.prepare(
    `SELECT o.id, o.email, o.name, o.notes, o.emails_off, o.nurture_from, o.created_at,
       (SELECT COALESCE(SUM(x.price), 0) FROM dir_subscriptions x JOIN dir_listings l ON l.id = x.listing_id WHERE l.owner_id = o.id AND x.status = 'active') mrr,
       (SELECT COUNT(*) FROM dir_subscriptions x JOIN dir_listings l ON l.id = x.listing_id WHERE l.owner_id = o.id AND x.status = 'pending' AND x.created_at < datetime('now', '-30 minutes')) abandoned,
       (SELECT cl.phone FROM dir_claims cl WHERE cl.owner_id = o.id ORDER BY cl.id DESC LIMIT 1) claim_phone,
       (SELECT e.kind || ' on ' || substr(e.sent_at, 1, 10) FROM dir_email_log e WHERE e.owner_id = o.id AND e.status = 'sent' ORDER BY e.id DESC LIMIT 1) last_email
     FROM dir_owners o WHERE o.site_id = ? AND EXISTS (SELECT 1 FROM dir_listings l WHERE l.owner_id = o.id) ORDER BY o.created_at DESC LIMIT 400`,
  )
    .bind(s.id)
    .all<FollowOwner>()
  const ids = owners.map((o) => o.id)
  const listings: any[] = []
  for (let i = 0; i < ids.length; i += 90) {
    const chunk = ids.slice(i, i + 90)
    const { results } = await env.DB.prepare(
      `SELECT l.id, l.owner_id, l.name, l.slug, l.status, l.verified, l.tagline, l.description, l.hours, l.phone, l.sector_id, l.place_id, l.paid,
         s.name sector_name, p.name place_name
       FROM dir_listings l LEFT JOIN dir_sectors s ON s.id = l.sector_id LEFT JOIN dir_places p ON p.id = l.place_id
       WHERE l.owner_id IN (${chunk.map(() => '?').join(',')})`,
    )
      .bind(...chunk)
      .all<any>()
    listings.push(...results)
  }
  const [from, to] = lastDays(30)
  const stats = await totalsFor(
    env,
    listings.map((l) => l.id),
    from,
    to,
  )
  // how many businesses pay in each sector + town (read from the small subscriptions table)
  const { results: payingRows } = await env.DB.prepare(
    `SELECT l.sector_id, l.place_id, COUNT(DISTINCT l.id) n FROM dir_subscriptions x JOIN dir_listings l ON l.id = x.listing_id
     WHERE x.site_id = ? AND x.status = 'active' GROUP BY l.sector_id, l.place_id`,
  )
    .bind(s.id)
    .all<{ sector_id: number; place_id: number; n: number }>()
  const paying = new Map(payingRows.map((r) => [`${r.sector_id}:${r.place_id}`, r.n]))

  const rows = owners.map((o) => {
    const ls = listings.filter((l) => l.owner_id === o.id)
    const t = ls.reduce(
      (a, l) => {
        const x = stats.get(l.id)
        if (x) ((a.views += x.views), (a.attempts += x.attempts))
        return a
      },
      { views: 0, attempts: 0 },
    )
    const why: string[] = []
    let score = 0
    if (o.abandoned) ((score += 50), why.push("Started checkout but didn't finish"))
    if (t.attempts) ((score += Math.min(30, t.attempts * 5)), why.push(`${t.attempts} contact attempts in 30 days`))
    if (ls.some((l) => l.tagline && l.description)) ((score += 15), why.push('Filled in their listing'))
    if (ls.some((l) => l.verified)) ((score += 10), why.push('Verified'))
    const rivals = Math.max(0, ...ls.map((l) => (paying.get(`${l.sector_id}:${l.place_id}`) || 0) - (l.paid > 0 ? 1 : 0)))
    if (rivals) ((score += 10), why.push(`${rivals} competitor${rivals === 1 ? ' pays' : 's pay'} on their page`))
    if (t.views >= 10) ((score += 5), why.push(`${t.views} views in 30 days`))
    if (!ls.some((l) => l.status === 'published')) ((score -= 40), why.push('No live listing yet'))
    if (o.mrr > 0) score = -1000
    return { o, ls, t, why, score, phone: o.claim_phone || ls.find((l) => l.phone)?.phone || '' }
  })
  const list = rows
    .filter((r) => (show === 'paying' ? r.o.mrr > 0 : show === 'all' ? true : r.o.mrr <= 0))
    .sort((a, b) => b.score - a.score || (a.o.created_at < b.o.created_at ? 1 : -1))
  const msg = c.req.query('msg')
  const flag = (on: boolean) => <b style={on ? 'color:#1d7a4c' : 'color:#a33'}>{on ? 'on' : 'off'}</b>
  return page(
    <Admin title="Follow-up" site={s} active="directory" user={c.get('user')}>
      <h1>Follow-up</h1>
      <Tabs s={s} on="followup" />
      {msg ? (
        <div class="flash" style="white-space:pre-line">
          {msg}
        </div>
      ) : null}
      <p class="muted">
        Free accounts most worth a call or a personal email, best first. Listing stats: {flag(statsReadable(env) && !!env.DIR_STATS)} · Follow-up emails:{' '}
        {flag(nurtureOn(s))} · Monthly reports: {flag(reportsOn(s))}
      </p>
      <form
        method="post"
        action={`/sites/${s.id}/directory/followup/run`}
        style="margin:0 0 14px"
        onsubmit="return confirm('Copy yesterday\'s stats and send any follow-up emails that are due today?')"
      >
        <button class="btn ghost">Run the daily job now</button> <span class="muted small">It also runs by itself every day at 09:00 UTC.</span>
      </form>
      <form class="filters" method="get">
        <select name="show" onchange="this.form.submit()">
          <option value="todo" selected={show === 'todo'}>
            Not paying yet
          </option>
          <option value="paying" selected={show === 'paying'}>
            Paying
          </option>
          <option value="all" selected={show === 'all'}>
            Everyone
          </option>
        </select>
      </form>
      <table class="tbl">
        <thead>
          <tr>
            <th>Why now</th>
            <th>Account</th>
            <th>Listings</th>
            <th>Last email</th>
            <th style="width:30%">Your notes</th>
          </tr>
        </thead>
        <tbody>
          {list.map((r) => (
            <tr>
              <td class="small">
                {r.o.mrr > 0 ? <b>Paying {money(r.o.mrr)}/month</b> : null}
                {r.why.length ? (
                  <ul style="margin:0;padding-left:16px">
                    {r.why.map((w) => (
                      <li>{w}</li>
                    ))}
                  </ul>
                ) : r.o.mrr > 0 ? null : (
                  <span class="muted">Nothing yet</span>
                )}
              </td>
              <td>
                <b>{r.o.name || r.o.email}</b>
                <div class="small">
                  <a href={`mailto:${r.o.email}`}>{r.o.email}</a>
                </div>
                {r.phone ? (
                  <div class="small">
                    <a href={`tel:${r.phone.replace(/\s+/g, '')}`}>{r.phone}</a>
                  </div>
                ) : null}
                <div class="muted small">
                  Joined {r.o.created_at.slice(0, 10)}
                  {r.o.emails_off ? ' · unsubscribed from emails' : ''}
                </div>
              </td>
              <td class="small">
                {r.ls.map((l) => (
                  <div>
                    <a href={`/sites/${s.id}/directory/listings/${l.id}`}>{l.name}</a> <span class="muted">({l.status})</span>
                    <div class="muted">
                      {l.sector_name} · {l.place_name}
                    </div>
                  </div>
                ))}
                {r.t.views || r.t.attempts ? (
                  <div style="margin-top:4px">
                    30 days: {r.t.views} views, {r.t.attempts} contact attempts
                  </div>
                ) : null}
              </td>
              <td class="small">{r.o.last_email ? emailName(r.o.last_email) : <span class="muted">none</span>}</td>
              <td>
                <form method="post" action={`/sites/${s.id}/directory/owners/${r.o.id}/notes`}>
                  <input type="hidden" name="show" value={show} />
                  <textarea name="notes" rows={2} style="width:100%;min-height:52px" placeholder="Notes from calls and emails">
                    {r.o.notes}
                  </textarea>
                  <button class="btn ghost" style="padding:4px 10px;font-size:.8rem">
                    Save
                  </button>
                </form>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {!list.length ? <p class="muted">No accounts here yet.</p> : null}
    </Admin>,
  )
})

directoryAdmin.post('/sites/:sid/directory/owners/:id/notes', async (c) => {
  const s = await siteFor(c)
  if (!s) return c.notFound()
  const f = await c.req.parseBody()
  await c.env.DB.prepare('UPDATE dir_owners SET notes = ? WHERE id = ? AND site_id = ?')
    .bind(String(f.notes || '').slice(0, 2000), Number(c.req.param('id')), s.id)
    .run()
  return c.redirect(`/sites/${s.id}/directory/followup?show=${encodeURIComponent(String(f.show || 'todo'))}&msg=${encodeURIComponent('Notes saved.')}`)
})

directoryAdmin.post('/sites/:sid/directory/followup/run', async (c) => {
  const s = await siteFor(c)
  if (!s) return c.notFound()
  // local testing only: pretend it's another day (e.g. the 2nd of a month for the monthly reports)
  const f = await c.req.parseBody()
  const now = c.env.DEV_BYPASS_AUTH === 'true' && f.now ? new Date(String(f.now)) : new Date()
  const out = await runDaily(c.env, s.id, now)
  return c.redirect(`/sites/${s.id}/directory/followup?msg=${encodeURIComponent(out.join('\n') || 'Nothing to do.')}`)
})
