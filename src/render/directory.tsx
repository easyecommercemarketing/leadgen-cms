import { raw } from 'hono/html'
import type { Block, Env, Site } from '../types'
import {
  aOrAn,
  dirConfig,
  fillCopy,
  findListings,
  listingBySlug,
  listingPath,
  listSectors,
  money,
  nearbyPlaces,
  paragraphs,
  placeBySlug,
  placesWithListings,
  popularPlaces,
  premiumFor,
  premiumTaken,
  allPlacesWithCounts,
  bundlePrices,
  sectorCountsIn,
  COUNT_CAP,
  sectorBySlug,
  visibleContact,
  type Listing,
  type Place,
  type Sector,
} from '../lib/directory'
import { Layout, type Seo } from './layout'
import type { Ctx } from './blocks'

// Public directory pages: /sectors, /locations, /<sector>, /<sector>/<place>, /locations/<place>, /business/<slug>, /search

async function html(node: any, status = 200): Promise<Response> {
  const body = '<!doctype html>' + (await Promise.resolve(node)).toString()
  return new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8' } })
}

const abs = (site: Site, p: string) => `https://${site.domain}${p}`

function crumbsLd(site: Site, items: [string, string?][]) {
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: items.map(([name, href], i) => ({ '@type': 'ListItem', position: i + 1, name, ...(href ? { item: abs(site, href) } : {}) })),
  }
}

function Crumbs(props: { items: [string, string?][] }) {
  return (
    <nav class="crumbs" aria-label="Breadcrumb">
      {props.items.map(([name, href], i) => (
        <>
          {i ? ' › ' : ''}
          {href ? <a href={href}>{name}</a> : <span>{name}</span>}
        </>
      ))}
    </nav>
  )
}

function formatMonth(iso: string) {
  const d = new Date(iso.replace(' ', 'T') + 'Z')
  return isNaN(d.getTime()) ? '' : d.toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' })
}

/** OpenStreetMap's licence (ODbL) asks for this credit wherever its data is shown. */
function OsmCredit() {
  return (
    <p class="muted small osm-credit">
      Some business details ©{' '}
      <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">
        OpenStreetMap contributors
      </a>
      .
    </p>
  )
}

const hasOsm = (ls: Listing[]) => ls.some((l) => l.external_id?.startsWith('osm:'))

/** "1,000+" when a count hit the cap (counting every row costs a database read per row). */
const countLabel = (n: number) => (n > COUNT_CAP ? `${COUNT_CAP.toLocaleString('en-GB')}+` : n.toLocaleString('en-GB'))

/** Listing counts for a set of places across all sectors. */
async function sectorCountsInAll(env: Env, siteId: number, placeIds: number[]) {
  if (!placeIds.length) return new Map<number, number>()
  const { results } = await env.DB.prepare(
    `SELECT place_id k, COUNT(*) n FROM dir_listings WHERE site_id = ? AND status = 'published' AND place_id IN (${placeIds.map(() => '?').join(',')}) GROUP BY place_id`,
  )
    .bind(siteId, ...placeIds)
    .all<{ k: number; n: number }>()
  return new Map(results.map((r) => [r.k, r.n]))
}

/**
 * data-* attributes that make a click on a business's contact details a GA4 business_contact event,
 * and count it for the business's own stats (data-lc, see STATS_JS in the layout).
 */
function track(l: Listing, method: 'phone' | 'email' | 'website') {
  return {
    'data-ev': 'business_contact',
    'data-method': method,
    'data-business': l.name,
    'data-sector': l.sector_name || '',
    'data-town': l.place_name || '',
    'data-lc': 'contact',
    'data-lid': String(l.id),
    'data-m': method,
  }
}

const ATTEMPT_LABEL = { phone: 'Phone number', email: 'Email address', website: 'Website' } as const

/**
 * A greyed button for a contact detail a free listing doesn't show. Clicking it tells the visitor so, offers
 * businesses nearby that do show it, and counts as a contact attempt in the business's stats.
 */
function AttemptButton(props: { l: Listing; method: 'phone' | 'email' | 'website'; children: any; class?: string }) {
  const { l, method } = props
  return (
    <button
      type="button"
      class={props.class || 'chip off'}
      title={`${ATTEMPT_LABEL[method]} not available`}
      data-lc="attempt"
      data-lid={String(l.id)}
      data-m={method}
      data-name={l.name}
      data-slug={l.slug}
      data-ev="contact_attempt"
      data-method={method}
      data-business={l.name}
      data-sector={l.sector_name || ''}
      data-town={l.place_name || ''}
    >
      {props.children}
    </button>
  )
}

function initials(name: string) {
  return name
    .replace(/[^A-Za-z0-9 ]/g, '')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0].toUpperCase())
    .join('')
}

// ---------------------------------------------------------------- shared pieces

export function ListingCard(props: { site: Site; l: Listing & { page_package?: string }; featured?: boolean }) {
  const { site, l } = props
  const cfg = dirConfig(site)
  const v = visibleContact(site, l)
  const pkg = l.page_package ? cfg.premium.find((p) => p.key === l.page_package) : null
  const href = listingPath(l)
  return (
    <article class={`lcard${props.featured ? ' feat' : ''}`} data-lid={String(l.id)}>
      <a class="lc-logo" href={href} tabindex={-1} aria-hidden="true">
        {l.logo ? <img src={l.logo} alt="" loading="lazy" /> : <span>{initials(l.name)}</span>}
      </a>
      <div class="lc-body">
        {pkg ? <span class="badge">{pkg.badge || pkg.label}</span> : null}
        <h3>
          <a href={href}>{l.name}</a>
          {l.verified ? (
            <span class="vtick" title="Verified business" aria-label="Verified business">
              ✓
            </span>
          ) : null}
        </h3>
        <div class="lc-meta">
          {l.sector_name ? <a href={`/${l.sector_slug}`}>{l.sector_name}</a> : null}
          {l.sector_name && l.place_name ? ' · ' : ''}
          {l.place_name ? <a href={`/locations/${l.place_slug}`}>{l.place_name}</a> : null}
        </div>
        {l.tagline ? <p class="lc-tag">{l.tagline}</p> : null}
        <div class="lc-actions">
          {v.phone ? (
            <a class="chip" href={`tel:${v.phone.replace(/\s+/g, '')}`} rel="nofollow" {...track(l, 'phone')}>
              ☎ {v.phone}
            </a>
          ) : (
            <AttemptButton l={l} method="phone">
              ☎ Phone
            </AttemptButton>
          )}
          {v.email ? (
            <a class="chip" href={`mailto:${v.email}`} rel="nofollow" {...track(l, 'email')}>
              ✉ Email
            </a>
          ) : null}
          {v.website ? (
            <a class="chip" href={v.website} target="_blank" rel="noopener nofollow" {...track(l, 'website')}>
              ↗ Website
            </a>
          ) : null}
          <a class="chip ghost" href={href}>
            View details
          </a>
        </div>
      </div>
    </article>
  )
}

function SearchBar(props: { site: Site; q?: string; where?: string; big?: boolean; sectors?: Sector[] }) {
  return (
    <form class={`dsearch${props.big ? ' big' : ''}`} action="/search" method="get" role="search" data-ev="search">
      <label>
        <span>What</span>
        <input name="q" value={props.q || ''} placeholder="e.g. plumber, accountant, dentist" list="dir-sectors" autocomplete="off" />
      </label>
      <label>
        <span>Where</span>
        <input name="where" value={props.where || ''} placeholder="Town or city" class="place-input" autocomplete="off" />
      </label>
      <button class="btn" type="submit">
        Search
      </button>
      {props.sectors?.length ? (
        <datalist id="dir-sectors">
          {props.sectors.map((s) => (
            <option value={s.name} />
          ))}
        </datalist>
      ) : null}
    </form>
  )
}

