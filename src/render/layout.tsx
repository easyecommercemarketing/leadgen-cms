import { raw } from 'hono/html'
import type { Child } from 'hono/jsx'
import type { Site } from '../types'
import { BASE_CSS, themeVars } from './theme'
import { DIRECTORY_CSS } from './directory-css'

/**
 * Conversion events for GA4 (only sent when settings.ga4 is set):
 * - after a server redirect, ?ev=name[,name]&ev_value=&ev_tid=&ev_items=key:price,... fires those events once,
 *   then is removed from the address bar so a refresh doesn't count twice
 * - clicks on anything with data-ev (e.g. a business's phone/email/website) send that event with its data-* details
 * - forms with data-ev send it on submit (search, begin_checkout)
 */
const GA_EVENTS_JS = `(function(){try{var u=new URL(location.href),p=u.searchParams,ev=p.get('ev');
if(ev){var v=parseFloat(p.get('ev_value')||'0')||0,tid=p.get('ev_tid')||'',it=(p.get('ev_items')||'').split(',').filter(Boolean).map(function(x){var a=x.split(':');return{item_id:a[0],item_name:a[0],price:parseFloat(a[1]||'0')||0,quantity:1}});
ev.split(',').forEach(function(e){var o={};if(e==='purchase')o={transaction_id:tid,value:v,currency:'GBP',items:it};else if(e==='sign_up'||e==='login')o={method:'email_link'};else if(e==='generate_lead')o={form:p.get('ev_form')||''};gtag('event',e,o)});
['ev','ev_value','ev_tid','ev_items','ev_form'].forEach(function(k){p.delete(k)});var q=p.toString();history.replaceState(null,'',u.pathname+(q?'?'+q:'')+u.hash)}
document.addEventListener('click',function(e){var a=e.target.closest&&e.target.closest('a[data-ev],button[data-ev]');if(!a)return;var d=a.dataset;gtag('event',d.ev,{contact_method:d.method||'',business_name:d.business||'',sector:d.sector||'',town:d.town||'',transport_type:'beacon'})},true);
document.addEventListener('submit',function(e){var f=e.target,d=f.dataset||{};if(!d.ev)return;if(d.ev==='search')gtag('event','search',{search_term:(f.q&&f.q.value)||'',town:(f.where&&f.where.value)||''});else gtag('event',d.ev,{value:parseFloat(d.value||'0')||0,currency:'GBP',transport_type:'beacon'})},true)}catch(x){}})()`

export type Seo = {
  title: string
  description?: string
  path: string
  image?: string
  noindex?: boolean
  type?: 'website' | 'article'
  published?: string | null
  jsonld?: object[]
}

function abs(site: Site, u: string) {
  if (!u) return ''
  return /^https?:\/\//.test(u) ? u : `https://${site.domain}${u.startsWith('/') ? '' : '/'}${u}`
}

const SOCIAL_LABEL: Record<string, string> = {
  facebook: 'f',
  instagram: 'ig',
  linkedin: 'in',
  x: 'X',
  twitter: 'X',
  youtube: 'yt',
  tiktok: 'tt',
}

