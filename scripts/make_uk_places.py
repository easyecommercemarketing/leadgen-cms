#!/usr/bin/env python3
"""
Builds scripts/uk_places.json: every UK town and city with 5,000+ people (GeoNames, CC BY 4.0),
with an approximate county and region taken from the nearest known town in accountants_data.AREAS.

  pip install geonamescache
  python3 scripts/make_uk_places.py

Only needed to refresh the list. Counties near borders can be wrong: fix them in the CMS (Directory → Places).
"""
import json, math, os, re, sys, unicodedata
import geonamescache

sys.path.insert(0, os.path.dirname(__file__))
from accountants_data import AREAS

NATION = {"ENG": "England", "SCT": "Scotland", "WLS": "Wales", "NIR": "Northern Ireland"}

# Teesside is ceremonially North Yorkshire / County Durham but in the North East region
FIXES = {
    "Middlesbrough": ("North Yorkshire", "North East"),
    "Redcar": ("North Yorkshire", "North East"),
    "Guisborough": ("North Yorkshire", "North East"),
    "Thornaby-on-Tees": ("North Yorkshire", "North East"),
    "Saltburn-by-the-Sea": ("North Yorkshire", "North East"),
    "Eston": ("North Yorkshire", "North East"),
    "Ingleby Barwick": ("North Yorkshire", "North East"),
    "Yarm": ("North Yorkshire", "North East"),
}


def slugify(s):
    s = unicodedata.normalize("NFKD", s).encode("ascii", "ignore").decode()
    s = s.lower().replace("&", " and ")
    return re.sub(r"[^a-z0-9]+", "-", s).strip("-")


gc = geonamescache.GeonamesCache(min_city_population=5000)
cities = [c for c in gc.get_cities().values() if c["countrycode"] == "GB" and c["admin1code"] in NATION]

# anchor towns with a known county and region
REGION_NATION = {"Wales": "WLS", "Scotland": "SCT", "Northern Ireland": "NIR"}
by_name = {}  # (name, nation) -> biggest match
for c in cities:
    k = (c["name"], c["admin1code"])
    if k not in by_name or c["population"] > by_name[k]["population"]:
        by_name[k] = c
ALIASES = {"Newcastle upon Tyne": "Newcastle upon Tyne", "Hull": "Kingston upon Hull", "Derry": "Londonderry", "Stoke-on-Trent": "Stoke-on-Trent"}
anchors = []
for county, region, towns in AREAS:
    for t in towns or [county]:
        nation = REGION_NATION.get(region, "ENG")
        g = by_name.get((ALIASES.get(t, t), nation)) or by_name.get((t, nation))
        if g:
            if t in ("Middlesbrough", "Redcar"):
                region = "North East"
            anchors.append((g["latitude"], g["longitude"], county, region, g["admin1code"]))

def nearest(lat, lng, nation):
    k = math.cos(math.radians(lat))
    best = None
    for a in anchors:
        if a[4] != nation:
            continue
        d = (a[0] - lat) ** 2 + ((a[1] - lng) * k) ** 2
        if best is None or d < best[0]:
            best = (d, a)
    return best[1] if best else None

out, seen = [], {}
for c in sorted(cities, key=lambda c: -c["population"]):
    name = c["name"]
    a = nearest(c["latitude"], c["longitude"], c["admin1code"])
    county, region = (a[2], a[3]) if a else ("", NATION[c["admin1code"]])
    if name in FIXES:
        county, region = FIXES[name]
    # GeoNames sometimes lists a town twice (town and its centre): skip a same-named place within 5 km
    k = math.cos(math.radians(c["latitude"]))
    if any(o["name"] == name and ((o["lat"] - c["latitude"]) ** 2 + ((o["lng"] - c["longitude"]) * k) ** 2) ** 0.5 * 111 < 5 for o in out):
        continue
    slug = slugify(name)
    if slug in seen:  # e.g. two Newports: the smaller one gets its county in the URL
        slug = f"{slug}-{slugify(county or NATION[c['admin1code']])}"
        if slug in seen:
            continue
    seen[slug] = 1
    out.append({"name": name, "slug": slug, "county": county, "region": region,
                "lat": round(c["latitude"], 5), "lng": round(c["longitude"], 5), "population": c["population"]})

dst = os.path.join(os.path.dirname(__file__), "uk_places.json")
json.dump(out, open(dst, "w"), ensure_ascii=False, separators=(",", ":"))
print(f"{len(out)} places → {dst}")
