export type Env = {
  DB: D1Database
  MEDIA: R2Bucket
  ASSETS: Fetcher
  ADMIN_HOST: string
  ACCESS_TEAM_DOMAIN: string
  ACCESS_AUD: string
  DEV_BYPASS_AUTH: string
  TURNSTILE_SECRET?: string
  RESEND_API_KEY?: string
  STRIPE_SECRET_KEY?: string // turns on card payment for store builder forms with "payment"
  STRIPE_WEBHOOK_SECRET?: string // whsec_… from the Stripe webhook for /api/stripe-webhook
  STRIPE_API?: string // only for local testing against a mock; defaults to https://api.stripe.com
  DEV_SHOW_LOGIN_LINKS?: string // "true" in local dev: show directory login links on screen instead of emailing them
  DIR_STATS?: AnalyticsEngineDataset // Workers Analytics Engine: directory listing views and contact attempts
  CF_ACCOUNT_ID?: string // for reading Analytics Engine back (its SQL API)
  CF_ANALYTICS_TOKEN?: string // API token with Account Analytics: Read
  STATS_API?: string // only for local testing against a mock; defaults to https://api.cloudflare.com
  RESEND_API?: string // only for local testing against a mock; defaults to https://api.resend.com
}

export type NavItem = { label: string; href: string; children?: NavItem[]; button?: boolean } // children show as a dropdown; button = styled as a button

export type FormField = {
  name: string
  label: string
  type: 'text' | 'email' | 'tel' | 'url' | 'textarea' | 'select' | 'checkbox'
  required?: boolean
  options?: string[]
  placeholder?: string
  width?: 'half' | 'full'
}

export type FormDef = {
  fields: FormField[]
  submit?: string
  success_path?: string // where to send people after submitting
  consent?: string // optional checkbox text shown above the button
  notify?: string[] // emails to notify on each lead
  route?: boolean // send leads to the buyer who owns the matched location
  builder?: import('./lib/builder').BuilderConfig // store builder pricing and options (store_builder block)
}

export type Theme = {
  colors?: Record<string, string> // primary, accent, dark, cream, text, muted, footer ...
  fonts?: { heading?: string; body?: string; google?: string } // google = css2 family query
  logo?: string
  logo_width?: number
  logo_text?: boolean // show the site name beside the logo
  favicon?: string
  radius?: string
}

export type SiteSettings = {
  nav?: NavItem[]
  footer?: { text?: string; hours?: string; social?: NavItem[]; links?: NavItem[] }
  ga4?: string
  turnstile_sitekey?: string
  forms?: Record<string, FormDef>
  notify_email?: string // default lead notification address
  email_from?: string // verified sender for Resend
  blog?: { path?: string; title?: string; intro?: string; per_page?: number; post_prefix?: string }
  location?: { template?: string } // shared_blocks key used for location pages
  default_og_image?: string
  head_html?: string // extra tags for <head> (verification meta, pixels)
  routing?: { area_field?: string | string[]; copy_admin?: boolean } // lead routing to buyers
  directory?: DirectoryConfig // business directory (sectors × places, paid listings)
  nurture_emails?: boolean // directory: send the follow-up emails to new free listings (days 3, 7, 14, 21)
  monthly_reports?: boolean // directory: email every business its monthly listing report
  email_daily_cap?: number // directory: most follow-up emails and reports sent in a day (default 60)
  email_footer?: string // directory: sender name and postal address at the foot of follow-up emails
}

/** A paid extra on a directory listing, billed monthly. */
export type DirAddon = { key: string; label: string; price: number; description?: string }

/** A premium placement on a location page, billed monthly. */
export type DirPremium = {
  key: string
  label: string
  price: number
  slots: number // how many businesses can hold it on one page at a time
  scope: 'sector_place' | 'place' // a sector's page for a town (/plumbers/leeds) or the town's all-businesses page (/locations/leeds)
  rank: number // lower shows first
  includes?: string[] // add-ons it switches on for the listing (e.g. website, email, phone)
  perks?: string[] // bullet points on the pricing table
  badge?: string // label on the listing card
}

export type DirectoryConfig = {
  addons?: DirAddon[]
  premium?: DirPremium[]
  currency?: string // gbp
  moderate?: boolean // new listings wait for approval (default true)
  per_page?: number
  account_path?: string // default /account
  add_path?: string // the page with the directory_signup block, default /add-listing
  pricing_path?: string // default /pricing
  wp_redirects?: boolean // send old WordPress / Listify URLs to their new homes
  trial_days?: number // free days for a business's first paid extras (default 30; 0 = no trial)
  bundle_price?: number // monthly price for all three contact extras together (default 2.5; 0 = no bundle)
  copy?: Partial<Record<'sector_place_intro' | 'sector_intro' | 'place_intro' | 'empty', string>>
}

export type Site = {
  id: number
  slug: string
  name: string
  domain: string
  aliases: string[]
  theme: Theme
  settings: SiteSettings
  cache_version: number
}

export type ContentType = 'page' | 'post' | 'location' | 'product'

export type Content = {
  id: number
  site_id: number
  type: ContentType
  path: string
  title: string
  meta_description: string
  h1: string
  excerpt: string
  blocks: Block[]
  body_md: string
  body_html: string
  data: Record<string, any>
  image: string
  status: 'draft' | 'published'
  noindex: number
  published_at: string | null
  updated_at: string
  categories?: Category[]
}

export type Category = { id: number; slug: string; name: string; description: string }

export type Block = { type: string; [k: string]: any }
