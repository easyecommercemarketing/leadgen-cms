#!/usr/bin/env python3
"""
Finds real local businesses on OpenStreetMap and adds them to Help Me Search as free, unclaimed listings.

  py scripts/find_businesses.py --towns "Middlesbrough,Stockton-on-Tees,Redcar"
  py scripts/find_businesses.py --county "North Yorkshire" --sectors plumbers,electricians
  py scripts/find_businesses.py --top 50                      # the 50 biggest towns
  py scripts/find_businesses.py --region "North East" --api https://cms.easyecommercemarketing.com

Without --api it only writes a CSV to review (import-data/found/<name>/businesses.csv) and the import data.
With --api it imports straight after (same login as import.mjs: CF_ACCESS_CLIENT_ID / CF_ACCESS_CLIENT_SECRET).

Why OpenStreetMap: its data is open (ODbL), so it can be reused with a credit, which the site shows wherever
the data appears. Copying Google Maps, Yell or other directories breaks their terms.

Safe to re-run: listings are matched on their OpenStreetMap id. A listing a business has claimed is never
touched, a business already listed under the same name in the same town is skipped, and a listing you
delete in the CMS is never added again.

Needs only Python 3 and requests:  py -m pip install requests
"""
import argparse, csv, json, math, os, re, subprocess, sys, time, unicodedata
from collections import Counter

HERE = os.path.dirname(os.path.abspath(__file__))
ap = argparse.ArgumentParser(description="Find businesses on OpenStreetMap for Help Me Search")
g = ap.add_argument_group("which towns (pick one)")
g.add_argument("--towns", help='comma-separated town names, e.g. "Middlesbrough,Redcar"')
g.add_argument("--county", help='every town in a county, e.g. "North Yorkshire"')
g.add_argument("--region", help='every town in a region, e.g. "North East", "Scotland"')
g.add_argument("--top", type=int, help="the N biggest towns")
ap.add_argument("--sectors", help="only these sector slugs, comma-separated (default: all that OpenStreetMap can find)")
ap.add_argument("--include-chains", action="store_true", help="also add national chains (Costa, Halfords...). Off by default: the directory is for local businesses")
ap.add_argument("--pending", action="store_true", help="add as pending, so you approve each one in the CMS before it shows")
ap.add_argument("--new-only", action="store_true", help="don't refresh listings added by an earlier run")
ap.add_argument("--api", help="CMS URL: import straight away after finding")
ap.add_argument("--site", default="helpmesearch", help="site slug in the CMS")
ap.add_argument("--overpass", default="https://overpass-api.de/api/interpreter", help="OpenStreetMap Overpass API endpoint")
ap.add_argument("--name", help="name for the output folder (default from the towns)")
ap.add_argument("--fresh", action="store_true", help="ignore cached OpenStreetMap answers from earlier runs")
args = ap.parse_args()


def slugify(s):
    s = unicodedata.normalize("NFKD", s).encode("ascii", "ignore").decode()
    s = s.lower().replace("&", " and ")
    return re.sub(r"[^a-z0-9]+", "-", s).strip("-")[:120]


PLACES = json.load(open(os.path.join(HERE, "uk_places.json")))

# ---------------------------------------------------------------- which towns

if args.towns:
    want = [t.strip().lower() for t in args.towns.split(",") if t.strip()]
    towns = []
    for w in want:
        hits = [p for p in PLACES if p["name"].lower() == w or p["slug"] == slugify(w)]
        if not hits:
            near = [p["name"] for p in PLACES if w[:4] in p["name"].lower()][:6]
            sys.exit(f'No town called "{w}". Did you mean: {", ".join(near) or "?"}')
        towns.append(max(hits, key=lambda p: p["population"]))
elif args.county:
    towns = [p for p in PLACES if p["county"].lower() == args.county.lower()]
elif args.region:
    towns = [p for p in PLACES if p["region"].lower() == args.region.lower()]
elif args.top:
    towns = sorted(PLACES, key=lambda p: -p["population"])[: args.top]
else:
    ap.error("say which towns: --towns, --county, --region or --top")
if not towns:
    counties = sorted({p["county"] for p in PLACES if p["county"]})
    sys.exit("No towns matched. Counties include: " + ", ".join(counties[:40]) + " …")
