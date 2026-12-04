#!/usr/bin/env python3
"""
Builds helpmesearch.co.uk (UK business directory + blog) as CMS import data, pulling the blog and any
existing listings from the current WordPress site.

  pip install requests beautifulsoup4 pillow cairosvg
  python3 scripts/build_helpmesearch.py                       # pulls from https://www.helpmesearch.co.uk/wp-json
  python3 scripts/build_helpmesearch.py --wxr export.xml      # or from a WordPress export file (Tools > Export)
  python3 scripts/build_helpmesearch.py --skip-wp             # site, pages, sectors and places only

Then:  node scripts/import.mjs import-data/helpmesearch --api <cms url>

Run it on your own machine: it needs to reach the WordPress site to download posts and images.
Safe to re-run. Pages edited in the CMS since the last import are skipped unless you pass --force to import.mjs.
"""
import argparse, hashlib, html as htmlmod, io, json, os, re, sys, time, unicodedata
from datetime import datetime, timezone
from xml.etree import ElementTree as ET

ap = argparse.ArgumentParser()
ap.add_argument("--wp", default="https://www.helpmesearch.co.uk", help="WordPress site to pull the blog from")
ap.add_argument("--wxr", help="WordPress export file to use instead of the REST API")
ap.add_argument("--skip-wp", action="store_true", help="don't import the blog or old listings")
ap.add_argument("--out", default=os.path.join(os.path.dirname(__file__), "..", "import-data", "helpmesearch"))
ap.add_argument("--honour-old-contacts", action="store_true", help="give listings imported from WordPress their contact details free (complimentary add-ons)")
args = ap.parse_args()
OUT = os.path.abspath(args.out)
os.makedirs(f"{OUT}/media", exist_ok=True)
HERE = os.path.dirname(os.path.abspath(__file__))

DOMAIN = "www.helpmesearch.co.uk"  # the WordPress site is on www, so old URLs keep their host
NAME = "Help Me Search"
EMAIL = "help@helpmesearch.co.uk"
NOW = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S")


def slugify(s):
    s = unicodedata.normalize("NFKD", s).encode("ascii", "ignore").decode()
    s = s.lower().replace("&", " and ")
    return re.sub(r"[^a-z0-9]+", "-", s).strip("-")[:120]


media_meta = {}

# ---------------------------------------------------------------- brand assets (drawn, no stock images needed)

NAVY, AMBER, CORAL, CREAM = "#10213a", "#ffb703", "#ef6351", "#f6f4ef"

LOGO_SVG = f"""<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64">
  <rect width="64" height="64" rx="16" fill="{NAVY}"/>
  <circle cx="28" cy="27" r="14" fill="none" stroke="{AMBER}" stroke-width="6"/>
  <path d="M38.5 37.5 L50 49" stroke="{AMBER}" stroke-width="7" stroke-linecap="round"/>
  <path d="M28 19.5c-4.2 0-7.5 3.2-7.5 7.2 0 5.2 7.5 11.3 7.5 11.3s7.5-6.1 7.5-11.3c0-4-3.3-7.2-7.5-7.2z" fill="{CORAL}"/>
  <circle cx="28" cy="26.6" r="2.7" fill="{NAVY}"/>
</svg>"""


def write_media(name, data, mime, w=None, h=None):
    open(f"{OUT}/media/{name}", "wb").write(data)
    media_meta[name] = {"mime": mime, **({"w": w, "h": h} if w else {})}
    return f"/media/{name}"


def og_image():
    """1200×630 share image."""
    ready = os.path.join(HERE, "assets", "og-helpmesearch.png")
    try:
        import cairosvg
    except Exception:  # not installed, or installed without the Cairo library (usual on Windows)
        cairosvg = None
    if cairosvg is None or os.environ.get("HMS_USE_READY_OG"):
        if os.path.exists(ready):  # the same picture, drawn once and kept in the repo
            return write_media("og-helpmesearch.png", open(ready, "rb").read(), "image/png", 1200, 630)
        print("  (cairosvg not available: skipping the share image)")
        return ""
    svg = f"""<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
  <defs><radialGradient id="g1" cx="90%" cy="0%" r="70%"><stop offset="0" stop-color="{AMBER}" stop-opacity=".35"/><stop offset="1" stop-color="{AMBER}" stop-opacity="0"/></radialGradient>
  <radialGradient id="g2" cx="0%" cy="100%" r="60%"><stop offset="0" stop-color="{CORAL}" stop-opacity=".35"/><stop offset="1" stop-color="{CORAL}" stop-opacity="0"/></radialGradient></defs>
  <rect width="1200" height="630" fill="{NAVY}"/><rect width="1200" height="630" fill="url(#g1)"/><rect width="1200" height="630" fill="url(#g2)"/>
  <g transform="translate(90 120) scale(2.4)">{LOGO_SVG.split('>',1)[1].rsplit('</svg>',1)[0]}</g>
  <text x="90" y="370" font-family="DejaVu Sans, Arial, sans-serif" font-weight="700" font-size="78" fill="#fff">Help Me Search</text>
  <text x="90" y="440" font-family="DejaVu Sans, Arial, sans-serif" font-size="36" fill="#ffffff" fill-opacity=".85">Find local businesses in every UK town and city</text>
  <rect x="90" y="490" width="330" height="64" rx="12" fill="{AMBER}"/>
  <text x="255" y="532" text-anchor="middle" font-family="DejaVu Sans, Arial, sans-serif" font-weight="700" font-size="28" fill="{NAVY}">Free to list</text>
</svg>"""
    try:
        png = cairosvg.svg2png(bytestring=svg.encode())
    except Exception as e:
        print(f"  (couldn't draw the share image: {e}; using the ready-made one)")
        return write_media("og-helpmesearch.png", open(ready, "rb").read(), "image/png", 1200, 630) if os.path.exists(ready) else ""
    return write_media("og-helpmesearch.png", png, "image/png", 1200, 630)