// Suggests towns as you type (tiny, no library). Included once per page that has a place input.
const PLACE_JS = raw(
  `<script>(function(){var t;document.querySelectorAll('input.place-input').forEach(function(i){if(i.dataset.ok)return;i.dataset.ok=1;var id='pl'+Math.random().toString(36).slice(2);var d=document.createElement('datalist');d.id=id;document.body.appendChild(d);i.setAttribute('list',id);i.addEventListener('input',function(){clearTimeout(t);var v=i.value.trim();if(v.length<2)return;t=setTimeout(function(){fetch((window.DIR_BASE||'')+'/api/directory/places?q='+encodeURIComponent(v)).then(function(r){return r.json()}).then(function(a){d.innerHTML='';a.forEach(function(p){var o=document.createElement('option');o.value=p.name;o.label=p.county||'';d.appendChild(o)})}).catch(function(){})},180)})})})()</script>`,
)

function Upsell(props: { site: Site; sector?: Sector | null; place: Place; free: boolean }) {
  const cfg = dirConfig(props.site)
  const scope = props.sector ? 'sector_place' : 'place'
  const pk = cfg.premium.filter((p) => p.scope === scope)
  if (!pk.length || !props.free) return null
  const from = Math.min(...pk.map((p) => p.price))
  const q = `place=${props.place.slug}${props.sector ? `&sector=${props.sector.slug}` : ''}`
  return (
    <aside class="upsell">
      <div>
        <b>Want to be first on this page?</b>
        <p>
          Get a featured spot at the top of {props.sector ? `${props.sector.name} in ${props.place.name}` : `businesses in ${props.place.name}`} from{' '}
          {money(from)} a month.
        </p>
      </div>
      <a class="btn" href={`${cfg.account_path}/premium?${q}`} rel="nofollow">
        Get featured
      </a>
    </aside>
  )
}

function ListCta(props: { site: Site; sector?: Sector | null; place?: Place | null }) {
  const cfg = dirConfig(props.site)
  const who = props.sector ? `${aOrAn(props.sector.singular || props.sector.name)} ${props.sector.singular || props.sector.name.toLowerCase()}` : 'a business'
  return (
    <section class="cta">
      <div class="wrap">
        <h2>
          Are you {who}
          {props.place ? ` in ${props.place.name}` : ''}?
        </h2>
        <p>
          List your business on {props.site.name} for free. Add your phone number, email or website for just {money(cfg.addons[0]?.price ?? 1)} a month each.
        </p>
        <div class="btns" style="justify-content:center">
          <a class="btn lg" href={cfg.add_path}>
            Add your free listing
          </a>
        </div>
      </div>
    </section>
  )
}

function LinkCloud(props: { title: string; links: { href: string; label: string; n?: number }[] }) {
  if (!props.links.length) return null
  return (
    <div class="lcloud">
      <h2>{props.title}</h2>
      <ul class="towns">
        {props.links.map((x) => (
          <li>
            <a href={x.href}>{x.label}</a>
            {x.n ? <span class="n"> ({x.n})</span> : null}
          </li>
        ))}
      </ul>
    </div>
  )
}

function Pages(props: { base: string; page: number; total: number; per: number }) {
  const pages = Math.max(1, Math.ceil(props.total / props.per))
  if (pages <= 1) return null
  const link = (n: number) => (n === 1 ? props.base : `${props.base}?page=${n}`)
  return (
    <nav class="pager" aria-label="Pages">
      {props.page > 1 ? <a href={link(props.page - 1)}>← Previous</a> : null}
      <span class="cur">
        Page {props.page} of {pages}
      </span>
      {props.page < pages ? <a href={link(props.page + 1)}>Next →</a> : null}
    </nav>
  )
}

function itemListLd(site: Site, listings: Listing[]) {
  return {
    '@context': 'https://schema.org',
    '@type': 'ItemList',
    itemListElement: listings.map((l, i) => ({ '@type': 'ListItem', position: i + 1, url: abs(site, listingPath(l)), name: l.name })),
  }
}

// ---------------------------------------------------------------- /<sector>/<place>

async function sectorPlacePage(env: Env, site: Site, sector: Sector, place: Place, page: number) {
  const cfg = dirConfig(site)
  const premium = page === 1 ? await premiumFor(env, site, sector.id, place.id) : []
  const { listings, total } = await findListings(env, site.id, {
    sectorId: sector.id,
    placeId: place.id,
    exclude: premium.map((p) => p.id),
    limit: cfg.per_page,
    offset: (page - 1) * cfg.per_page,
  })
  if (page > 1 && !listings.length) return null
  const [near, sectors] = await Promise.all([nearbyPlaces(env, place, 24), listSectors(env, site.id, place.id)])
  // link only to nearby pages that have listings: empty ones are noindex, and crawling them wastes reads
  const nearCounts = await sectorCountsIn(
    env,
    site.id,
    sector.id,
    near.map((p) => p.id),
  )
  const nearWith = near.filter((p) => nearCounts.get(p.id))
  // nothing here yet: show the same trade in the nearest towns
  const nearbyListings: Listing[] =
    !total && !premium.length && nearWith.length
      ? (await findListings(env, site.id, { sectorId: sector.id, placeIds: nearWith.slice(0, 8).map((p) => p.id), limit: 6 })).listings
      : []
  const slots = cfg.premium.filter((p) => p.scope === 'sector_place')
  let free = false
  for (const p of slots) if ((await premiumTaken(env, site.id, p.key, sector.id, place.id)) < p.slots) free = true

  const path = `/${sector.slug}/${place.slug}`
  const intro = fillCopy(
    cfg.copy.sector_place_intro ||
      'Looking for {{a}} {{singular}} in {{place}}? Browse local {{sector_lower}} serving {{place}}{{county_suffix}}, see what each one offers and contact them directly. Every listing is free to view and there are no booking fees.',
    { sector, place },
  ).replace('{{county_suffix}}', place.county && place.county !== place.name ? ` and the surrounding ${place.county} area` : '')
  const count = total + premium.length
  const all = [...premium, ...listings]
  const seo: Seo = {
    title: `${sector.name} in ${place.name}${page > 1 ? ` – Page ${page}` : ''} | ${site.name}`,
    description: count
      ? `Find ${sector.name.toLowerCase()} in ${place.name}. Compare ${countLabel(count)} local ${count === 1 ? 'business' : 'businesses'} and contact them directly on ${site.name}.`
      : `Looking for ${sector.name.toLowerCase()} in ${place.name}? See ${sector.name.toLowerCase()} near ${place.name} and list your business free on ${site.name}.`,
    path: path + (page > 1 ? `?page=${page}` : ''),
    noindex: count === 0,
    jsonld: [crumbsLd(site, [['Home', '/'], [sector.name, `/${sector.slug}`], [place.name]]), ...(all.length ? [itemListLd(site, all)] : [])],
  }
  return html(
    <Layout site={site} seo={seo} bodyClass="dir">
      <section class="dhead">
        <div class="wrap">
          <Crumbs items={[['Home', '/'], [sector.name, `/${sector.slug}`], [place.name]]} />
          <h1>
            {sector.name} in {place.name}
          </h1>
          <p class="lead">{intro}</p>
          <SearchBar site={site} q={sector.name} where={place.name} />
        </div>
      </section>
      <section class="sec tight">
        <div class="wrap dgrid">
          <div>
            {premium.length ? (
              <div class="featured-list">
                {premium.map((l) => (
                  <ListingCard site={site} l={l} featured />
                ))}
              </div>
            ) : null}
            {count ? (
              <p class="count">
                {countLabel(count)} {count === 1 ? 'business' : 'businesses'} listed
              </p>
            ) : (
              <div class="empty">
                <h2>
                  No {sector.name.toLowerCase()} listed in {place.name} yet
                </h2>
                <p>
                  {fillCopy(cfg.copy.empty || 'Be the first {{singular}} on this page. Listing your business is free.', { sector, place })}{' '}
                  <a href={cfg.add_path}>Add your listing</a>.
                </p>
              </div>
            )}
            {listings.map((l) => (
              <ListingCard site={site} l={l} />
            ))}
            <Pages base={path} page={page} total={total} per={cfg.per_page} />
            {hasOsm([...all, ...nearbyListings]) ? <OsmCredit /> : null}
            {nearbyListings.length ? (
              <>
                <h2 style="margin-top:32px">
                  {sector.name} near {place.name}
                </h2>
                {nearbyListings.map((l) => (
                  <ListingCard site={site} l={l} />
                ))}
              </>
            ) : null}
          </div>
          <aside class="dside">
            <Upsell site={site} sector={sector} place={place} free={free} />
            <LinkCloud
              title={`${sector.name} near ${place.name}`}
              links={nearWith.slice(0, 16).map((p) => ({ href: `/${sector.slug}/${p.slug}`, label: p.name, n: nearCounts.get(p.id) }))}
            />
            <LinkCloud
              title={`More in ${place.name}`}
              links={sectors.filter((s) => s.id !== sector.id && s.n > 0).map((s) => ({ href: `/${s.slug}/${place.slug}`, label: s.name, n: s.n }))}
            />
            <p>
              <a href={`/locations/${place.slug}`}>All businesses in {place.name} →</a>
            </p>
          </aside>
        </div>
      </section>
      <ListCta site={site} sector={sector} place={place} />
      {PLACE_JS}
    </Layout>,
  )
}