print(f"{len(towns)} towns: {', '.join(t['name'] for t in towns[:12])}{' …' if len(towns) > 12 else ''}")

# ---------------------------------------------------------------- OpenStreetMap tags → sectors
# Each rule: (sector name, key, values, extra condition). First match wins, so specific rules come first.
# Sector names must match the sectors in build_helpmesearch.py (slugs are made from them the same way).

def t(tags, k):
    return (tags.get(k) or "").strip()

RULES = [
    ("Barbers", "shop", {"barber"}, None),
    ("Barbers", "shop", {"hairdresser"}, lambda x: t(x, "hairdresser") in ("barber", "men") or "barber" in t(x, "name").lower()),
    ("Hairdressers", "shop", {"hairdresser"}, None),
    ("Nail Salons", "shop", {"nails"}, None),
    ("Nail Salons", "shop", {"beauty"}, lambda x: t(x, "beauty") == "nails"),
    ("Beauty Salons", "shop", {"beauty", "cosmetics"}, lambda x: t(x, "shop") == "beauty"),
    ("Tattoo Studios", "shop", {"tattoo"}, None),
    ("Massage Therapists", "shop", {"massage"}, None),
    ("Plumbers", "craft", {"plumber"}, None),
    ("Electricians", "craft", {"electrician"}, None),
    ("Gas Engineers", "craft", {"hvac", "heating_engineer", "gas_fitter"}, None),
    ("Builders", "craft", {"builder"}, None),
    ("Roofers", "craft", {"roofer"}, None),
    ("Painters and Decorators", "craft", {"painter", "decorator"}, None),
    ("Joiners and Carpenters", "craft", {"carpenter", "joiner"}, None),
    ("Plasterers", "craft", {"plasterer"}, None),
    ("Locksmiths", "craft", {"locksmith"}, None),
    ("Locksmiths", "shop", {"locksmith"}, None),
    ("Kitchen Fitters", "shop", {"kitchen"}, None),
    ("Bathroom Fitters", "shop", {"bathroom_furnishing", "bathroom"}, None),
    ("Tilers", "craft", {"tiler"}, None),
    ("Tilers", "shop", {"tiles"}, None),
    ("Flooring Specialists", "shop", {"flooring", "carpet"}, None),
    ("Flooring Specialists", "craft", {"floorer"}, None),
    ("Window and Door Fitters", "craft", {"window_construction"}, None),
    ("Window and Door Fitters", "shop", {"windows", "doors"}, None),
    ("Glaziers", "craft", {"glaziery", "glazier"}, None),
    ("Scaffolders", "craft", {"scaffolder"}, None),
    ("Fencing", "craft", {"fencer"}, None),
    ("Window Cleaners", "craft", {"window_cleaner"}, None),
    ("Cleaners", "craft", {"cleaning"}, None),
    ("Cleaners", "office", {"cleaning"}, None),
    ("Gardeners", "craft", {"gardener"}, None),
    ("Landscapers", "craft", {"landscaper"}, None),
    ("Tree Surgeons", "craft", {"tree_surgeon", "arborist"}, None),
    ("Pest Control", "office", {"pest_control"}, None),
    ("Pest Control", "craft", {"pest_control"}, None),
    ("Removals", "office", {"moving_company", "removals"}, None),
    ("Skip Hire", "office", {"skip_hire"}, None),
    ("Accountants", "office", {"accountant", "tax_advisor"}, None),
    ("Solicitors", "office", {"lawyer", "solicitor"}, None),
    ("Estate Agents", "office", {"estate_agent"}, None),
    ("Mortgage Brokers", "office", {"mortgage_broker"}, None),
    ("Financial Advisers", "office", {"financial_advisor", "financial"}, None),
    ("Insurance Brokers", "office", {"insurance"}, None),
    ("Architects", "office", {"architect"}, None),
    ("Surveyors", "office", {"surveyor"}, None),
    ("Recruitment Agencies", "office", {"employment_agency", "recruitment"}, None),
    ("Translators", "office", {"translator"}, None),
    ("Marketing Agencies", "office", {"advertising_agency", "marketing"}, None),
    ("IT Support", "office", {"it"}, None),
    ("IT Support", "shop", {"computer"}, None),
    ("Printers", "shop", {"copyshop", "printing"}, None),
    ("Printers", "craft", {"printer"}, None),
    ("Photographers", "craft", {"photographer"}, None),
    ("Photographers", "shop", {"photo_studio"}, None),
    ("Sign Makers", "craft", {"signmaker"}, None),
    ("Dentists", "amenity", {"dentist"}, None),
    ("Dentists", "healthcare", {"dentist"}, None),
    ("Opticians", "shop", {"optician"}, None),
    ("Opticians", "healthcare", {"optometrist"}, None),
    ("Physiotherapists", "healthcare", {"physiotherapist"}, None),
    ("Chiropractors", "healthcare", {"chiropractor"}, None),
    ("Chiropractors", "healthcare:speciality", {"chiropractic"}, None),
    ("Podiatrists", "healthcare", {"podiatrist"}, None),
    ("Counsellors", "healthcare", {"psychotherapist", "counselling"}, None),
    ("Gyms", "leisure", {"fitness_centre"}, None),
    ("Care Services", "social_facility", {"nursing_home", "assisted_living"}, None),
    ("Car Body Repairs", "shop", {"car_repair"}, lambda x: "body" in t(x, "car_repair") or t(x, "service:vehicle:body_repair") == "yes"),
    ("Mechanics", "shop", {"car_repair"}, None),
    ("Tyre Fitters", "shop", {"tyres"}, None),
    ("Car Valeting", "amenity", {"car_wash"}, None),
    ("Driving Instructors", "amenity", {"driving_school"}, None),
    ("Taxis", "office", {"taxi"}, None),
    ("Taxis", "shop", {"taxi"}, None),
    ("Car Dealers", "shop", {"car"}, None),
    ("Restaurants", "amenity", {"restaurant"}, None),
    ("Takeaways", "amenity", {"fast_food"}, None),
    ("Cafes", "amenity", {"cafe"}, None),
    ("Pubs", "amenity", {"pub", "bar"}, None),
    ("Caterers", "craft", {"caterer"}, None),
    ("Bakeries", "shop", {"bakery"}, None),
    ("Florists", "shop", {"florist"}, None),
    ("Hotels and B&Bs", "tourism", {"hotel", "guest_house"}, None),
    ("Vets", "amenity", {"veterinary"}, None),
    ("Dog Groomers", "shop", {"pet_grooming"}, None),
    ("Kennels and Catteries", "amenity", {"animal_boarding"}, None),
    ("Nurseries", "amenity", {"kindergarten", "childcare"}, None),
    ("Music Teachers", "amenity", {"music_school"}, None),
]
only = {s.strip() for s in args.sectors.split(",")} if args.sectors else None
if only:
    known = {slugify(r[0]) for r in RULES}
    bad = only - known
    if bad:
        sys.exit(f"Unknown or unsupported sectors: {', '.join(sorted(bad))}. OpenStreetMap can find: {', '.join(sorted(known))}")
    RULES = [r for r in RULES if slugify(r[0]) in only]