LOGO = write_media("helpmesearch-logo.svg", LOGO_SVG.encode(), "image/svg+xml")
OG = og_image()

# ---------------------------------------------------------------- sectors

# (name, singular, icon) by group. Slugs come from the name; window-cleaners and accountants match the old site.
SECTOR_GROUPS = [
    ("Home and trades", [
        ("Plumbers", "plumber", "🔧"), ("Electricians", "electrician", "💡"), ("Builders", "builder", "🧱"),
        ("Roofers", "roofer", "🏠"), ("Gas Engineers", "gas engineer", "🔥"), ("Painters and Decorators", "painter and decorator", "🎨"),
        ("Joiners and Carpenters", "joiner", "🪚"), ("Plasterers", "plasterer", "🧰"), ("Locksmiths", "locksmith", "🔑"),
        ("Kitchen Fitters", "kitchen fitter", "🍳"), ("Bathroom Fitters", "bathroom fitter", "🛁"), ("Tilers", "tiler", "◻️"),
        ("Flooring Specialists", "flooring specialist", "🪵"), ("Window and Door Fitters", "window and door fitter", "🚪"),
        ("Glaziers", "glazier", "🪟"), ("Handymen", "handyman", "🛠️"), ("Damp Proofing", "damp proofing specialist", "💧"),
        ("Scaffolders", "scaffolder", "🏗️"), ("Driveways and Paving", "driveway installer", "🛣️"), ("Fencing", "fencing contractor", "🚧"),
    ]),
    ("Cleaning and outdoors", [
        ("Window Cleaners", "window cleaner", "🧽"), ("Cleaners", "cleaner", "🧹"), ("Carpet Cleaners", "carpet cleaner", "🧼"),
        ("Gutter Cleaners", "gutter cleaner", "🍂"), ("Gardeners", "gardener", "🌿"), ("Landscapers", "landscaper", "🌳"),
        ("Tree Surgeons", "tree surgeon", "🌲"), ("Pest Control", "pest controller", "🐀"), ("Removals", "removal company", "📦"),
        ("Rubbish Removal", "rubbish removal company", "🗑️"), ("Skip Hire", "skip hire company", "🚛"),
    ]),
    ("Professional services", [
        ("Accountants", "accountant", "📊"), ("Bookkeepers", "bookkeeper", "📒"), ("Solicitors", "solicitor", "⚖️"),
        ("Estate Agents", "estate agent", "🏡"), ("Letting Agents", "letting agent", "🗝️"), ("Mortgage Brokers", "mortgage broker", "🏦"),
        ("Financial Advisers", "financial adviser", "💷"), ("Insurance Brokers", "insurance broker", "🛡️"), ("Architects", "architect", "📐"),
        ("Surveyors", "surveyor", "📏"), ("Recruitment Agencies", "recruitment agency", "🤝"), ("Translators", "translator", "🌐"),
    ]),
    ("Business and digital", [
        ("Marketing Agencies", "marketing agency", "📣"), ("Web Designers", "web designer", "💻"), ("IT Support", "IT support company", "🖥️"),
        ("Printers", "printer", "🖨️"), ("Photographers", "photographer", "📷"), ("Sign Makers", "sign maker", "🪧"),
    ]),
    ("Health and wellbeing", [
        ("Dentists", "dentist", "🦷"), ("Opticians", "optician", "👓"), ("Physiotherapists", "physiotherapist", "🩺"),
        ("Chiropractors", "chiropractor", "🦴"), ("Podiatrists", "podiatrist", "🦶"), ("Counsellors", "counsellor", "💬"),
        ("Massage Therapists", "massage therapist", "💆"), ("Personal Trainers", "personal trainer", "🏋️"), ("Gyms", "gym", "💪"),
        ("Care Services", "care provider", "🤲"),
    ]),
    ("Hair and beauty", [
        ("Hairdressers", "hairdresser", "💇"), ("Barbers", "barber", "💈"), ("Beauty Salons", "beauty salon", "💄"),
        ("Nail Salons", "nail salon", "💅"), ("Tattoo Studios", "tattoo studio", "🖋️"),
    ]),
    ("Motoring", [
        ("Mechanics", "mechanic", "🚗"), ("MOT Centres", "MOT centre", "✅"), ("Car Body Repairs", "car body repair shop", "🛞"),
        ("Tyre Fitters", "tyre fitter", "⭕"), ("Car Valeting", "car valeter", "🚿"), ("Driving Instructors", "driving instructor", "🚦"),
        ("Taxis", "taxi firm", "🚕"), ("Car Dealers", "car dealer", "🏷️"),
    ]),
    ("Food, drink and events", [
        ("Restaurants", "restaurant", "🍽️"), ("Takeaways", "takeaway", "🥡"), ("Cafes", "cafe", "☕"), ("Pubs", "pub", "🍺"),
        ("Caterers", "caterer", "🥘"), ("Bakeries", "bakery", "🥐"), ("Florists", "florist", "💐"), ("Wedding Venues", "wedding venue", "💒"),
        ("DJs and Entertainers", "DJ", "🎧"), ("Hotels and B&Bs", "hotel", "🛏️"),
    ]),
    ("Pets", [
        ("Vets", "vet", "🐾"), ("Dog Groomers", "dog groomer", "🐩"), ("Dog Walkers", "dog walker", "🦮"), ("Kennels and Catteries", "kennel", "🏘️"),
    ]),
    ("Education and childcare", [
        ("Tutors", "tutor", "📚"), ("Nurseries", "nursery", "🧸"), ("Childminders", "childminder", "👶"), ("Music Teachers", "music teacher", "🎵"),
    ]),
]
SECTORS = []
for g, items in SECTOR_GROUPS:
    for i, (name, singular, icon) in enumerate(items):
        SECTORS.append({"slug": slugify(name), "name": name, "singular": singular, "grp": g, "icon": icon, "sort": i})