// ---------------------------------------------------------------- /<sector>

async function sectorPage(env: Env, site: Site, sector: Sector, page: number) {
  const cfg = dirConfig(site)
  const { listings, total } = await findListings(env, site.id, { sectorId: sector.id, limit: cfg.per_page, offset: (page - 1) * cfg.per_page })
  if (page > 1 && !listings.length) return null
  const [withListings, sectors] = await Promise.all([placesWithListings(env, site.id, sector.id), listSectors(env, site.id)])
  const intro = sector.intro
    ? sector.intro
    : fillCopy(
        cfg.copy.sector_intro || 'Find trusted local {{sector_lower}} anywhere in the UK. Pick your town to see {{sector_lower}} near you, or search below.',
        { sector },
      )
  const path = `/${sector.slug}`
  const seo: Seo = {
    title: `${sector.name} Near You – UK Directory${page > 1 ? ` – Page ${page}` : ''} | ${site.name}`,
    description:
      `Find ${sector.name.toLowerCase()} in your town. Browse ${total ? countLabel(total) : ''} local ${sector.name.toLowerCase()} across the UK on ${site.name}.`.replace(
        '  ',
        ' ',
      ),
    path: path + (page > 1 ? `?page=${page}` : ''),
    jsonld: [crumbsLd(site, [['Home', '/'], ['Sectors', '/sectors'], [sector.name]]), ...(listings.length ? [itemListLd(site, listings)] : [])],
  }
  return html(
    <Layout site={site} seo={seo} bodyClass="dir">
      <section class="dhead">
        <div class="wrap">
          <Crumbs items={[['Home', '/'], ['Sectors', '/sectors'], [sector.name]]} />
          <h1>
            {sector.icon && !sector.icon.startsWith('/') ? <span class="ico">{sector.icon}</span> : null}
            {sector.name} in the UK
          </h1>
          <div class="lead">
            {paragraphs(intro).map((p) => (
              <p>{p}</p>
            ))}
          </div>
          <SearchBar site={site} q={sector.name} sectors={sectors} />
        </div>
      </section>
      <section class="sec tight">
        <div class="wrap">
          {withListings.length ? (
            <LinkCloud
              title={`Towns with ${sector.name.toLowerCase()} listed`}
              links={withListings.map((p) => ({ href: `/${sector.slug}/${p.slug}`, label: p.name, n: p.n }))}
            />
          ) : null}
          <p>
            <a href="/locations">See every UK town and city →</a>
          </p>
          {listings.length ? (
            <>
              <h2 style="margin-top:36px">Latest {sector.name.toLowerCase()}</h2>
              <div class="lgrid">
                {listings.map((l) => (
                  <ListingCard site={site} l={l} />
                ))}
              </div>
              <Pages base={path} page={page} total={total} per={cfg.per_page} />
              {hasOsm(listings) ? <OsmCredit /> : null}
            </>
          ) : null}
        </div>
      </section>
      <ListCta site={site} sector={sector} />
      {PLACE_JS}
    </Layout>,
  )
}

// ---------------------------------------------------------------- /locations/<place>