def sector_for(tags):
    for name, key, values, cond in RULES:
        if t(tags, key) in values and (cond is None or cond(tags)):
            return name
    return None


def overpass_query(lat, lng, radius):
    by_key = {}
    for _, key, values, _ in RULES:
        by_key.setdefault(key, set()).update(values)
    parts = "".join(f'nwr(around:{radius},{lat},{lng})["{k}"~"^({"|".join(sorted(v))})$"]["name"];' for k, v in sorted(by_key.items()))
    return f"[out:json][timeout:180];({parts});out center tags;"


# ---------------------------------------------------------------- fetching (cached, polite)

OUT = os.path.join(HERE, "..", "import-data", "found", args.name or slugify(args.towns or args.county or args.region or f"top-{args.top}"))
os.makedirs(os.path.join(OUT, "cache"), exist_ok=True)
import requests

session = requests.Session()
session.headers["User-Agent"] = "HelpMeSearch-directory-import/1.0 (https://www.helpmesearch.co.uk)"


def fetch(town):
    cache = os.path.join(OUT, "cache", f"{town['slug']}.json")
    if os.path.exists(cache) and not args.fresh and time.time() - os.path.getmtime(cache) < 14 * 86400:
        return json.load(open(cache))
    pop = town["population"]
    radius = 2500 if pop < 15000 else 4000 if pop < 50000 else 6000 if pop < 150000 else 9000 if pop < 500000 else 14000
    q = overpass_query(town["lat"], town["lng"], radius)
    for attempt in range(6):
        try:
            r = session.post(args.overpass, data={"data": q}, timeout=240)
            if r.status_code == 200:
                data = r.json()
                json.dump(data, open(cache, "w"))
                return data
            wait = 30 * (attempt + 1) if r.status_code in (429, 504) else 10
            print(f"    OpenStreetMap busy (HTTP {r.status_code}), waiting {wait}s…")
        except Exception as e:
            wait = 15 * (attempt + 1)
            print(f"    {e.__class__.__name__}, waiting {wait}s…")
        time.sleep(wait)
    print(f"    gave up on {town['name']} for now: re-run later and it carries on")
    return None


