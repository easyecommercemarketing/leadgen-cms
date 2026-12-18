# LeadGen CMS

One Cloudflare Worker that serves any number of websites from a single D1 database, with a built-in CMS and lead dashboard. The first site on it is **easyecommercemarketing.com**, migrated from GoHighLevel. The lead generation network will run on the same install.

- **Multi-site.** The incoming domain picks the site. A new site is a row in the database plus a custom domain on the Worker.
- **Pages from blocks.** Pages are built from reusable blocks (hero, services, testimonials, FAQ, forms…) with one shared stylesheet, re-skinned per site through theme colours and fonts.
- **Location pages at scale.** One `location_template` section lays out every town page. Each town only stores its name, image and local copy.
- **Visual editor for blog posts** (TinyMCE open-source edition, bundled in `public/_admin/tinymce`, no API key): headings, lists, links, tables, image upload or pick from Media, YouTube embeds, clean paste from Google Docs/Word, word count, draft recovery and Ctrl+S to save. Posts written in markdown switch to HTML the first time they're saved in it.
- **Blog** with categories, pagination, related posts, RSS, sitemap, and Article, Breadcrumb and FAQ structured data.
- **Lead capture.** Forms save to D1, with a honeypot, optional Turnstile spam check and optional email alerts. The lead dashboard has filters, statuses, buyer and price fields for sold leads, and CSV export.
- **Selling leads by location.** Each site has a **Buyers** tab. Give a business the location pages they pay for and their leads are emailed straight to them and marked sold. Their details and their own contact form can appear on those pages (see below).
- **Fast and cheap.** Pages are cached at Cloudflare's edge, and publishing anything clears that site's cache instantly. Images are served from R2.
- **Admin** sits behind Cloudflare Access, so there are no passwords to manage.

## What it costs

| | Free plan | If you outgrow it |
|---|---|---|
| Workers | 100,000 requests/day | $5/month for 10M requests |
| D1 | 5 GB, 5M row reads/day | included in the $5 plan |
| R2 | 10 GB storage, free egress | $0.015/GB-month |
| Cloudflare Access | free up to 50 users | |

Cached pages still count as Worker requests, but each one is cheap. EEM's 108 MB of images fits comfortably in R2's free tier.

---

## Project layout

```
src/index.tsx          entry: picks the site by hostname, routes admin vs public
src/render/            public site: layout, blocks, page views, ROI calculator, theme CSS
src/admin/             CMS admin, import API, block reference
src/api/lead.ts        form handler
src/lib/               D1 queries, edge cache, Cloudflare Access check, markdown
migrations/            D1 schema
public/_admin/         admin CSS and JS (served as static assets)
scripts/import.mjs     pushes a site's import data into any CMS install (local or live)
scripts/build_eem.py   one-off: converts the GHL crawl export into import data
scripts/verify_urls.py checks every old URL against a CMS host
```

## Run it locally

```bash
npm install
npx wrangler d1 migrations apply leadgen-cms --local
printf 'DEV_BYPASS_AUTH=true\nADMIN_HOST=localhost\n' > .dev.vars
npx wrangler dev
```

- Admin: http://localhost:8787
- Site: http://127.0.0.1:8787 (EEM lists `127.0.0.1` as an alias)

To load EEM locally (the import data is not in git because it's 108 MB of images; it's in the `eem-import-data.zip` download):

```bash
unzip eem-import-data.zip -d import-data/
node scripts/import.mjs import-data/eem --api http://localhost:8787
```

---

## Deploy

### 1. Create the Cloudflare resources

```bash
npx wrangler login
npx wrangler d1 create leadgen-cms           # copy the database_id into wrangler.jsonc
npx wrangler r2 bucket create leadgen-cms-media
npx wrangler d1 migrations apply leadgen-cms --remote
npx wrangler deploy
```

### 2. Put easyecommercemarketing.com on Cloudflare DNS

If the domain isn't in your Cloudflare account yet, add it (Websites → Add a site) and switch the nameservers at your registrar. **Before you switch, check that Cloudflare copied your MX, SPF, DKIM and DMARC records**, otherwise email to help@ will break. GHL keeps serving the site until step 6.

### 3. Admin domain + Cloudflare Access