async function placePage(env: Env, site: Site, place: Place, page: number) {
  const cfg = dirConfig(site)
  const premium = page === 1 ? await premiumFor(env, site, null, place.id) : []
  const { listings, total } = await findListings(env, site.id, {
    placeId: place.id,
    exclude: premium.map((p) => p.id),
    limit: cfg.per_page,
    offset: (page - 1) * cfg.per_page,
  })
  if (page > 1 && !listings.length) return null
  const [sectors, near] = await Promise.all([listSectors(env, site.id, place.id), nearbyPlaces(env, place, 24)])
  const nearPlaceCounts = await sectorCountsInAll(
    env,
    site.id,
    near.map((p) => p.id),
  )
  const slots = cfg.premium.filter((p) => p.scope === 'place')
  let free = false
  for (const p of slots) if ((await premiumTaken(env, site.id, p.key, null, place.id)) < p.slots) free = true
  const count = total + premium.length
  const path = `/locations/${place.slug}`
  const intro = fillCopy(
    cfg.copy.place_intro ||
      'Find local businesses in {{place}}{{county_suffix}}: tradespeople, professional services, shops and more. Choose a sector to see who is listed near you.',
    { place },
  ).replace('{{county_suffix}}', place.county && place.county !== place.name ? `, ${place.county}` : '')
  const groups = new Map<string, (Sector & { n: number })[]>()
  for (const s of sectors.filter((x) => x.n > 0)) {
    const g = s.grp || 'Other'
    if (!groups.has(g)) groups.set(g, [])
    groups.get(g)!.push(s)
  }
  const seo: Seo = {
    title: `Businesses in ${place.name}${page > 1 ? ` – Page ${page}` : ''} | Local Directory | ${site.name}`,
    description: `Find local businesses in ${place.name}${place.county ? `, ${place.county}` : ''}. ${count ? `${countLabel(count)} listed so far.` : ''} Browse by sector and contact them directly.`,
    path: path + (page > 1 ? `?page=${page}` : ''),
    noindex: count === 0,
    jsonld: [crumbsLd(site, [['Home', '/'], ['Locations', '/locations'], [place.name]])],
  }
  return html(
    <Layout site={site} seo={seo} bodyClass="dir">
      <section class="dhead">
        <div class="wrap">
          <Crumbs items={[['Home', '/'], ['Locations', '/locations'], [place.name]]} />
          <h1>Businesses in {place.name}</h1>
          <p class="lead">{intro}</p>
          <SearchBar site={site} where={place.name} sectors={sectors} />
        </div>
      </section>
      <section class="sec tight">
        <div class="wrap">
          <h2>{groups.size ? 'Browse by sector' : `No businesses listed in ${place.name} yet`}</h2>
          {!groups.size ? (
            <p>
              Search for what you need above, or <a href="/sectors">browse every sector</a>.
            </p>
          ) : null}
          <div class="sgroups">
            {[...groups.entries()].map(([g, list]) => (
              <div>
                <h3>{g}</h3>
                <ul>
                  {list.map((s) => (
                    <li>
                      <a href={`/${s.slug}/${place.slug}`}>
                        {s.icon && !s.icon.startsWith('/') ? `${s.icon} ` : ''}
                        {s.name}
                      </a>
                      {s.n ? <span class="n"> ({s.n})</span> : null}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </div>
      </section>
      <section class="sec soft tight">
        <div class="wrap dgrid">
          <div>
            {premium.length ? (
              <div class="featured-list">
                {premium.map((l) => (
                  <ListingCard site={site} l={l} featured />
                ))}
              </div>
            ) : null}
            <h2>{count ? `Latest businesses in ${place.name}` : `No businesses listed in ${place.name} yet`}</h2>
            {listings.map((l) => (
              <ListingCard site={site} l={l} />
            ))}
            <Pages base={path} page={page} total={total} per={cfg.per_page} />
            {hasOsm([...premium, ...listings]) ? <OsmCredit /> : null}
          </div>
          <aside class="dside">
            <Upsell site={site} place={place} free={free} />
            <LinkCloud
              title={`Near ${place.name}`}
              links={near.filter((p) => nearPlaceCounts.get(p.id)).map((p) => ({ href: `/locations/${p.slug}`, label: p.name }))}
            />
          </aside>
        </div>
      </section>
      <ListCta site={site} place={place} />
      {PLACE_JS}
    </Layout>,
  )
}

// ---------------------------------------------------------------- /business/<slug>

async function businessPage(env: Env, site: Site, slug: string) {
  const l = await listingBySlug(env, site.id, slug)
  if (!l) return null
  const cfg = dirConfig(site)
  const v = visibleContact(site, l)
  const sector = l.sector_slug ? await sectorBySlug(env, site.id, l.sector_slug) : null
  const place = l.place_slug ? await placeBySlug(env, site.id, l.place_slug) : null
  const similar = sector && place ? (await findListings(env, site.id, { sectorId: sector.id, placeId: place.id, exclude: [l.id], limit: 4 })).listings : []
  const crumbs: [string, string?][] = [['Home', '/']]
  if (sector) crumbs.push([sector.name, `/${sector.slug}`])
  if (sector && place) crumbs.push([place.name, `/${sector.slug}/${place.slug}`])
  crumbs.push([l.name])
  const what = [l.sector_singular || l.sector_name, place ? `in ${place.name}` : ''].filter(Boolean).join(' ')
  const desc = l.tagline || paragraphs(l.description)[0] || `${l.name}${what ? `, ${what}` : ''}.`
  const seo: Seo = {
    title: `${l.name}${place ? ` – ${l.sector_name || 'Business'} in ${place.name}` : ''} | ${site.name}`,
    description: desc.slice(0, 158),
    path: listingPath(l),
    image: l.logo || undefined,
    jsonld: [
      crumbsLd(site, crumbs),
      {
        '@context': 'https://schema.org',
        '@type': 'LocalBusiness',
        name: l.name,
        description: l.description ? l.description.slice(0, 500) : undefined,
        url: v.website || undefined,
        telephone: v.phone || undefined,
        email: v.email || undefined,
        image: l.logo ? abs(site, l.logo) : undefined,
        address: {
          '@type': 'PostalAddress',
          streetAddress: l.address || undefined,
          addressLocality: l.place_name || undefined,
          addressRegion: l.county || undefined,
          postalCode: l.postcode || undefined,
          addressCountry: 'GB',
        },
      },
    ],
  }
  return html(
    <Layout site={site} seo={seo} bodyClass="dir">
      <section class="dhead biz">
        <div class="wrap">
          <Crumbs items={crumbs} />
          <div class="bizhead" data-lid={String(l.id)} data-lview="1">
            <div class="lc-logo big">{l.logo ? <img src={l.logo} alt={`${l.name} logo`} /> : <span>{initials(l.name)}</span>}</div>
            <div>
              <h1>
                {l.name}
                {l.verified ? (
                  <span class="vbadge" title="This business has confirmed its listing">
                    <span aria-hidden="true">✓</span> Verified
                  </span>
                ) : null}
              </h1>
              <div class="lc-meta">
                {sector ? <a href={`/${sector.slug}`}>{sector.name}</a> : null}
                {sector && place ? ' · ' : ''}
                {place ? <a href={`/locations/${place.slug}`}>{place.name}</a> : null}
                {place?.county && place.county !== place.name ? `, ${place.county}` : ''}
              </div>
              {l.tagline ? (
                <p class="lead" style="margin:.4em 0 0">
                  {l.tagline}
                </p>
              ) : null}
            </div>
          </div>
        </div>
      </section>
      <section class="sec tight">
        <div class="wrap dgrid">
          <div class="prose">
            <h2>About {l.name}</h2>
            {l.description ? (
              paragraphs(l.description).map((p) => <p>{p}</p>)
            ) : (
              <p>
                {l.name} is listed on {site.name}
                {what ? ` as ${aOrAn(what)} ${what}` : ''}.
              </p>
            )}
            {l.hours ? (
              <>
                <h3>Opening hours</h3>
                <p style="white-space:pre-line">{l.hours}</p>
              </>
            ) : null}
            {l.external_id?.startsWith('osm:') ? <OsmCredit /> : null}
          </div>
          <aside class="dside">
            <div class="contact-card">
              <h2>Contact</h2>
              <ul class="fb-contact">
                {v.phone ? (
                  <li>
                    <span>Phone</span>{' '}
                    <a href={`tel:${v.phone.replace(/\s+/g, '')}`} {...track(l, 'phone')}>
                      {v.phone}
                    </a>
                  </li>
                ) : null}
                {v.email ? (
                  <li>
                    <span>Email</span>{' '}
                    <a href={`mailto:${v.email}`} {...track(l, 'email')}>
                      {v.email}
                    </a>
                  </li>
                ) : null}
                {v.website ? (
                  <li>
                    <span>Website</span>{' '}
                    <a href={v.website} target="_blank" rel="noopener nofollow" {...track(l, 'website')}>
                      {v.website.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '')}
                    </a>
                  </li>
                ) : null}
                {l.address || l.postcode ? (
                  <li>
                    <span>Address</span> {[l.address, l.place_name, l.postcode].filter(Boolean).join(', ')}
                  </li>
                ) : null}
              </ul>
              {v.phone ? (
                <a class="btn block" href={`tel:${v.phone.replace(/\s+/g, '')}`} {...track(l, 'phone')}>
                  Call {l.name}
                </a>
              ) : v.website ? (
                <a class="btn block" href={v.website} target="_blank" rel="noopener nofollow" {...track(l, 'website')}>
                  Visit website
                </a>
              ) : null}
              {!v.phone || !v.email || !v.website ? (
                <div class="attempts">
                  {!v.phone ? (
                    <AttemptButton l={l} method="phone" class="btn ghost block off">
                      ☎ Phone number
                    </AttemptButton>
                  ) : null}
                  {!v.email ? (
                    <AttemptButton l={l} method="email" class="btn ghost block off">
                      ✉ Email address
                    </AttemptButton>
                  ) : null}
                  {!v.website ? (
                    <AttemptButton l={l} method="website" class="btn ghost block off">
                      ↗ Website
                    </AttemptButton>
                  ) : null}
                </div>
              ) : null}
            </div>
            {l.verified ? (
              <div class="verified-card">
                <div class="vbig" aria-hidden="true">
                  ✓
                </div>
                <div>
                  <b>Verified business</b>
                  <p>
                    {l.name} has confirmed this listing with {site.name}
                    {l.verified_at ? ` (since ${formatMonth(l.verified_at)})` : ''}.
                  </p>
                  <a class="small" href={cfg.account_path}>
                    Owner? Log in to manage it
                  </a>
                </div>
              </div>
            ) : (
              <div class="claim-card">
                <b>Is this your business?</b>
                <p>Claim this listing to update its details, show your phone, email and website, and get a Verified badge.</p>
                <a class="btn block" href={`${cfg.account_path}/claim/${l.slug}`} rel="nofollow">
                  Claim your business listing
                </a>
                <p class="small muted" style="margin:10px 0 0">
                  Free to claim. We check every claim before approving it. Want it removed instead? <a href="/contact">Contact us</a>.
                </p>
              </div>
            )}
          </aside>
        </div>
      </section>
      {similar.length ? (
        <section class="sec soft tight">
          <div class="wrap">
            <h2>
              More {sector!.name.toLowerCase()} in {place!.name}
            </h2>
            <div class="lgrid">
              {similar.map((x) => (
                <ListingCard site={site} l={x} />
              ))}
            </div>
            {hasOsm(similar) && !l.external_id?.startsWith('osm:') ? <OsmCredit /> : null}
            <p>
              <a href={`/${sector!.slug}/${place!.slug}`}>
                See all {sector!.name.toLowerCase()} in {place!.name} →
              </a>
            </p>
          </div>
        </section>
      ) : null}
    </Layout>,
  )
}

// ---------------------------------------------------------------- /sectors and /locations

async function sectorsIndex(env: Env, site: Site) {
  const sectors = await listSectors(env, site.id)
  const groups = new Map<string, typeof sectors>()
  for (const s of sectors) {
    const g = s.grp || 'Other'
    if (!groups.has(g)) groups.set(g, [])
    groups.get(g)!.push(s)
  }
  return html(
    <Layout
      site={site}
      seo={{
        title: `Business Sectors A–Z | ${site.name}`,
        description: `Browse every business sector on ${site.name}, from accountants to window cleaners.`,
        path: '/sectors',
        jsonld: [crumbsLd(site, [['Home', '/'], ['Sectors']])],
      }}
      bodyClass="dir"
    >
      <section class="dhead">
        <div class="wrap">
          <Crumbs items={[['Home', '/'], ['Sectors']]} />
          <h1>Browse by sector</h1>
          <p class="lead">Every type of business on {site.name}. Pick one, then choose your town.</p>
        </div>
      </section>
      <section class="sec tight">
        <div class="wrap sgroups">
          {[...groups.entries()].map(([g, list]) => (
            <div>
              <h2>{g}</h2>
              <ul>
                {list.map((s) => (
                  <li>
                    <a href={`/${s.slug}`}>
                      {s.icon && !s.icon.startsWith('/') ? `${s.icon} ` : ''}
                      {s.name}
                    </a>
                    {s.n ? <span class="n"> ({s.n})</span> : null}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </section>
      <ListCta site={site} />
    </Layout>,
  )
}

async function locationsIndex(env: Env, site: Site) {
  const results = await allPlacesWithCounts(env, site.id)
  const regions = new Map<string, typeof results>()
  for (const p of results) {
    const r = p.region || 'Other'
    if (!regions.has(r)) regions.set(r, [])
    regions.get(r)!.push(p)
  }
  return html(
    <Layout
      site={site}
      seo={{
        title: `UK Towns and Cities | Local Business Directory | ${site.name}`,
        description: `Find local businesses in every UK town and city on ${site.name}.`,
        path: '/locations',
        jsonld: [crumbsLd(site, [['Home', '/'], ['Locations']])],
      }}
      bodyClass="dir"
    >
      <section class="dhead">
        <div class="wrap">
          <Crumbs items={[['Home', '/'], ['Locations']]} />
          <h1>Find businesses near you</h1>
          <p class="lead">Every UK town and city on {site.name}, by region.</p>
          <SearchBar site={site} />
        </div>
      </section>
      <section class="sec tight">
        <div class="wrap">
          <nav class="catbar" aria-label="Regions">
            {[...regions.keys()].map((r) => (
              <a class="tag" href={`#${r.toLowerCase().replace(/[^a-z]+/g, '-')}`}>
                {r}
              </a>
            ))}
          </nav>
          {[...regions.entries()].map(([r, list]) => (
            <div class="lcloud" id={r.toLowerCase().replace(/[^a-z]+/g, '-')}>
              <h2>{r}</h2>
              <ul class="towns">
                {list.map((p) => (
                  <li>
                    <a href={`/locations/${p.slug}`}>{p.name}</a>
                    {p.n ? <span class="n"> ({p.n})</span> : null}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </section>
      {PLACE_JS}
    </Layout>,
  )
}

// ---------------------------------------------------------------- /search (not cached)

export async function renderSearch(env: Env, site: Site, url: URL, base = ''): Promise<Response> {
  const q = (url.searchParams.get('q') || '').trim().slice(0, 80)
  const where = (url.searchParams.get('where') || '').trim().slice(0, 80)
  const page = Math.max(1, parseInt(url.searchParams.get('page') || '1', 10) || 1)
  const cfg = dirConfig(site)
  const norm = (s: string) =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9 ]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
  const nq = norm(q)
  const nw = norm(where)

  let sector: Sector | null = null
  if (nq) {
    const { results } = await env.DB.prepare('SELECT * FROM dir_sectors WHERE site_id = ?').bind(site.id).all<Sector>()
    const forms = (s: Sector) => [s.name, s.singular, s.slug.replace(/-/g, ' ')].map(norm).flatMap((x) => [x, x.replace(/s$/, ''), x.replace(/ies$/, 'y')])
    sector = results.find((s) => forms(s).includes(nq) || forms(s).includes(nq.replace(/s$/, ''))) || null
  }
  let place: Place | null = null
  if (nw) {
    place =
      (await env.DB.prepare('SELECT * FROM dir_places WHERE site_id = ? AND lower(name) = ? ORDER BY population DESC LIMIT 1')
        .bind(site.id, nw)
        .first<Place>()) ||
      (await env.DB.prepare('SELECT * FROM dir_places WHERE site_id = ? AND lower(name) LIKE ? ORDER BY population DESC LIMIT 1')
        .bind(site.id, `${nw}%`)
        .first<Place>())
  }
  // an exact sector and/or town goes straight to its page
  if (sector && place) return Response.redirect(new URL(`${base}/${sector.slug}/${place.slug}`, url).toString(), 302)
  if (sector && !nw) return Response.redirect(new URL(`${base}/${sector.slug}`, url).toString(), 302)
  if (place && !nq) return Response.redirect(new URL(`${base}/locations/${place.slug}`, url).toString(), 302)

  const { listings, total } =
    nq || place
      ? await findListings(env, site.id, { q: nq ? q : undefined, placeId: place?.id, limit: cfg.per_page, offset: (page - 1) * cfg.per_page })
      : { listings: [], total: 0 }
  const title = [q && `“${q}”`, place ? `in ${place.name}` : where ? `in “${where}”` : ''].filter(Boolean).join(' ')
  const sp = new URLSearchParams({ ...(q ? { q } : {}), ...(where ? { where } : {}) })
  const res = await html(
    <Layout site={site} seo={{ title: `Search ${title} | ${site.name}`, path: '/search', noindex: true }} bodyClass="dir">
      <section class="dhead">
        <div class="wrap">
          <h1>{title ? `Results for ${title}` : 'Search the directory'}</h1>
          <SearchBar site={site} q={q} where={where} />
          {where && !place ? <p class="muted">We couldn't find a town called “{where}”. Try a nearby town or city.</p> : null}
        </div>
      </section>
      <section class="sec tight">
        <div class="wrap">
          {listings.length ? (
            <>
              <p class="count">
                {countLabel(total)} {total === 1 ? 'result' : 'results'}
              </p>
              {listings.map((l) => (
                <ListingCard site={site} l={l} />
              ))}
              <Pages base={`/search?${sp}`.replace(/\?$/, '')} page={page} total={total} per={cfg.per_page} />
              {hasOsm(listings) ? <OsmCredit /> : null}
            </>
          ) : title ? (
            <div class="empty">
              <h2>No matches yet</h2>
              {!place && q ? <p>Searching for part of a business name? Add a town to search every word of the names there.</p> : null}
              <p>
                Try a broader search, or <a href="/sectors">browse every sector</a>.
              </p>
            </div>
          ) : null}
        </div>
      </section>
      {PLACE_JS}
    </Layout>,
  )
  res.headers.set('cache-control', 'no-store')
  return res
}

// ---------------------------------------------------------------- router

/** Old WordPress / Listify URLs and their new homes. */
function wpRedirect(path: string): string | null {
  let m: RegExpMatchArray | null
  if ((m = path.match(/^\/listing-category\/([a-z0-9-]+)(?:\/page\/\d+)?$/))) return `/${m[1]}`
  if ((m = path.match(/^\/listing-region\/([a-z0-9-]+)$/))) return `/locations/${m[1]}`
  if ((m = path.match(/^\/listing\/([a-z0-9-]+)$/))) return `/business/${m[1]}`
  if ((m = path.match(/^\/(?:blog\/)?page\/(\d+)$/))) return `/blog?page=${m[1]}`
  if ((m = path.match(/^\/category\/([a-z0-9-]+)(?:\/page\/(\d+))?$/))) return `/blog/category/${m[1]}${m[2] ? `?page=${m[2]}` : ''}`
  if ((m = path.match(/^\/tag\/[a-z0-9-]+/))) return '/blog'
  if ((m = path.match(/^\/author\/[a-z0-9-]+/))) return '/blog'
  if ((m = path.match(/^\/\d{4}(?:\/\d{2}){0,2}$/))) return '/blog'
  if (/^\/(my-?account)(\/.*)?$/.test(path)) return '/account'
  if (/^\/wp-(login\.php|admin)/.test(path)) return '/account'
  if (path === '/feed' || path === '/comments/feed') return '/rss.xml'
  return null
}

/** Directory pages for a path, or null when the path isn't one. Called after normal content is looked up. */
export async function renderDirectoryPath(env: Env, site: Site, path: string, page: number, base = ''): Promise<Response | null> {
  const parts = path.split('/').filter(Boolean)
  if (path === '/sectors') return sectorsIndex(env, site)
  if (path === '/locations') return locationsIndex(env, site)
  if (parts[0] === 'locations' && parts.length === 2) {
    const place = await placeBySlug(env, site.id, parts[1])
    return place ? placePage(env, site, place, page) : null
  }
  if (parts[0] === 'business' && parts.length === 2) return businessPage(env, site, parts[1])
  if (parts.length === 1 || parts.length === 2) {
    const sector = await sectorBySlug(env, site.id, parts[0])
    if (sector) {
      if (parts.length === 1) return sectorPage(env, site, sector, page)
      const place = await placeBySlug(env, site.id, parts[1])
      if (place) return sectorPlacePage(env, site, sector, place, page)
      return null
    }
  }
  if (site.settings.directory?.wp_redirects !== false) {
    const to = wpRedirect(path)
    if (to) return new Response(null, { status: 301, headers: { location: base + to } })
  }
  return null
}

/** Extra sitemap URLs: sectors, towns and sector+town pages with listings, and every business. */
// Sitemaps for directory sites are split: Google takes at most 50,000 URLs per file.
export const SITEMAP_CHUNK = 40000

const COMBOS_SQL = `SELECT DISTINCT s.slug sector, p.slug place FROM dir_listings l JOIN dir_sectors s ON s.id = l.sector_id JOIN dir_places p ON p.id = l.place_id
   WHERE l.site_id = ?1 AND l.status = 'published'
   UNION SELECT s.slug, p.slug FROM dir_subscriptions x JOIN dir_sectors s ON s.id = x.sector_id JOIN dir_places p ON p.id = x.place_id
   WHERE x.site_id = ?1 AND x.kind = 'premium' AND x.status = 'active'`

/** How many sector+town pages and business pages the sitemap has. */
export async function directorySitemapCounts(env: Env, site: Site) {
  const [combos, biz] = await env.DB.batch([
    env.DB.prepare(`SELECT COUNT(*) n FROM (${COMBOS_SQL})`).bind(site.id),
    env.DB.prepare(`SELECT COUNT(*) n FROM dir_listings WHERE site_id = ? AND status = 'published'`).bind(site.id),
  ])
  return { combos: (combos.results[0] as { n: number }).n, businesses: (biz.results[0] as { n: number }).n }
}

/** Sector and town hub pages (sitemap-pages.xml). */
export async function directorySitemapHubs(env: Env, site: Site) {
  const [sectors, places] = await env.DB.batch([
    env.DB.prepare('SELECT slug FROM dir_sectors WHERE site_id = ? ORDER BY sort, name').bind(site.id),
    env.DB.prepare(
      `SELECT DISTINCT p.slug FROM dir_places p JOIN dir_listings l ON l.place_id = p.id AND l.status = 'published' WHERE p.site_id = ? ORDER BY p.slug`,
    ).bind(site.id),
  ])
  return [
    { loc: '/sectors', lastmod: '' },
    { loc: '/locations', lastmod: '' },
    ...(sectors.results as { slug: string }[]).map((s) => ({ loc: `/${s.slug}`, lastmod: '' })),
    ...(places.results as { slug: string }[]).map((p) => ({ loc: `/locations/${p.slug}`, lastmod: '' })),
  ]
}

/** One file's worth (page n, from 1) of sector+town pages or business pages. */
export async function directorySitemapPart(env: Env, site: Site, kind: 'areas' | 'businesses', n: number) {
  const off = (n - 1) * SITEMAP_CHUNK
  if (kind === 'areas') {
    const { results } = await env.DB.prepare(`${COMBOS_SQL} ORDER BY 1, 2 LIMIT ?2 OFFSET ?3`)
      .bind(site.id, SITEMAP_CHUNK, off)
      .all<{ sector: string; place: string }>()
    return results.map((c) => ({ loc: `/${c.sector}/${c.place}`, lastmod: '' }))
  }
  const { results } = await env.DB.prepare(`SELECT slug, updated_at FROM dir_listings WHERE site_id = ? AND status = 'published' ORDER BY id LIMIT ? OFFSET ?`)
    .bind(site.id, SITEMAP_CHUNK, off)
    .all<{ slug: string; updated_at: string }>()
  return results.map((b) => ({ loc: `/business/${b.slug}`, lastmod: b.updated_at }))
}

// ---------------------------------------------------------------- blocks for normal pages

/** Loads what a directory_* block needs before rendering. */
export async function prefetchDirectoryBlock(ctx: Ctx, b: Block) {
  const { env, site } = ctx
  if (!site.settings.directory) return
  if (b.type === 'directory_search' || b.type === 'directory_sectors' || b.type === 'directory_signup') b._sectors = await listSectors(env, site.id)
  if (b.type === 'directory_places') {
    const all = await popularPlaces(env, site.id, (b.count || 24) * 3)
    b._places = all.filter((p) => b.include_boroughs || p.region !== 'London' || p.name === 'London').slice(0, b.count || 24)
  }
  if (b.type === 'directory_latest') {
    const { results } = await env.DB.prepare(
      `SELECT l.*, s.name sector_name, s.slug sector_slug, p.name place_name, p.slug place_slug,
         (SELECT group_concat(DISTINCT x.kind) FROM dir_subscriptions x WHERE x.listing_id = l.id AND x.status = 'active' AND x.kind != 'premium') addons,
         (SELECT group_concat(DISTINCT x.package) FROM dir_subscriptions x WHERE x.listing_id = l.id AND x.status = 'active' AND x.kind = 'premium') premium
       FROM dir_listings l LEFT JOIN dir_sectors s ON s.id = l.sector_id LEFT JOIN dir_places p ON p.id = l.place_id
       WHERE l.site_id = ? AND l.status = 'published' ORDER BY l.created_at DESC LIMIT ?`,
    )
      .bind(site.id, b.count || 6)
      .all<Listing>()
    b._listings = results
  }
  if (b.type === 'directory_stats') {
    const r = await env.DB.prepare(
      `SELECT (SELECT COUNT(*) FROM dir_listings WHERE site_id = ? AND status = 'published') listings,
              (SELECT COUNT(*) FROM dir_sectors WHERE site_id = ?) sectors, (SELECT COUNT(*) FROM dir_places WHERE site_id = ?) places`,
    )
      .bind(site.id, site.id, site.id)
      .first<{ listings: number; sectors: number; places: number }>()
    b._stats = r
  }
}

function sectionHead(b: Block, h1: boolean) {
  if (!b.heading && !b.intro) return null
  return (
    <div class="center" style="margin-bottom:28px">
      {b.eyebrow ? <div class="eyebrow">{b.eyebrow}</div> : null}
      {b.heading ? h1 ? <h1>{b.heading}</h1> : <h2>{b.heading}</h2> : null}
      {b.intro ? <p class="lead">{b.intro}</p> : null}
    </div>
  )
}

export function DirectoryBlock(props: { ctx: Ctx; b: Block }) {
  const { ctx, b } = props
  const site = ctx.site
  if (!site.settings.directory) return null
  const cfg = dirConfig(site)
  switch (b.type) {
    case 'directory_search':
      // the homepage hero: big heading, search, popular sector shortcuts
      return (
        <section class="dhero">
          <div class="wrap">
            {b.eyebrow ? <div class="eyebrow">{b.eyebrow}</div> : null}
            {b._h1 ? <h1>{b.heading}</h1> : <h2>{b.heading}</h2>}
            {b.text ? <p class="lead">{b.text}</p> : null}
            <SearchBar site={site} big sectors={b._sectors} />
            {b.popular?.length ? (
              <div class="popular">
                <span>Popular:</span>
                {(b.popular as string[]).map((slug) => {
                  const s = (b._sectors as Sector[]).find((x) => x.slug === slug)
                  return s ? <a href={`/${s.slug}`}>{s.name}</a> : null
                })}
              </div>
            ) : null}
          </div>
          {PLACE_JS}
        </section>
      )
    case 'directory_sectors': {
      const list = (b._sectors as (Sector & { n: number })[]).filter((s) => !b.only || (b.only as string[]).includes(s.slug)).slice(0, b.count || 999)
      return (
        <section class={`sec${b.bg ? ` ${b.bg}` : ''}`}>
          <div class="wrap">
            {sectionHead(b, !!b._h1)}
            <div class="stiles">
              {list.map((s) => (
                <a class="stile" href={`/${s.slug}`}>
                  <span class="ico">{s.icon && !s.icon.startsWith('/') ? s.icon : s.icon ? <img src={s.icon} alt="" /> : '•'}</span>
                  <b>{s.name}</b>
                  {s.n ? <small>{s.n} listed</small> : null}
                </a>
              ))}
            </div>
            <div class="center" style="margin-top:26px">
              <a class="btn ghost" href="/sectors">
                {b.button_label || 'See all sectors'}
              </a>
            </div>
          </div>
        </section>
      )
    }
    case 'directory_places':
      return (
        <section class={`sec${b.bg ? ` ${b.bg}` : ''}`}>
          <div class="wrap">
            {sectionHead(b, !!b._h1)}
            <ul class="towns">
              {(b._places as Place[]).map((p) => (
                <li>
                  <a href={`/locations/${p.slug}`}>{p.name}</a>
                </li>
              ))}
            </ul>
            <div class="center" style="margin-top:26px">
              <a class="btn ghost" href="/locations">
                {b.button_label || 'All towns and cities'}
              </a>
            </div>
          </div>
        </section>
      )
    case 'directory_latest':
      if (!(b._listings as Listing[]).length) return null
      return (
        <section class={`sec${b.bg ? ` ${b.bg}` : ''}`}>
          <div class="wrap">
            {sectionHead(b, !!b._h1)}
            <div class="lgrid">
              {(b._listings as Listing[]).map((l) => (
                <ListingCard site={site} l={l} />
              ))}
            </div>
            {hasOsm(b._listings as Listing[]) ? <OsmCredit /> : null}
          </div>
        </section>
      )
    case 'directory_stats': {
      const s = b._stats || { listings: 0, sectors: 0, places: 0 }
      return (
        <section class="dstats">
          <div class="wrap">
            <div>
              <b>{Number(s.places).toLocaleString('en-GB')}</b>
              <span>UK towns and cities</span>
            </div>
            <div>
              <b>{Number(s.sectors).toLocaleString('en-GB')}</b>
              <span>business sectors</span>
            </div>
            <div>
              <b>£0</b>
              <span>to list your business</span>
            </div>
          </div>
        </section>
      )
    }
    case 'directory_pricing':
      return (
        <section class={`sec${b.bg ? ` ${b.bg}` : ''}`} id={b.anchor || 'pricing'}>
          <div class="wrap">
            {sectionHead(b, !!b._h1)}
            <div class="plans two">
              <div class="plan">
                <h3>Free listing</h3>
                <div class="price">
                  £0<small> forever</small>
                </div>
                <ul>
                  <li>Your business name, sector and town</li>
                  <li>Description, address and opening hours</li>
                  <li>Your logo</li>
                  <li>Shown on your sector and town pages</li>
                </ul>
                <a class="btn ghost block" href={cfg.add_path}>
                  List free
                </a>
              </div>
              <div class="plan">
                <h3>Contact details</h3>
                <div class="price">
                  {money(cfg.addons[0]?.price ?? 1)}
                  <small> /month each</small>
                </div>
                <ul>
                  {cfg.addons.map((a) => (
                    <li>
                      <b>{a.label}</b>
                      {a.description ? `: ${a.description.charAt(0).toLowerCase()}${a.description.slice(1)}` : ''}
                      {cfg.addons.some((x) => x.price !== a.price) ? ` (${money(a.price)}/month)` : ''}
                    </li>
                  ))}
                  <li>Switch each one on or off whenever you like</li>
                </ul>
                <a class="btn block" href={cfg.add_path}>
                  Get started
                </a>
              </div>
            </div>
            {cfg.premium.length ? (
              <>
                <div class="center" style="margin:44px 0 22px">
                  <h3 style="font-size:1.45rem;margin-bottom:.3em">{b.premium_heading || 'Featured spots: be first on the page'}</h3>
                  <p class="muted" style="margin:0">
                    {b.premium_intro || 'Limited spots on each page, so your business stands out above the free listings.'}
                  </p>
                </div>
                <div class={`plans${cfg.premium.length === 3 ? ' three' : ''}`}>
                  {cfg.premium.map((p) => (
                    <div class="plan hi">
                      <h3>{p.label}</h3>
                      <div class="price">
                        {money(p.price)}
                        <small> /month per page</small>
                      </div>
                      <ul>
                        {(p.perks || []).map((x) => (
                          <li>{x}</li>
                        ))}
                        <li>{p.slots === 1 ? 'Only one business per page' : `Limited to ${p.slots} businesses per page`}</li>
                      </ul>
                      <a class="btn block" href={`${cfg.account_path}/premium?package=${p.key}`} rel="nofollow">
                        Choose a page
                      </a>
                    </div>
                  ))}
                </div>
              </>
            ) : null}
            {b.note ? (
              <p class="muted center small" style="margin-top:18px">
                {b.note}
              </p>
            ) : null}
          </div>
        </section>
      )
    case 'directory_signup':
      return <SignupForm ctx={ctx} b={b} />
    default:
      return null
  }
}

function SignupForm(props: { ctx: Ctx; b: Block }) {
  const { ctx, b } = props
  const site = ctx.site
  const cfg = dirConfig(site)
  const sectors = b._sectors as Sector[]
  const groups = new Map<string, Sector[]>()
  for (const s of sectors) {
    const g = s.grp || 'Other'
    if (!groups.has(g)) groups.set(g, [])
    groups.get(g)!.push(s)
  }
  const ts = site.settings.turnstile_sitekey
  return (
    <section class="sec" id="add">
      <div class="wrap">
        <div class="split" style="align-items:start">
          <div>
            {b._h1 ? <h1>{b.heading || 'Add your business'}</h1> : <h2>{b.heading || 'Add your business'}</h2>}
            {b.text ? <p class="lead">{b.text}</p> : null}
            <ul class="ticks">
              <li>Free listing on your sector and town pages</li>
              <li>Add your phone, email or website for {money(cfg.addons[0]?.price ?? 1)} a month each</li>
              <li>No contract: switch extras on and off whenever you like</li>
              <li>Manage everything yourself from your account</li>
            </ul>
            <p class="muted small">
              Already listed? <a href={cfg.account_path}>Log in to your account</a>.
            </p>
          </div>
          <div class="formbox">
            <form class="form" method="post" action="/api/directory/signup">
              <div class="full form-err" hidden></div>
              {raw(
                `<script>(function(){var e=new URLSearchParams(location.search).get('error');if(!e)return;var d=document.currentScript.parentNode.querySelector('.form-err');d.hidden=false;d.textContent=decodeURIComponent(e);d.scrollIntoView({block:'center'})})()</script>`,
              )}
              <div class="hp" aria-hidden="true">
                <label>
                  Leave this empty <input type="text" name="_hp" tabindex={-1} autocomplete="off" />
                </label>
              </div>
              <h3 class="full">Your business</h3>
              <div class="full">
                <label for="d-name">
                  Business name<span class="req"> *</span>
                </label>
                <input id="d-name" name="name" required maxlength={120} />
              </div>
              <div>
                <label for="d-sector">
                  Sector<span class="req"> *</span>
                </label>
                <select id="d-sector" name="sector" required>
                  <option value="">Choose…</option>
                  {[...groups.entries()].map(([g, list]) => (
                    <optgroup label={g}>
                      {list.map((s) => (
                        <option value={s.slug}>{s.name}</option>
                      ))}
                    </optgroup>
                  ))}
                </select>
              </div>
              <div>
                <label for="d-place">
                  Town or city<span class="req"> *</span>
                </label>
                <input id="d-place" name="place" class="place-input" required autocomplete="off" placeholder="Start typing…" />
              </div>
              <div class="full">
                <label for="d-tagline">One-line summary</label>
                <input id="d-tagline" name="tagline" maxlength={140} placeholder="e.g. Friendly family-run plumbers, no call-out fee" />
              </div>
              <div class="full">
                <label for="d-desc">About your business</label>
                <textarea id="d-desc" name="description" maxlength={3000} placeholder="What you do, the areas you cover, why customers choose you"></textarea>
              </div>
              <div>
                <label for="d-address">Street address</label>
                <input id="d-address" name="address" maxlength={160} />
              </div>
              <div>
                <label for="d-postcode">Postcode</label>
                <input id="d-postcode" name="postcode" maxlength={10} />
              </div>
              <h3 class="full" style="margin-top:8px">
                Contact details{' '}
                <span class="muted small" style="font-weight:400">
                  shown when you switch on the add-on{bundlePrices(site) ? ` · all three for ${money(cfg.bundle_price)}/month` : ''}
                </span>
              </h3>
              {cfg.addons.map((a) => (
                <div class="addon full">
                  <label class="chk">
                    <input type="checkbox" name="addons" value={a.key} /> <b>{a.label}</b> <span class="price-tag">{money(a.price)}/month</span>
                  </label>
                  <input
                    name={a.key}
                    type={a.key === 'email' ? 'email' : a.key === 'phone' ? 'tel' : a.key === 'website' ? 'url' : 'text'}
                    placeholder={
                      a.key === 'website' ? 'https://' : a.key === 'phone' ? '01234 567890' : a.key === 'email' ? 'enquiries@yourbusiness.co.uk' : ''
                    }
                    maxlength={200}
                  />
                </div>
              ))}
              <h3 class="full" style="margin-top:8px">
                Your login
              </h3>
              <div>
                <label for="d-owner">
                  Your name<span class="req"> *</span>
                </label>
                <input id="d-owner" name="owner_name" required maxlength={80} autocomplete="name" />
              </div>
              <div>
                <label for="d-email">
                  Your email<span class="req"> *</span>
                </label>
                <input id="d-email" name="owner_email" type="email" required maxlength={200} autocomplete="email" />
              </div>
              <label class="chk full">
                <input type="checkbox" name="terms" value="yes" required />
                <span>
                  I agree to the <a href={b.terms_path || '/terms'}>terms</a> and confirm I can list this business.
                </span>
              </label>
              {ts ? (
                <div class="full">
                  <div class="cf-turnstile" data-sitekey={ts}></div>
                  <script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>
                </div>
              ) : null}
              <div class="full">
                <div class="total" hidden>
                  Monthly total: <b></b>
                  {cfg.trial_days ? (
                    <span class="small muted"> · {cfg.trial_days === 30 ? 'first month' : `first ${cfg.trial_days} days`} free for new customers</span>
                  ) : null}
                </div>
                <button class="btn lg block" type="submit">
                  Add my free listing
                </button>
              </div>
            </form>
            {raw(
              `<script>(function(){var f=document.currentScript.previousElementSibling,p=${JSON.stringify(Object.fromEntries(cfg.addons.map((a) => [a.key, a.price])))},bp=${bundlePrices(site) ? cfg.bundle_price : 0};function u(){var t=0,n=0;f.querySelectorAll('[name=addons]:checked').forEach(function(c){t+=p[c.value]||0;n++;var i=f.querySelector('[name='+c.value+']');if(i)i.required=true});f.querySelectorAll('[name=addons]:not(:checked)').forEach(function(c){var i=f.querySelector('[name='+c.value+']');if(i)i.required=false});if(bp&&n===3)t=bp;var b=f.querySelector('button[type=submit]'),d=f.querySelector('.total');d.hidden=!t;d.querySelector('b').textContent='£'+(t%1?t.toFixed(2):t);b.textContent=t?'Continue to payment':'Add my free listing';if(t){f.dataset.ev='begin_checkout';f.dataset.value=t}else{delete f.dataset.ev}}f.addEventListener('change',u);u()})()</script>`,
            )}
          </div>
        </div>
      </div>
      {PLACE_JS}
    </section>
  )
}