SECTOR_SLUGS = {s["slug"] for s in SECTORS}
POPULAR = ["plumbers", "electricians", "accountants", "window-cleaners", "hairdressers", "mechanics", "solicitors", "dentists"]
HOME_SECTORS = ["plumbers", "electricians", "builders", "window-cleaners", "cleaners", "gardeners", "accountants", "solicitors",
                "estate-agents", "dentists", "hairdressers", "beauty-salons", "mechanics", "restaurants", "dog-groomers", "tutors"]

PLACES = json.load(open(os.path.join(HERE, "uk_places.json")))

# ---------------------------------------------------------------- site

ADDONS = [
    {"key": "phone", "label": "Phone number", "price": 1, "description": "Your number on your listing, with tap-to-call on mobiles"},
    {"key": "email", "label": "Email address", "price": 1, "description": "Customers can email you straight from your listing"},
    {"key": "website", "label": "Website link", "price": 1, "description": "A link to your website from your listing"},
]
# Premium placements. Prices are a starting point: change them any time in Settings (directory.premium).
PREMIUM = [
    {"key": "featured", "label": "Featured", "price": 5, "slots": 3, "scope": "sector_place", "rank": 2, "badge": "Featured",
     "includes": ["phone", "email", "website"],
     "perks": ["Shown above all free listings", "Highlighted card with a Featured badge", "Phone, email and website included"]},
    {"key": "top-spot", "label": "Top Spot", "price": 15, "slots": 1, "scope": "sector_place", "rank": 1, "badge": "Top pick",
     "includes": ["phone", "email", "website"],
     "perks": ["First business on the page, above Featured", "Highlighted card with a Top pick badge", "Phone, email and website included"]},
    {"key": "town-sponsor", "label": "Town Sponsor", "price": 25, "slots": 2, "scope": "place", "rank": 3, "badge": "Local favourite",
     "includes": ["phone", "email", "website"],
     "perks": ["Top of the town's all-businesses page", "Seen by everyone browsing that town", "Phone, email and website included"]},
]

site = {
    "slug": "helpmesearch",
    "name": NAME,
    "domain": DOMAIN,
    "aliases": ["helpmesearch.co.uk"],  # the bare domain redirects to www
    "theme": {
        "colors": {
            "primary": AMBER, "primary_text": NAVY, "accent": CORAL, "dark": NAVY, "cream": CREAM,
            "text": "#14213d", "muted": "#5d6679", "border": "#e4e1da", "footer": "#0b1729", "footer_text": "#ffffff",
            "link": "#1c64d8", "header": "#ffffff", "header_text": "#14213d", "nav_active": "#1c64d8",
            "brand": NAVY, "brand_text": "#ffffff", "cta": NAVY, "cta_btn": AMBER, "cta_btn_text": NAVY,
        },
        "fonts": {
            "heading": "'Bricolage Grotesque', system-ui, sans-serif",
            "body": "'Inter', system-ui, sans-serif",
            "google": "family=Bricolage+Grotesque:opsz,wght@12..96,600;12..96,700;12..96,800&family=Inter:wght@400;500;600;700",
        },
        "logo": LOGO, "logo_width": 40, "logo_text": True, "favicon": LOGO, "radius": "10px",
    },
    "settings": {
        "nav": [
            {"label": "Find a business", "href": "/sectors", "children": [
                {"label": "Browse by sector", "href": "/sectors"},
                {"label": "Browse by town", "href": "/locations"},
                {"label": "Search", "href": "/search"},
            ]},
            {"label": "How it works", "href": "/how-it-works"},
            {"label": "Pricing", "href": "/pricing"},
            {"label": "Blog", "href": "/blog"},
            {"label": "Log in", "href": "/account"},
            {"label": "List your business", "href": "/add-listing", "button": True},
        ],
        "footer": {
            "text": f"© {NAME} {{year}}. Proudly made in the UK.",
            "links": [
                {"label": "Browse sectors", "href": "/sectors"}, {"label": "Browse towns", "href": "/locations"},
                {"label": "How it works", "href": "/how-it-works"}, {"label": "Pricing", "href": "/pricing"},
                {"label": "List your business", "href": "/add-listing"}, {"label": "Blog", "href": "/blog"},
                {"label": "Contact", "href": "/contact"}, {"label": "Terms", "href": "/terms"}, {"label": "Privacy", "href": "/privacy"},
            ],
        },
        "notify_email": EMAIL,
        "email_from": f"{NAME} <{EMAIL.replace('help@', 'hello@')}>",
        "default_og_image": OG,
        "blog": {"path": "/blog", "title": "Articles & Tips", "intro": "Guides for finding the right local business, and advice for the businesses listed with us.", "per_page": 12},
        "forms": {
            "contact": {
                "fields": [
                    {"name": "name", "label": "Your name", "type": "text", "required": True},
                    {"name": "email", "label": "Email", "type": "email", "required": True},
                    {"name": "phone", "label": "Phone", "type": "tel"},
                    {"name": "topic", "label": "What's it about?", "type": "select", "options": ["My listing", "Billing", "Featured spots", "Report a listing", "Something else"]},
                    {"name": "message", "label": "Message", "type": "textarea", "required": True},
                ],
                "submit": "Send message",
                "success_path": "/thank-you",
            }
        },
        "directory": {
            "addons": ADDONS,
            "premium": PREMIUM,
            "currency": "gbp",
            "moderate": True,
            "per_page": 20,
            "wp_redirects": True,
        },
    },
}