export function Layout(props: { site: Site; seo: Seo; children: Child; bodyClass?: string }) {
  const { site, seo } = props
  const s = site.settings
  const t = site.theme
  const canonical = `https://${site.domain}${seo.path === '/' ? '/' : seo.path}`
  const ogImage = abs(site, seo.image || s.default_og_image || '')
  const nav = s.nav || []
  const ld = [
    {
      '@context': 'https://schema.org',
      '@type': 'Organization',
      name: site.name,
      url: `https://${site.domain}/`,
      ...(t.logo ? { logo: abs(site, t.logo) } : {}),
    },
    ...(seo.jsonld || []),
  ]

  return (
    <html lang="en-GB">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>{seo.title}</title>
        {seo.description ? <meta name="description" content={seo.description} /> : null}
        <link rel="canonical" href={canonical} />
        {seo.noindex ? <meta name="robots" content="noindex, follow" /> : null}
        <meta property="og:type" content={seo.type || 'website'} />
        <meta property="og:title" content={seo.title} />
        {seo.description ? <meta property="og:description" content={seo.description} /> : null}
        <meta property="og:url" content={canonical} />
        <meta property="og:site_name" content={site.name} />
        {ogImage ? <meta property="og:image" content={ogImage} /> : null}
        <meta name="twitter:card" content={ogImage ? 'summary_large_image' : 'summary'} />
        {seo.published ? <meta property="article:published_time" content={seo.published} /> : null}
        {t.favicon ? <link rel="icon" href={t.favicon} /> : null}
        {t.fonts?.google ? (
          <>
            <link rel="preconnect" href="https://fonts.googleapis.com" />
            <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin="" />
            <link rel="stylesheet" href={`https://fonts.googleapis.com/css2?${t.fonts.google}&display=swap`} />
          </>
        ) : null}
        <style>{raw(themeVars(t) + BASE_CSS + (s.directory ? DIRECTORY_CSS : ''))}</style>
        <script type="application/ld+json">{raw(JSON.stringify(ld).replace(/</g, '\\u003c'))}</script>
        {s.ga4 ? (
          <>
            <script async src={`https://www.googletagmanager.com/gtag/js?id=${s.ga4}`}></script>
            {raw(
              `<script>window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments)}gtag('js',new Date());gtag('config','${s.ga4}');</script>`,
            )}
            {raw(`<script>${GA_EVENTS_JS}</script>`)}
          </>
        ) : null}
        {s.head_html ? raw(s.head_html) : null}
      </head>
      <body class={props.bodyClass}>
        <header class="hdr">
          <div class="wrap">
            <a class="logo" href="/" aria-label={`${site.name} home`}>
              {t.logo ? <img src={t.logo} alt={t.logo_text ? '' : site.name} width={t.logo_width || 120} style={`width:${t.logo_width || 120}px`} /> : null}
              {!t.logo || t.logo_text ? <span class="logo-text">{site.name}</span> : null}
            </a>
            <input type="checkbox" id="menu" class="menu-toggle" aria-hidden="true" />
            <label for="menu" class="menu-btn" aria-label="Menu">
              ☰
            </label>
            <nav class="nav" aria-label="Main">
              {nav.map((n, i) =>
                n.children?.length ? (
                  <div class="dd">
                    <a
                      href={n.href}
                      aria-haspopup="true"
                      aria-current={n.href === seo.path || n.children.some((c) => c.href === seo.path) ? 'page' : undefined}
                    >
                      {n.label}
                      <span class="caret" aria-hidden="true">
                        ▾
                      </span>
                    </a>
                    <div class="dd-menu">
                      {n.children.map((c) => (
                        <a href={c.href} aria-current={c.href === seo.path ? 'page' : undefined}>
                          {c.label}
                        </a>
                      ))}
                    </div>
                  </div>
                ) : (
                  <a
                    href={n.href}
                    class={n.button || (i === nav.length - 1 && /audit|contact|quote/i.test(n.label)) ? 'btn' : undefined}
                    aria-current={n.href === seo.path ? 'page' : undefined}
                  >
                    {n.label}
                  </a>
                ),
              )}
            </nav>
          </div>
        </header>
        <main>{props.children}</main>
        <footer class="ftr">
          <div class="wrap">
            {s.footer?.social?.length ? (
              <div class="social">
                {s.footer.social.map((x) => (
                  <a href={x.href} target="_blank" rel="noopener" aria-label={x.label}>
                    <span style="font-weight:700;font-size:.85rem">{SOCIAL_LABEL[x.label.toLowerCase()] || x.label[0]}</span>
                  </a>
                ))}
              </div>
            ) : null}
            {s.footer?.links?.length ? (
              <div class="flinks">
                {s.footer.links.map((x) => (
                  <a href={x.href}>{x.label}</a>
                ))}
              </div>
            ) : null}
            {s.footer?.hours ? <div>{s.footer.hours}</div> : null}
            <hr />
            <div>{(s.footer?.text || `© ${site.name} {year}. All rights reserved.`).replace('{year}', String(new Date().getFullYear()))}</div>
          </div>
        </footer>
      </body>
    </html>
  )
}