1. Workers & Pages → leadgen-cms → Settings → Domains & Routes → add the custom domain `cms.easyecommercemarketing.com`.
2. Zero Trust → Access → Applications → Add → Self-hosted:
   - Domain: `cms.easyecommercemarketing.com`
   - Policy: Allow, emails = your address(es)
   - Copy the **Application Audience (AUD) tag**.
3. In `wrangler.jsonc` set `ACCESS_TEAM_DOMAIN` (e.g. `yourteam.cloudflareaccess.com`) and `ACCESS_AUD`, then `npx wrangler deploy` again.
4. For the import script: Zero Trust → Access → Service Auth → create a **service token**, and add a second policy to the app with Action **Service Auth** that includes that token.

### 4. Import EEM

```bash
export CF_ACCESS_CLIENT_ID=...  CF_ACCESS_CLIENT_SECRET=...
node scripts/import.mjs import-data/eem --api https://cms.easyecommercemarketing.com
```

It's safe to re-run. Everything upserts and uploaded images are skipped.

### 5. Preview before go-live

In the admin, open EEM → Settings and add your workers.dev hostname (e.g. `leadgen-cms.<you>.workers.dev`) to **Aliases**. The live site is then served there. Check it against the old one:

```bash
python3 scripts/verify_urls.py <crawl export>/pages.csv https://leadgen-cms.<you>.workers.dev
```

You can also preview any page, drafts included, in the admin under `/preview/<site id>/…`.

### 6. Go live

1. Workers → leadgen-cms → Domains & Routes → add `easyecommercemarketing.com` and `www.easyecommercemarketing.com`. Cloudflare replaces the old DNS records pointing at GHL.
2. Submit `https://easyecommercemarketing.com/sitemap.xml` in Google Search Console.
3. Submit a test lead on `/free-audit` and check it appears under **Leads**.
4. Watch Search Console → Pages for 404s for a couple of weeks, then cancel GHL.

### Optional extras

- **Spam protection:** create a Turnstile widget, put its site key in the site's Settings JSON as `turnstile_sitekey`, then run `npx wrangler secret put TURNSTILE_SECRET`.
- **Lead email alerts:** create a Resend account, verify the domain, run `npx wrangler secret put RESEND_API_KEY`, and set `email_from` (e.g. `"Leads <leads@easyecommercemarketing.com>"`) in Settings. Alerts go to `notify_email`.
- **Store checkout:** create a Stripe Payment Link for each product and paste it into the product's **Payment link** field.

---

## Adding a lead gen site

1. Admin → Sites → **New site**. Enter the name and domain, then fill in Theme and Settings. Copying EEM's JSON is a good starting point: change colours, logo, nav and the form fields.
2. **Sections:** create `location_template`. That's the layout every town page uses, with `{{town}}` wherever the town name goes and `{{image}}` for its photo.
3. Add pages (home, services, contact with a `form` block) and location pages, by hand or in bulk with `scripts/import.mjs` and a `content.json`.
4. Add the domain to the Worker under Domains & Routes.

For a site written from scratch rather than migrated, copy `scripts/build_accountants.py` (pivotalaccountants.com). It holds all the copy and forms; `accountants_data.py` holds the counties and towns, and `accountants_art.py` draws the illustrations, so no images need sourcing:

```bash
pip install cairosvg pillow
python3 scripts/build_accountants.py            # writes import-data/accountants
node scripts/import.mjs import-data/accountants --api https://cms.easyecommercemarketing.com
```

Leads from every site land in the same dashboard. Filter by site, mark leads sold with buyer and price, and export to CSV.

The block reference is in the admin at `/docs/blocks`.

---

## Lead buyers and routing

A **buyer** is a business that pays for the leads from particular location pages (e.g. a window cleaner paying £5/month for `/kent`). Manage them in the admin under **Site → Buyers**.