# ---------------------------------------------------------------- pages

FAQ_SEARCH = [
    {"q": "Is Help Me Search free to use?", "a": "Yes. Searching and contacting businesses is completely free, and there are no booking fees. You deal with the business directly."},
    {"q": "How do I find a business near me?", "a": "Type what you need (for example *plumber*) and your town into the search box, or [browse by sector](/sectors) and pick your town. Each page lists the local businesses in that sector."},
    {"q": "Do you check the businesses?", "a": "Every new listing is checked by our team before it goes live. We don't vet the work businesses do, so always ask for quotes, references and any qualifications that matter for the job."},
    {"q": "Which areas do you cover?", "a": "Every town and city in England, Scotland, Wales and Northern Ireland with 5,000 or more people. [See every town](/locations)."},
]
FAQ_BUSINESS = [
    {"q": "How much does a listing cost?", "a": "A basic listing is free for good: your business name, sector, town, description, address and logo. To show your **phone number**, **email address** or **website link**, switch each one on for £1 a month."},
    {"q": "Is there a contract?", "a": "No. Extras are billed monthly and you can switch them off whenever you like from your account. When you turn one off, any unused time is credited against your next bill, or your last extra runs to the end of the month you've paid for."},
    {"q": "What are featured spots?", "a": "Featured spots put your business at the top of a page you choose, such as *Plumbers in Leeds*, above every free listing, with a highlighted card and all your contact details showing. There are only a few on each page. [See pricing](/pricing)."},
    {"q": "How do I log in?", "a": "There are no passwords. Enter your email on the [log in page](/account) and we'll email you a link that logs you straight in."},
    {"q": "How do I pay?", "a": "By card, securely through Stripe. Everything you pay for goes on one monthly bill, and you can download invoices or change your card from your account."},
]

home_blocks = [
    {"type": "directory_search", "heading": "Find the business you need",
     "text": "Trusted local tradespeople, professionals and services in every UK town and city. Free to search, free to list.",
     "popular": POPULAR},
    {"type": "directory_stats"},
    {"type": "directory_sectors", "heading": "What do you need?", "intro": "Pick a sector, then choose your town.", "only": HOME_SECTORS},
    {"type": "cards", "bg": "soft", "heading": "How it works", "columns": 3, "items": [
        {"title": "1. Search", "md": "Tell us what you need and where. We cover every town and city across England, Scotland, Wales and Northern Ireland."},
        {"title": "2. Compare", "md": "See the local businesses side by side: what they do, where they're based and what they say about themselves."},
        {"title": "3. Get in touch", "md": "Call, email or visit their website straight from the listing. No middleman, no booking fees."},
    ]},
    {"type": "directory_latest", "heading": "Recently added", "count": 6},
    {"type": "directory_pricing", "bg": "soft", "eyebrow": "For businesses", "heading": "Get found by local customers",
     "intro": "List your business free. Pay only for the extras you want, from £1 a month, and cancel any time.",
     "note": "Prices include everything. No set-up fees, no contracts."},
    {"type": "directory_places", "heading": "Popular towns and cities", "count": 32},
    {"type": "posts", "heading": "Articles & tips", "count": 3, "bg": "soft"},
    {"type": "faq", "heading": "Questions", "items": FAQ_SEARCH[:2] + FAQ_BUSINESS[:3]},
    {"type": "cta", "heading": "Own a local business?", "md": "Add your free listing in two minutes and start getting found in your town.",
     "buttons": [{"label": "List your business free", "href": "/add-listing"}]},
]