# ---------------------------------------------------------------- tidying

DAYS = {"Mo": "Mon", "Tu": "Tue", "We": "Wed", "Th": "Thu", "Fr": "Fri", "Sa": "Sat", "Su": "Sun", "PH": "Bank holidays"}


def hours_text(oh):
    """'Mo-Fr 08:00-17:00; Sa 09:00-12:00' → one readable line per rule."""
    if not oh or len(oh) > 250:
        return ""
    if oh.strip() == "24/7":
        return "Open 24 hours"
    lines = []
    for part in oh.split(";"):
        part = part.strip()
        if not part:
            continue
        part = re.sub(r"\b(Mo|Tu|We|Th|Fr|Sa|Su|PH)\b", lambda m: DAYS[m.group(1)], part)
        part = part.replace("-", "–").replace(" off", " closed").replace(",", ", ")
        lines.append(part)
    return "\n".join(lines)


def clean_url(u):
    u = (u or "").strip().split(";")[0].strip()
    if not u:
        return ""
    if not re.match(r"^https?://", u, re.I):
        u = "https://" + u
    return u if re.match(r"^https?://[^/\s]+\.[^/\s]+", u) else ""


def clean_phone(p):
    p = (p or "").split(";")[0].strip()
    digits = re.sub(r"\D", "", p)
    if digits.startswith("44") and len(digits) >= 11:
        digits = "0" + digits[2:]
    if not (10 <= len(digits) <= 11 and digits.startswith("0")):
        return ""
    # UK-style spacing: 01642 123456 / 020 7946 0000 / 07700 900123
    if digits.startswith(("020", "023", "024", "028", "029")):
        return f"{digits[:3]} {digits[3:7]} {digits[7:]}"
    return f"{digits[:5]} {digits[5:]}"


def clean_email(e):
    e = (e or "").split(";")[0].strip().lower()
    return e if re.match(r"^[^@\s]+@[^@\s]+\.[^@\s]+$", e) else ""


def nice_name(n):
    n = re.sub(r"\s+", " ", n).strip()
    return n.title() if n.isupper() and len(n) > 4 else n  # SHOUTY NAMES → Shouty Names


GRID = {}
for p in PLACES:
    GRID.setdefault((round(p["lat"]), round(p["lng"])), []).append(p)


def nearest_place(lat, lng):
    k = math.cos(math.radians(lat))
    best, bd = None, 1e9
    for dl in (-1, 0, 1):
        for dg in (-1, 0, 1):
            for p in GRID.get((round(lat) + dl, round(lng) + dg), []):
                d = ((p["lat"] - lat) ** 2 + ((p["lng"] - lng) * k) ** 2) ** 0.5 * 111
                if d < bd:
                    best, bd = p, d
    return best if bd < 15 else None


def is_closed(tags):
    if any(k.startswith(("disused:", "abandoned:", "was:", "demolished:")) for k in tags):
        return True
    return t(tags, "opening_hours").lower() in ("closed", "off") or t(tags, "disused") == "yes"


# ---------------------------------------------------------------- run