- **Locations are exclusive.** A location can belong to one active buyer at a time. Pause or edit a buyer to free their locations.
- **Which leads a buyer gets.** A lead is matched to a location, then sent to that location's active buyer and marked **sold**:
  1. it was submitted on the location page (for example with the buyer's own form)
  2. the visitor clicked a quote button on the location page (`?area=/kent` is passed to the quote form; the last location page browsed is also remembered)
  3. for general enquiries (homepage, blog, contact page), the form's county field (`settings.routing.area_field`) matches a location
- Leads from locations nobody has bought stay **unsold** and only come to you.
- `settings.routing.copy_admin` (default `true`) sends you a copy of every sold lead.
- Forms opt in with `"route": true`. Forms submitted on a location page are routed too unless they set `"route": false` (used for the window-cleaner sign-up form).
- **Listing on their pages.** Turn on *Show this buyer's details* to show their phone, email, website, logo and intro on their location pages. A `featured_buyer` block in the site's `location_template` controls where it appears.
- **Their own questions.** Add a form to the site's Settings JSON under `forms` with the questions they want (copy `buyer_standard`), then pick it as *Their contact form*. It appears on their pages and posts straight to them.
- **Send test lead** on a buyer's page emails them a sample, so you can check it reaches their inbox.

Lead emails come from the site's `email_from` address, so that domain must be verified in Resend.

---

## Migrating another GoHighLevel site

```bash
pip install requests beautifulsoup4 markdownify pillow
python3 scripts/ghl_crawl.py --site https://example.com --seed /about --seed /contact --out ../example-export
node scripts/check-urls.mjs https://example.com urls.txt   # after go-live: checks every old URL (one path per line)
```

The crawl exports every page, post, image and meta tag. `scripts/build_eem.py` and `scripts/build_pivotal.py` show how an export becomes a site: theme, forms, shared sections, a location template and content. Each site's layout is different, so a new site needs its own build script. Use the closest one as a starting point.

---

## Business directory (helpmesearch.co.uk)

Any site becomes a UK business directory when its Settings JSON has a `directory` key. Help Me Search is the first.

**Pages (generated, cached at the edge):** `/sectors`, `/locations`, `/<sector>` (e.g. `/plumbers`), `/<sector>/<town>` (`/plumbers/leeds`), `/locations/<town>`, `/business/<slug>` and `/search`. A sector + town page with no listings is `noindex`, and the sitemap only lists pages that have listings, so 90 sectors × 1,908 towns doesn't flood Google with empty pages. Old WordPress/Listify URLs (`/listing/…`, `/listing-category/…`, `/category/…`, `/blog/page/2`, `/my-account`) redirect automatically.

**What businesses get:**
- A free listing (name, sector, town, description, address, hours, logo).
- Paid add-ons, £1/month each: phone number, email address, website link (`directory.addons`). Details are stored either way and only shown while the add-on is on.
- Featured spots on a page they choose (`directory.premium`): `scope: "sector_place"` puts them at the top of e.g. *Plumbers in Leeds*; `"place"` at the top of *Businesses in Leeds*. `slots` caps how many per page, `rank` orders them, `includes` switches on contact add-ons.
- An account at `/account`: log in by emailed link (no passwords), edit listings, turn extras on/off, buy featured spots, open Stripe's billing page.

**Billing:** each business has one Stripe subscription holding all their extras, so they get one card charge a month instead of a 20p Stripe fee on every £1. Adding an extra to a live subscription is charged pro rata on the next bill. Turning one off removes it with a credit; the last one runs to the end of the paid month. Products are created in Stripe automatically on first use.

**Claiming and the Verified badge:** a listing that isn't verified shows a **Claim your business listing** button on its page. A new claimant confirms their email, then gives their name, role and a phone number to check. Their own listings show **Get verified** in their account. You approve it under Directory → **Claims**: the listing moves into their account, goes live if it was waiting, and gets a **Verified** badge on its page and on listing cards. You can also switch the badge on or off by hand on any listing.

**Admin:** Site → **Directory**: approve/reject new listings (owners are emailed), edit any listing, give extras free (trials, partners), sectors (add many at once), places (CSV import), accounts, and monthly revenue.

### Set up Help Me Search

```bash
npx wrangler d1 migrations apply leadgen-cms --remote        # adds the directory tables (0004, 0005)
pip install requests beautifulsoup4 pillow cairosvg
python3 scripts/build_helpmesearch.py                         # pulls posts + old listings from the live WordPress site
node scripts/import.mjs import-data/helpmesearch --api https://cms.easyecommercemarketing.com
```

If the WordPress REST API is blocked, export the site (WP admin → Tools → Export → All content) and run `build_helpmesearch.py --wxr export.xml`. Read `import-data/helpmesearch/report.txt` for anything that needs a look.

**Secrets / settings needed before go-live:**
1. `RESEND_API_KEY` (login links won't send without it) and verify helpmesearch.co.uk in Resend; `email_from` is `hello@helpmesearch.co.uk`.
2. `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET`. In Stripe → Webhooks, send `checkout.session.completed`, `customer.subscription.updated` and `customer.subscription.deleted` to `https://www.helpmesearch.co.uk/api/stripe-webhook` (or add them to an existing endpoint: the Worker has one webhook secret for every site). Turn on the **Customer portal** (Settings → Billing → Customer portal) so “Billing and invoices” works. Without a Stripe key, extras become requests emailed to you.
3. Optional: a Turnstile site key in Settings (`turnstile_sitekey`) to stop spam sign-ups.
4. Preview at `/preview/<site id>/`, then add `www.helpmesearch.co.uk` (main) and `helpmesearch.co.uk` (redirects to www) to the Worker's custom domains.

**Local testing:** add `DEV_SHOW_LOGIN_LINKS=true` to `.dev.vars` to see login links on screen instead of by email.

`scripts/uk_places.json` is every UK town with 5,000+ people (GeoNames, CC BY 4.0), rebuilt with `scripts/make_uk_places.py`. Counties are assigned from the nearest known town, so a few near borders may be off: fix them under Directory → Places.

### Adding businesses in bulk (OpenStreetMap)

`scripts/find_businesses.py` finds real businesses on OpenStreetMap (open data, ODbL) and adds them as free, unclaimed listings, which then show **Claim your business listing**.

```bash
py -m pip install requests
py scripts/find_businesses.py --towns "Middlesbrough,Redcar"            # writes a CSV to review
py scripts/find_businesses.py --county "North Yorkshire" --api https://cms.easyecommercemarketing.com
```

Pick towns with `--towns`, `--county`, `--region` or `--top N`; limit sectors with `--sectors plumbers,electricians`; add `--pending` to approve each one by hand. Chains are skipped unless `--include-chains`. Re-runs are safe: listings are matched on their OpenStreetMap id, claimed listings are never touched, same-name duplicates are skipped, and a listing deleted in the CMS stays deleted (Directory keeps a removal list). Pages showing this data credit OpenStreetMap contributors, as the licence requires. Be gentle with the free Overpass API: answers are cached for two weeks, so big areas can be run in chunks.

### Turning free listings into paying ones

- **Listing stats.** A small script on every directory page sends one beacon to `/api/stats` with the listings shown, the business page viewed, and clicks on contact details. Each count is a data point in Workers Analytics Engine (dataset `leadgen_dir_stats`, binding `DIR_STATS`); nothing is written to D1 per view. The daily job copies yesterday's totals into `dir_listing_daily`. Reading them back needs the `CF_ANALYTICS_TOKEN` secret (an API token with Account Analytics: Read).
- **Greyed contact buttons.** Free listings show greyed phone / email / website buttons. A click counts as a contact attempt for that business, tells the visitor the detail isn't available and lists up to three businesses in the same sector and town that do show it (`/api/directory/alternatives`).
- **Free trial.** A business's first paid extras are free for `directory.trial_days` days (default 30, `0` turns it off), once per account. Stripe takes card details at checkout and starts charging when the trial ends.
- **Bundle.** Phone, email and website together for `directory.bundle_price` a month (default 2.5, `0` turns it off), on the signup form and the owner's listing page.
- **Account stats.** Owners see the last 30 days (views, times shown, contact attempts or clicks, local competition) on their account and listing pages.
- **Follow-up emails and monthly reports.** The daily job (cron `0 9 * * *`) sends the day 3, 7, 14 and 21 emails to new free listings and a monthly report to every business on the 1st–10th. Switch them on with `"nurture_emails": true` and `"monthly_reports": true` at the **top level** of the site's Settings JSON. `"email_daily_cap"` (default 60) keeps inside Resend's free 100 a day; `"email_footer"` is your name and postal address under every email. Every email has an unsubscribe link (one-click in Gmail and Outlook).
- **Follow-up tab** (CMS → Directory → Follow-up): free accounts most worth a call, with the reasons, the claim phone number and your notes. "Run the daily job now" runs the same job as the cron.