content = [
    {"type": "page", "path": "/", "title": "Help Me Search | Find Local Businesses in Every UK Town",
     "meta_description": "Find trusted local businesses in every UK town and city: tradespeople, professionals and services. Free to search and free to list your business.",
     "h1": "Find the business you need", "blocks": home_blocks},
    {"type": "page", "path": "/how-it-works", "title": "How Help Me Search Works | Free UK Business Directory",
     "meta_description": "How to find a local business on Help Me Search, and how businesses get listed free and pay only for the extras they want.",
     "h1": "How Help Me Search works", "blocks": [
        {"type": "hero", "eyebrow": "How it works", "heading": "How Help Me Search works", "center": True,
         "text": "A simple UK business directory: free for customers, free for businesses, with low-cost extras for businesses that want more.",
         "buttons": [{"label": "Find a business", "href": "/sectors"}, {"label": "List your business", "href": "/add-listing"}]},
        {"type": "cards", "heading": "Looking for a business?", "columns": 3, "items": [
            {"title": "Search by sector and town", "md": "Choose what you need and where, or [browse every sector](/sectors). Every town has its own page for every sector."},
            {"title": "Compare local options", "md": "Each listing shows what the business does and where it's based. Featured businesses appear first."},
            {"title": "Contact them directly", "md": "Call, email or visit their website from the listing. We never take a cut or add booking fees."},
        ]},
        {"type": "cards", "bg": "soft", "heading": "Own a business?", "columns": 3, "items": [
            {"title": "List free", "md": "Add your business name, sector, town, description, address and logo. It costs nothing, for good.", "href": "/add-listing", "link_label": "Add your listing →"},
            {"title": "Switch on contact details", "md": "Show your phone number, email address or website link for £1 a month each. Turn them on and off whenever you like."},
            {"title": "Get featured", "md": "Want to be first? Take a featured spot at the top of your town's page for your sector.", "href": "/pricing", "link_label": "See pricing →"},
        ]},
        {"type": "faq", "heading": "Common questions", "items": FAQ_SEARCH + FAQ_BUSINESS},
        {"type": "cta", "heading": "Ready to get found?", "md": "It takes two minutes and it's free.", "buttons": [{"label": "List your business free", "href": "/add-listing"}]},
    ]},
    {"type": "page", "path": "/add-listing", "title": "Add Your Business Free | Help Me Search",
     "meta_description": "List your business free on Help Me Search, the UK business directory. Show your phone, email or website from £1 a month. No contract.",
     "h1": "Add your business", "blocks": [
        {"type": "directory_signup", "heading": "Add your business free",
         "text": "Your free listing goes on your sector and town pages so local customers can find you. Want them to call, email or visit your website straight from your listing? Switch those on below."},
        {"type": "faq", "bg": "soft", "heading": "Before you start", "items": FAQ_BUSINESS},
    ]},
    {"type": "page", "path": "/pricing", "title": "Pricing for Businesses | Help Me Search",
     "meta_description": "Free business listings, contact details from £1 a month, and featured spots at the top of your town's page. No contracts.",
     "h1": "Simple pricing for businesses", "blocks": [
        {"type": "hero", "eyebrow": "Pricing", "heading": "Simple pricing for businesses", "center": True,
         "text": "Start free. Add the extras you want for a pound or two a month. Cancel any time."},
        {"type": "directory_pricing", "note": "Featured spots are limited on each page: first come, first served."},
        {"type": "faq", "bg": "soft", "heading": "Pricing questions", "items": FAQ_BUSINESS},
        {"type": "cta", "heading": "Start with a free listing", "buttons": [{"label": "List your business", "href": "/add-listing"}]},
    ]},
    {"type": "page", "path": "/contact", "title": "Contact Us | Help Me Search", "meta_description": "Get in touch with the Help Me Search team about your listing, billing or anything else.",
     "h1": "Contact us", "blocks": [
        {"type": "form", "form": "contact", "heading": "Contact us", "primary": True,
         "md": f"Questions about your listing, billing or featured spots? Send us a message and we'll get back to you, usually within one working day.\n\nYou can also email **[{EMAIL}](mailto:{EMAIL})**.\n\nTo update your listing yourself, [log in to your account](/account)."},
    ]},
    {"type": "page", "path": "/thank-you", "title": "Thank You | Help Me Search", "h1": "Thanks, we've got your message", "noindex": True, "blocks": [
        {"type": "text", "center": True, "primary": True, "heading": "Thanks, we've got your message", "md": "We'll reply as soon as we can, usually within one working day.",
         "buttons": [{"label": "Back to the homepage", "href": "/"}]},
    ]},
    {"type": "page", "path": "/terms", "title": "Terms | Help Me Search", "h1": "Terms of use", "meta_description": "The terms for using Help Me Search and listing a business.",
     "body_md": open(os.path.join(HERE, "helpmesearch_terms.md")).read() if os.path.exists(os.path.join(HERE, "helpmesearch_terms.md")) else ""},
    {"type": "page", "path": "/privacy", "title": "Privacy | Help Me Search", "h1": "Privacy notice", "meta_description": "How Help Me Search uses personal information.",
     "body_md": open(os.path.join(HERE, "helpmesearch_privacy.md")).read() if os.path.exists(os.path.join(HERE, "helpmesearch_privacy.md")) else ""},
]
for c in content:
    c.setdefault("only_if_unedited_since", NOW)

shared = [
    {"key": "not_found", "label": "404 page", "blocks": [
        {"type": "directory_search", "heading": "Sorry, we couldn't find that page", "text": "It may have moved. Try a search instead:", "popular": POPULAR},
    ]},
    {"key": "post_footer", "label": "After every blog post", "blocks": [
        {"type": "cta", "heading": "Looking for a local business?", "md": "Search trusted businesses in every UK town and city.",
         "buttons": [{"label": "Find a business", "href": "/sectors"}]},
    ]},
]

# old WordPress pages and their new homes (posts keep their URLs; listing URLs are redirected in code)
redirects = [
    {"from": "/tos", "to": "/terms"},
    {"from": "/add-your-listing", "to": "/add-listing"},
    {"from": "/myaccount", "to": "/account"},
    {"from": "/my-account", "to": "/account"},
    {"from": "/my-account/lost-password", "to": "/account"},
    {"from": "/articles-and-tips", "to": "/blog"},
    {"from": "/blog/category/uncategorized", "to": "/blog"},
    {"from": "/listings", "to": "/sectors"},
    {"from": "/explore", "to": "/sectors"},
    {"from": "/submit-listing", "to": "/add-listing"},
    {"from": "/job-dashboard", "to": "/account"},
    {"from": "/listing-dashboard", "to": "/account"},
]
OUR_PATHS = {c["path"] for c in content} | {r["from"] for r in redirects} | {"/blog", "/how-it-works"}

# ---------------------------------------------------------------- WordPress import

listings = []
wp_report = []