found, seen, why = [], set(), Counter()
for i, town in enumerate(towns, 1):
    print(f"[{i}/{len(towns)}] {town['name']}")
    data = fetch(town)
    if data is None:
        continue
    for el in data.get("elements", []):
        tags = el.get("tags", {})
        ext = f"osm:{el['type']}/{el['id']}"
        if ext in seen:
            continue
        seen.add(ext)
        name = nice_name(t(tags, "name"))
        if not re.search(r"[A-Za-z]{2}", name):
            why["no usable name"] += 1
            continue
        if is_closed(tags):
            why["closed"] += 1
            continue
        if not args.include_chains and (t(tags, "brand") or t(tags, "brand:wikidata")):
            why["chain"] += 1
            continue
        sector = sector_for(tags)
        if not sector:
            why["no matching sector"] += 1
            continue
        lat = el.get("lat") or (el.get("center") or {}).get("lat")
        lng = el.get("lon") or (el.get("center") or {}).get("lon")
        place = nearest_place(lat, lng) if lat and lng else None
        if not place:
            why["no nearby town"] += 1
            continue
        street = " ".join(x for x in (t(tags, "addr:housenumber"), t(tags, "addr:street")) if x) or t(tags, "addr:place")
        found.append({
            "external_id": ext,
            "slug": slugify(f"{name} {place['slug']}"),
            "name": name,
            "sector": slugify(sector),
            "place": place["slug"],
            "address": street[:160],
            "postcode": t(tags, "addr:postcode").upper()[:10],
            "phone": clean_phone(t(tags, "phone") or t(tags, "contact:phone")),
            "email": clean_email(t(tags, "email") or t(tags, "contact:email")),
            "website": clean_url(t(tags, "website") or t(tags, "contact:website") or t(tags, "url")),
            "hours": hours_text(t(tags, "opening_hours"))[:600],
            "description": t(tags, "description")[:1000],
            "status": "pending" if args.pending else "published",
            "_sector_name": sector,
            "_town": place["name"],
        })
    time.sleep(1 if os.path.exists(os.path.join(OUT, "cache", f"{town['slug']}.json")) and not args.fresh else 3)

# ---------------------------------------------------------------- write

found.sort(key=lambda x: (x["_town"], x["_sector_name"], x["name"]))
with open(os.path.join(OUT, "businesses.csv"), "w", newline="", encoding="utf-8-sig") as f:
    w = csv.writer(f)
    w.writerow(["Name", "Sector", "Town", "Address", "Postcode", "Phone", "Email", "Website", "OpenStreetMap"])
    for x in found:
        w.writerow([x["name"], x["_sector_name"], x["_town"], x["address"], x["postcode"], x["phone"], x["email"], x["website"],
                    f"https://www.openstreetmap.org/{x['external_id'][4:]}"])
listings = [{k: v for k, v in x.items() if not k.startswith("_")} for x in found]
json.dump({"listings": listings, **({"mode": "new_only"} if args.new_only else {})}, open(os.path.join(OUT, "directory.json"), "w"), ensure_ascii=False)
json.dump({"slug": args.site, "name": "Help Me Search"}, open(os.path.join(OUT, "site.json"), "w"))

print(f"\nFound {len(found)} businesses in {len(towns)} towns → {os.path.relpath(OUT)}")
for s, n in Counter(x["_sector_name"] for x in found).most_common(12):
    print(f"  {n:>4}  {s}")
if why:
    print("Left out: " + ", ".join(f"{n} {k}" for k, n in why.most_common()))
print(f"With a phone number: {sum(1 for x in found if x['phone'])}, email: {sum(1 for x in found if x['email'])}, website: {sum(1 for x in found if x['website'])}")
print(f"\nReview: {os.path.relpath(os.path.join(OUT, 'businesses.csv'))}")

cmd = ["node", os.path.join(HERE, "import.mjs"), OUT, "--api", args.api or "<cms url>", "--only", "directory"]
if args.api:
    if not found:
        sys.exit("Nothing to import.")
    print("\nImporting…")
    sys.exit(subprocess.call(cmd))
print("Then import with:\n  " + " ".join(f'"{c}"' if " " in c else c for c in cmd))