def get(url, **kw):
    import requests
    for attempt in range(4):
        try:
            r = requests.get(url, timeout=40, headers={"User-Agent": "HelpMeSearch-migration/1.0"}, **kw)
            return r
        except Exception as e:
            if attempt == 3:
                raise
            time.sleep(2 * (attempt + 1))


def wp_all(endpoint, params=None):
    """Every item from a WP REST collection (follows X-WP-TotalPages).
    Busy or plugin-heavy sites often fail (HTTP 500) on 100 items with images embedded, so on a 500
    it retries with smaller pages, then without _embed (featured images are then fetched one by one)."""
    params = dict(params or {})
    for per in (100, 20, 5):
        for embed in ((True, False) if "_embed" in params else (False,)):
            q = {k: v for k, v in params.items() if embed or k != "_embed"}
            try:
                out, page = [], 1
                while True:
                    r = get(f"{args.wp.rstrip('/')}/wp-json/wp/v2/{endpoint}", params={"per_page": per, "page": page, **q})
                    if r.status_code == 400 and page > 1:
                        break
                    if r.status_code != 200:
                        raise RuntimeError(f"{endpoint}: HTTP {r.status_code}")
                    out += r.json()
                    if page >= int(r.headers.get("X-WP-TotalPages", "1")):
                        break
                    page += 1
                if "_embed" in params and not embed:
                    print(f"  ({endpoint}: read without embedded images, fetching featured images separately)")
                return out
            except RuntimeError as e:
                last = e
                if "HTTP 500" not in str(e) and "HTTP 502" not in str(e) and "HTTP 503" not in str(e):
                    raise
                print(f"  ({e} with {per} per page{' + images' if embed else ''}; retrying smaller)")
                time.sleep(2)
    raise last


def featured_url(item):
    """The featured image URL, from _embed when present, otherwise by asking for the media item."""
    fm = (item.get("_embedded", {}).get("wp:featuredmedia") or [{}])[0]
    if fm.get("source_url"):
        return fm["source_url"]
    mid = item.get("featured_media")
    if mid:
        try:
            r = get(f"{args.wp.rstrip('/')}/wp-json/wp/v2/media/{mid}")
            if r.status_code == 200:
                return r.json().get("source_url", "")
        except Exception:
            pass
    return ""


saved_images = {}


def save_image(url, stem):
    """Downloads an image once, converts it to WebP (max 1600px wide) and returns its /media URL."""
    if not url or url.startswith("data:"):
        return ""
    url = htmlmod.unescape(url).split("?")[0]
    if url.startswith("/"):
        url = args.wp.rstrip("/") + url
    if url in saved_images:
        return saved_images[url]
    try:
        from PIL import Image
        r = get(url)
        if r.status_code != 200:
            raise RuntimeError(f"HTTP {r.status_code}")
        im = Image.open(io.BytesIO(r.content))
        im.load()
        if im.mode not in ("RGB", "RGBA"):
            im = im.convert("RGBA" if "transparency" in im.info or im.mode in ("LA", "P") else "RGB")
        if im.width > 1600:
            im = im.resize((1600, round(im.height * 1600 / im.width)), Image.LANCZOS)
        name = f"{slugify(stem)[:70]}-{hashlib.md5(url.encode()).hexdigest()[:6]}.webp"
        buf = io.BytesIO()
        im.save(buf, "WEBP", quality=82, method=5)
        saved_images[url] = write_media(name, buf.getvalue(), "image/webp", im.width, im.height)
        return saved_images[url]
    except Exception as e:
        wp_report.append(f"image not saved ({e}): {url}")
        saved_images[url] = ""
        return ""


def clean_post_html(body, stem):
    from bs4 import BeautifulSoup, Comment
    soup = BeautifulSoup(body or "", "html.parser")
    for c in soup.find_all(string=lambda t: isinstance(t, Comment)):
        c.extract()
    for img in soup.find_all("img"):
        src = img.get("data-src") or img.get("src") or ""
        # WordPress serves resized copies like photo-1024x683.jpg; ask for the original
        full = re.sub(r"-\d+x\d+(\.\w+)$", r"\1", src)
        new = save_image(full, stem) or save_image(src, stem)
        if new:
            img["src"] = new
        for a in ("srcset", "sizes", "data-src", "data-srcset", "class", "loading", "decoding", "width", "height"):
            if a in img.attrs:
                del img[a]
    # links to the old domain become relative
    for a in soup.find_all("a", href=True):
        a["href"] = re.sub(r"^https?://(www\.)?helpmesearch\.co\.uk", "", a["href"]) or "/"
        if a["href"].startswith("/wp-content/"):
            a["href"] = save_image(a["href"], stem) or a["href"]
    for el in soup.find_all(True):
        if el.get("class"):
            el["class"] = [c for c in el["class"] if not c.startswith(("wp-", "has-", "is-"))] or None
            if not el["class"]:
                del el["class"]
        if el.get("style") and el.name not in ("td", "th"):
            del el["style"]
    return str(soup).strip()


def path_of(link):
    p = re.sub(r"^https?://[^/]+", "", link or "").split("?")[0]
    return "/" + p.strip("/") if p.strip("/") else "/"


def text_of(h):
    return re.sub(r"\s+", " ", htmlmod.unescape(re.sub(r"<[^>]+>", " ", h or ""))).strip()


def add_post(*, title, path, html, date, excerpt, cats, image_url, seo_title="", seo_desc="", status="publish"):
    stem = path.strip("/").split("/")[-1] or "post"
    body = clean_post_html(html, stem)
    image = save_image(image_url, stem) if image_url else ""
    if not image:  # use the first image in the post as the featured image
        m = re.search(r'<img[^>]+src="(/media/[^"]+)"', body)
        image = m.group(1) if m else ""
    ex = text_of(excerpt)
    ex = re.sub(r"\s*(\[…\]|\[\.\.\.\]|Continue reading.*|Read more.*)$", "", ex)
    content.append({
        "type": "post", "path": path, "title": seo_title or f"{title} | {NAME}", "h1": title,
        "meta_description": (seo_desc or ex)[:160], "excerpt": ex[:200], "body_md": body,
        "data": {"format": "html"}, "image": image, "status": "published" if status == "publish" else "draft",
        "published_at": date.replace("T", " ")[:19] if date else None,
        # cats: (slug, name) pairs; WordPress's own slugs are kept so /category/<slug> URLs still match
        "categories": [{"slug": sl or slugify(n), "name": n} for sl, n in cats if (sl or slugify(n)) != "uncategorized"],
        "only_if_unedited_since": NOW,
    })


def match_place(text):
    """Finds the best place for a free-text location ('Middlesbrough, UK', 'TS6 9BF Middlesbrough')."""
    t = (text or "").lower()
    best = None
    for p in PLACES:
        n = p["name"].lower()
        if re.search(rf"\b{re.escape(n)}\b", t) and (best is None or len(n) > len(best["name"]) or (len(n) == len(best["name"]) and p["population"] > best["population"])):
            best = p
    return best


def add_listing(*, slug, name, sector_names, location, html, website="", email="", phone="", tagline="", logo_url=""):
    sec = next((slugify(s) for s in sector_names if slugify(s) in SECTOR_SLUGS), None)
    place = match_place(location)
    if not place:
        wp_report.append(f"listing '{name}' skipped: couldn't match its location '{location}' to a UK town. Add it in the CMS.")
        return
    if not sec:
        wp_report.append(f"listing '{name}': category {sector_names} isn't a sector here, so it has none. Set it in the CMS.")
    email = (email or "").strip()
    if email and not re.match(r"^[^@\s]+@[^@\s]+\.[^@\s]+$", email):
        if re.match(r"^https?://", email) and not website:
            website = email
        email = ""
    listings.append({
        "slug": slug, "name": name, "sector": sec or "", "place": place["slug"], "tagline": tagline[:140],
        "description": "\n\n".join(p for p in (text_of(x) for x in re.split(r"</p>|<br\s*/?>\s*<br\s*/?>", html or "")) if p)[:3000],
        "website": website, "email": email, "phone": phone,
        "logo": save_image(logo_url, slug) if logo_url else "",
        "status": "published",
        **({"addons": [k for k, v in (("website", website), ("email", email), ("phone", phone)) if v]} if args.honour_old_contacts else {}),
    })


def import_rest():
    print(f"Reading {args.wp}/wp-json …")
    cats = {c["id"]: (c.get("slug") or "", htmlmod.unescape(c["name"])) for c in wp_all("categories")}
    posts = wp_all("posts", {"_embed": "wp:featuredmedia", "status": "publish"})
    for p in posts:
        y = p.get("yoast_head_json") or {}
        add_post(title=text_of(p["title"]["rendered"]), path=path_of(p["link"]), html=p["content"]["rendered"], date=p.get("date_gmt") or p.get("date"),
                 excerpt=p["excerpt"]["rendered"], cats=[cats[i] for i in p.get("categories", []) if i in cats],
                 image_url=featured_url(p), seo_title=y.get("title", ""), seo_desc=y.get("description", ""))
    print(f"  {len(posts)} posts")
    # WordPress pages we don't rebuild: point them at the homepage (listed in the report so you can check)
    try:
        for pg in wp_all("pages"):
            path = path_of(pg["link"])
            if path not in OUR_PATHS and path != "/":
                redirects.append({"from": path, "to": "/"})
                wp_report.append(f"old page {path} redirects to the homepage (it isn't rebuilt). Change it under Redirects if it should go elsewhere.")
    except Exception as e:
        wp_report.append(f"pages not read: {e}")
    # WP Job Manager listings (the Listify theme)
    for ep in ("job-listings", "job_listing", "listings"):
        try:
            items = wp_all(ep, {"_embed": "1"})
        except Exception:
            continue
        tax = {}
        for tep in ("job-categories", "job_listing_category", "listing-categories"):
            try:
                tax = {t["id"]: htmlmod.unescape(t["name"]) for t in wp_all(tep)}
                break
            except Exception:
                pass
        for it in items:
            m = it.get("meta") or {}
            cat_ids = it.get("job-categories") or it.get("job_listing_category") or []
            add_listing(slug=it["slug"], name=text_of(it["title"]["rendered"]), sector_names=[tax.get(i, "") for i in cat_ids],
                        location=m.get("_job_location", "") or m.get("_location", ""), html=it["content"]["rendered"],
                        website=m.get("_company_website", ""), email=m.get("_application", "") or m.get("_email", ""), phone=m.get("_phone", ""),
                        tagline=m.get("_company_tagline", ""), logo_url=featured_url(it))
        print(f"  {len(items)} listings from /{ep}")
        break
    else:
        wp_report.append("no listings found through the REST API. If the old site has listings, export it (Tools > Export > All content) and run with --wxr.")


def yoast_title(tpl, title):
    """Yoast titles can hold %%variables%%: fill the common ones, give up on the rest."""
    out = tpl.replace("%%sitename%%", NAME).replace("%%sep%%", "|").replace("%%title%%", title).replace("%%page%%", "").strip()
    return "" if "%%" in out else re.sub(r"\s+", " ", out)


def import_wxr(path):
    print(f"Reading {path} …")
    ns = {"wp": "http://wordpress.org/export/1.2/", "content": "http://purl.org/rss/1.0/modules/content/",
          "excerpt": "http://wordpress.org/export/1.2/excerpt/", "dc": "http://purl.org/dc/elements/1.1/"}
    root = ET.parse(path).getroot()
    items = root.findall("./channel/item")
    t = lambda el, q: (el.findtext(q, default="", namespaces=ns) or "").strip()
    attachments = {t(i, "wp:post_id"): t(i, "wp:attachment_url") for i in items if t(i, "wp:post_type") == "attachment"}
    n_posts = n_list = 0
    for it in items:
        kind, status = t(it, "wp:post_type"), t(it, "wp:status")
        meta = {t(m, "wp:meta_key"): t(m, "wp:meta_value") for m in it.findall("wp:postmeta", ns)}
        cats = [(c.get("domain"), c.get("nicename") or "", (c.text or "").strip()) for c in it.findall("category")]
        if kind == "post" and status in ("publish", "draft"):
            add_post(title=t(it, "title"), path=path_of(t(it, "link")) if status == "publish" else f"/{t(it, 'wp:post_name') or slugify(t(it, 'title'))}",
                     html=t(it, "content:encoded"), date=t(it, "wp:post_date_gmt") or t(it, "wp:post_date"), excerpt=t(it, "excerpt:encoded"),
                     cats=[(nice, n) for d, nice, n in cats if d == "category"], image_url=attachments.get(meta.get("_thumbnail_id", ""), ""),
                     seo_title=yoast_title(meta.get("_yoast_wpseo_title", ""), t(it, "title")),
                     seo_desc=meta.get("_yoast_wpseo_metadesc", ""), status=status)
            n_posts += 1
        elif kind == "page" and status == "publish":
            path = path_of(t(it, "link"))
            if path not in OUR_PATHS and path != "/":
                redirects.append({"from": path, "to": "/"})
                wp_report.append(f"old page {path} redirects to the homepage (it isn't rebuilt).")
        elif kind == "job_listing" and status == "publish":
            add_listing(slug=t(it, "wp:post_name"), name=t(it, "title"), sector_names=[n for d, _, n in cats if d == "job_listing_category"],
                        location=meta.get("_job_location", ""), html=t(it, "content:encoded"), website=meta.get("_company_website", ""),
                        email=meta.get("_application", ""), phone=meta.get("_phone", ""), tagline=meta.get("_company_tagline", ""),
                        logo_url=attachments.get(meta.get("_thumbnail_id", ""), ""))
            n_list += 1
    print(f"  {n_posts} posts, {n_list} listings")


if not args.skip_wp:
    if args.wxr:
        import_wxr(args.wxr)
    else:
        try:
            import_rest()
        except Exception as e:
            print(f"\nCouldn't read the WordPress REST API ({e}).\nExport the site instead (WordPress admin > Tools > Export > All content) and run again with --wxr <file>.\n")
            sys.exit(1)

# blog posts must not clash with directory URLs
for c in content:
    if c["type"] == "post" and c["path"].strip("/").split("/")[0] in SECTOR_SLUGS | {"locations", "business", "sectors", "search", "account"}:
        wp_report.append(f"post {c['path']} clashes with a directory URL: moved to /blog{c['path']} with a redirect")
        redirects.append({"from": c["path"], "to": f"/blog{c['path']}"})
        c["path"] = f"/blog{c['path']}"

# ---------------------------------------------------------------- write

json.dump(site, open(f"{OUT}/site.json", "w"), indent=1, ensure_ascii=False)
json.dump(content, open(f"{OUT}/content.json", "w"), indent=1, ensure_ascii=False)
json.dump(shared, open(f"{OUT}/shared.json", "w"), indent=1, ensure_ascii=False)
json.dump(redirects, open(f"{OUT}/redirects.json", "w"), indent=1, ensure_ascii=False)
json.dump(media_meta, open(f"{OUT}/media.json", "w"), indent=1)
# every old WordPress URL, to check after go-live: node scripts/check-urls.mjs https://www.helpmesearch.co.uk import-data/helpmesearch/old-urls.txt
old = ["/", "/blog", "/how-it-works", "/add-your-listing", "/tos", "/listing-category/window-cleaners", "/listing-category/accountants"]
old += [c["path"] for c in content if c["type"] == "post" and c["status"] == "published"]
old += sorted({f"/category/{x['slug']}" for c in content if c["type"] == "post" for x in c["categories"]})
old += [f"/listing/{l['slug']}" for l in listings] + [r["from"] for r in redirects]
open(f"{OUT}/old-urls.txt", "w").write("\n".join(dict.fromkeys(old)) + "\n")

json.dump({"sectors": SECTORS, "places": PLACES, "listings": listings}, open(f"{OUT}/directory.json", "w"), ensure_ascii=False)

posts = sum(1 for c in content if c["type"] == "post")
print(f"\nWrote {OUT}")
print(f"  {len(content) - posts} pages, {posts} posts, {len(SECTORS)} sectors, {len(PLACES)} places, {len(listings)} listings, {len(media_meta)} media files, {len(redirects)} redirects")
if wp_report:
    open(f"{OUT}/report.txt", "w").write("\n".join(wp_report) + "\n")
    print(f"  {len(wp_report)} notes in report.txt, e.g.:")
    for line in wp_report[:8]:
        print(f"   - {line}")
