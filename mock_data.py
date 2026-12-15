"""
Data layer for the Predictive Route Intelligence Agent (Bay Area edition).

This is now a HYBRID layer:
  - Weather  -> LIVE via OpenWeather (needs OPENWEATHER_API_KEY)
  - News     -> LIVE via NewsAPI, scoped to the Bay Area (needs NEWSAPI_KEY)
  - Events   -> MOCKED (Ticketmaster swap documented as a next step)
  - Traffic  -> MOCKED baseline (real: Google Maps Routes API)

Every fetch function the agent sees takes a `route_id` and resolves the
route's coordinates and corridor internally, so the agent never has to carry
latitude/longitude around. That mirrors how a real system works: you don't ask
the language model to remember coordinates, you look them up from the route.

The live sources also expose a coordinate-based core (`get_weather_at`,
`get_news_for_area`) for the map app, which has no route_id: it is single-user
out of a fixed home base with an arbitrary destination. The `route_id`
functions are thin wrappers over those.

All routines are anchored to real Bay Area locations so the live weather and
news calls return real, relevant data.
"""

from __future__ import annotations

import json
import math
import os
import re
import random
from datetime import datetime, timedelta
from time import monotonic

import requests

# ---------------------------------------------------------------------------
# Seeded user routines (real Bay Area geography)
# ---------------------------------------------------------------------------

ROUTINES = {
    "alex_evening_commute": {
        "user": "Alex",
        "label": "Evening commute home",
        "origin": "Financial District, San Francisco",
        "destination": "San Mateo",
        "corridor": ["Financial District", "Mission Bay", "Chase Center", "US-101 South", "San Mateo"],
        "usual_departure": "18:00",
        "days": ["Mon", "Tue", "Wed", "Thu", "Fri"],
        "route_id": "rt_alex_home",
        "typical_duration_min": 40,
        "lat": 37.7946,   # origin, used for the weather call
        "lon": -122.3999,
        "news_area": "San Francisco",
    },
    "priya_morning_commute": {
        "user": "Priya",
        "label": "Morning commute to work",
        "origin": "Berkeley",
        "destination": "SoMa, San Francisco",
        "corridor": ["Berkeley", "I-80", "Bay Bridge", "SoMa"],
        "usual_departure": "07:30",
        "days": ["Mon", "Tue", "Wed", "Thu", "Fri"],
        "route_id": "rt_priya_work",
        "typical_duration_min": 35,
        "lat": 37.8715,
        "lon": -122.2730,
        "news_area": "Bay Bridge",
    },
    "sam_weekend_market": {
        "user": "Sam",
        "label": "Weekend farmers market run",
        "origin": "Noe Valley, San Francisco",
        "destination": "Ferry Building Marketplace",
        "corridor": ["Noe Valley", "Market Street", "Embarcadero", "Ferry Building"],
        "usual_departure": "09:30",
        "days": ["Sat", "Sun"],
        "route_id": "rt_sam_market",
        "typical_duration_min": 20,
        "lat": 37.7509,
        "lon": -122.4337,
        "news_area": "San Francisco",
    },
}


def get_routine(route_id: str) -> dict:
    for r in ROUTINES.values():
        if r["route_id"] == route_id:
            return r
    raise KeyError(f"unknown route_id: {route_id}")


# ---------------------------------------------------------------------------
# EVENTS (mocked). Keyed by route so the demo narratives stay stable even as
# the target dates float. Real replacement: Ticketmaster Discovery API.
# ---------------------------------------------------------------------------

_EVENTS_BY_ROUTE = {
    "rt_alex_home": [
        {
            "name": "Major concert at Chase Center",
            "type": "concert",
            "venue": "Chase Center",
            "area": "Chase Center",
            "start_time": "19:30",
            "expected_doors": "18:00",
            "expected_attendance": 18000,
            "distance_from_route_km": 0.5,
            "lat": 37.7680,
            "lon": -122.3874,
        },
        {
            "name": "Neighborhood book fair",
            "type": "community",
            "venue": "San Mateo Library",
            "area": "San Mateo",
            "start_time": "10:00",
            "expected_doors": "10:00",
            "expected_attendance": 300,
            "distance_from_route_km": 1.2,
            "lat": 37.5665,
            "lon": -122.3230,
        },
    ],
    "rt_priya_work": [
        {
            "name": "Weekly farmers market",
            "type": "community",
            "venue": "Downtown Berkeley",
            "area": "Berkeley",
            "start_time": "08:00",
            "expected_doors": "08:00",
            "expected_attendance": 400,
            "distance_from_route_km": 0.6,
            "lat": 37.8703,
            "lon": -122.2725,
        }
    ],
    "rt_sam_market": [
        {
            "name": "Ferry Plaza Farmers Market",
            "type": "community",
            "venue": "Ferry Building",
            "area": "Ferry Building",
            "start_time": "08:00",
            "expected_doors": "08:00",
            "expected_attendance": 500,
            "distance_from_route_km": 0.1,
            "lat": 37.7956,
            "lon": -122.3934,
        }
    ],
}


def _timing_overlaps(event_start: str, departure: str, duration_min: int) -> bool:
    """True if the event start falls within 1 hour of the commute window."""
    from datetime import datetime, timedelta
    fmt = "%H:%M"
    dep = datetime.strptime(departure, fmt)
    window_start = dep - timedelta(hours=1)
    window_end = dep + timedelta(minutes=duration_min) + timedelta(hours=1)
    evt = datetime.strptime(event_start, fmt)
    return window_start <= evt <= window_end


def get_events_near_route(route_id: str, date: str) -> list[dict]:
    """Return mocked events for this route, tagged with corridor proximity and timing."""
    routine = get_routine(route_id)
    corridor = routine["corridor"]
    events = _EVENTS_BY_ROUTE.get(route_id, [])
    out = []
    for e in events:
        on_corridor = e["area"] in corridor or e["distance_from_route_km"] <= 0.7
        timing_overlap = _timing_overlaps(
            e["start_time"], routine["usual_departure"], routine["typical_duration_min"]
        )
        out.append({**e, "date": date, "on_corridor": on_corridor, "timing_overlap": timing_overlap})
    return out


def get_alert_pins(route_id: str, date: str) -> list[dict]:
    """Shape events as map pins with a severity the frontend can color.

    red    = on the corridor AND overlapping the commute window (will affect)
    yellow = only one of the two is true (might affect)
    events matching neither are dropped: they don't belong on the map.
    """
    pins = []
    for e in get_events_near_route(route_id, date):
        both = e["on_corridor"] and e["timing_overlap"]
        either = e["on_corridor"] or e["timing_overlap"]
        if both:
            severity = "red"
        elif either:
            severity = "yellow"
        else:
            continue
        pins.append({
            "name": e["name"],
            "lat": e["lat"],
            "lon": e["lon"],
            "severity": severity,
            "start_time": e["start_time"],
            "reason": _pin_reason(e, severity),
        })
    return pins


def _pin_reason(event: dict, severity: str) -> str:
    if severity == "red":
        return f"On your route and starts near departure ({event['start_time']})."
    if event["on_corridor"]:
        return f"On your route but starts at {event['start_time']}, off your window."
    return f"Near departure ({event['start_time']}) but off your usual route."


# ---------------------------------------------------------------------------
# SINGLE-USER GPS MODEL (new)
#
# One user with a fixed home base, plus a Bay Area pool of possible
# disruptions. The frontend draws a route from HOME to a chosen destination
# and surfaces the disruptions that fall near that route. This replaces the
# per-persona model in the UI; the ROUTINES/events above are kept only for
# the agent and the /map-test page.
# ---------------------------------------------------------------------------

HOME = {"label": "Home · SoMa, San Francisco", "lat": 37.7785, "lon": -122.4056}

_DISRUPTIONS = [
    {"id": "d1", "name": "Concert at Chase Center", "type": "event",
     "lat": 37.7680, "lon": -122.3874, "time": "Doors 6:00 PM",
     "note": "18,000 attendees; heavy load around Mission Bay."},
    {"id": "d2", "name": "Giants game at Oracle Park", "type": "event",
     "lat": 37.7786, "lon": -122.3893, "time": "First pitch 7:15 PM",
     "note": "Congestion along the Embarcadero and 3rd St."},
    {"id": "d3", "name": "Bay Bridge on-ramp construction", "type": "construction",
     "lat": 37.7918, "lon": -122.3908, "time": "All day",
     "note": "Lane closures near the Bay Bridge approach."},
    {"id": "d4", "name": "Protest march, Civic Center", "type": "protest",
     "lat": 37.7797, "lon": -122.4181, "time": "Starts 4:00 PM",
     "note": "Rolling street closures around Market & Van Ness."},
    {"id": "d5", "name": "Crash on US-101 NB", "type": "incident",
     "lat": 37.7666, "lon": -122.4064, "time": "Reported 20 min ago",
     "note": "Two lanes blocked; residual delays."},
    {"id": "d6", "name": "Ferry Plaza Farmers Market", "type": "market",
     "lat": 37.7956, "lon": -122.3934, "time": "8:00 AM - 2:00 PM",
     "note": "Small, recurring; minor foot traffic on the Embarcadero."},
    {"id": "d7", "name": "Flooding on the Embarcadero", "type": "weather",
     "lat": 37.8000, "lon": -122.3980, "time": "High tide ~5:30 PM",
     "note": "King-tide ponding near Pier 7."},
]


# ---------------------------------------------------------------------------
# DISRUPTION POOL (LIVE via 511 SF Bay, falls back to the mock pool above)
#
# 511.org publishes Open511 traffic events for all major highways across the
# nine-county Bay Area. Two things drive the design here:
#
#   1. The rate limit is 60 requests/hour per token. One call returns the whole
#      region, and the frontend already filters the pool against the drawn
#      route, so we fetch once per TTL and serve every visitor from cache.
#      A 120s TTL caps us at 30 calls/hour — half the ceiling.
#   2. Coverage is highways, not surface streets. This complements the SF 311
#      civic feed (which catches blocked city streets); it does not replace it.
#
# Attribution of 511.org as the data provider is required by their terms.
# ---------------------------------------------------------------------------

_TRAFFIC_511_URL = "https://api.511.org/traffic/events"
_511_TTL_SECONDS = 120
# Bound the payload the browser has to chew through. Sorted most-severe first
# before the cut, so trimming drops the least consequential events.
_511_MAX_EVENTS = 250
_511_CACHE: dict = {"at": 0.0, "events": None}
# Why the last fetch failed, surfaced by GET /api/disruptions. Without this the
# fallback to the mock pool is completely silent: a bad token on the server
# looks identical to a working one, and the map shows invented events.
_511_LAST_ERROR: str | None = None

# Open511 event_type -> the vocabulary the UI already speaks.
_511_TYPES = {
    "CONSTRUCTION": "construction",
    "SPECIAL_EVENT": "event",
    "INCIDENT": "incident",
    "WEATHER_CONDITION": "weather",
    "ROAD_CONDITION": "road",
}
_511_SEVERITY_RANK = {"MAJOR": 0, "MODERATE": 1, "MINOR": 2, "UNKNOWN": 3}


def _511_point(geography: dict | None) -> tuple[float, float] | None:
    """One representative (lon, lat) for an event.

    Open511 geography is GeoJSON, so coordinates are [lon, lat] — the reverse
    of the (lat, lon) order used elsewhere in this module. A LineString covers
    a stretch of road; its midpoint is the fairest single point to compare
    against the route.
    """
    if not isinstance(geography, dict):
        return None
    coords = geography.get("coordinates")
    kind = (geography.get("type") or "").lower()
    try:
        if kind == "point":
            return float(coords[0]), float(coords[1])
        if kind == "linestring":
            mid = coords[len(coords) // 2]
            return float(mid[0]), float(mid[1])
        if kind == "multilinestring":
            line = coords[0]
            mid = line[len(line) // 2]
            return float(mid[0]), float(mid[1])
    except (TypeError, ValueError, IndexError, KeyError):
        return None
    return None


def _511_when(event: dict) -> str:
    """Flatten Open511's structured schedule into the one line the UI shows.

    The frontend renders `${note} (${time} · N km from route)`, so this must
    always return something readable rather than an empty string.
    """
    schedule = event.get("schedule") or {}
    intervals = schedule.get("intervals") or []
    if intervals:
        first = intervals[0]
        # Intervals are ISO "start/end"; some feeds send an object instead.
        if isinstance(first, str):
            start, _, end = first.partition("/")
        else:
            start, end = (first or {}).get("start", ""), (first or {}).get("end", "")
        now = datetime.utcnow()
        started, ends = _511_parse(start), _511_parse(end)
        # Most of this feed is months-long construction. "Started last
        # September" is useless to a driver; when it ends is the useful half.
        if started and started <= now:
            return f"Until {_511_day(ends)}" if ends else "Ongoing"
        if started:
            return f"From {_511_day(started)}"
    if schedule.get("recurring_schedules"):
        return "Recurring"
    updated = event.get("updated") or event.get("created") or ""
    return str(updated)[:16].replace("T", " ") if updated else "Ongoing"


def _511_road(event: dict) -> str:
    """The road an event sits on, e.g. "I-80"."""
    roads = event.get("roads") or []
    if roads and isinstance(roads[0], dict):
        return (roads[0].get("name") or "").strip()
    return ""


def _511_name(event: dict) -> str:
    """A short label for the alert list.

    511 headlines are a full paragraph — agency, road, direction, cross street,
    lane status and the full date range in one string. Too long for a list row,
    so the label is built from the subtype and the road, and the headline is
    kept for the detail line.
    """
    subtype = ""
    subtypes = event.get("event_subtypes") or []
    if subtypes and isinstance(subtypes[0], str):
        subtype = subtypes[0].strip()
    if not subtype:
        subtype = _511_TYPES.get((event.get("event_type") or "").upper(), "Traffic event")
    road = _511_road(event)
    label = f"{subtype} · {road}" if road else subtype
    return label[:1].upper() + label[1:]


def _511_parse(stamp: str) -> datetime | None:
    """Parse 511's ISO stamps ("2026-11-30T16:59Z"). Returns None on anything odd."""
    if not stamp:
        return None
    for fmt in ("%Y-%m-%dT%H:%MZ", "%Y-%m-%dT%H:%M:%SZ", "%Y-%m-%dT%H:%M:%S"):
        try:
            return datetime.strptime(str(stamp).strip(), fmt)
        except ValueError:
            continue
    return None


def _511_day(when: datetime | None) -> str:
    """"Nov 30" — the date is what matters for a months-long closure."""
    return when.strftime("%b %d").replace(" 0", " ") if when else "further notice"


def _511_note(event: dict) -> str:
    """The detail line. 511 sends no `description` in practice, so the headline
    carries the substance — trimmed, since it runs to a paragraph."""
    for key in ("description", "headline"):
        text = (event.get(key) or "").strip()
        if text:
            return text if len(text) <= 180 else text[:177] + "..."
    road = _511_road(event) or "the highway"
    return f"Reported on {road}."


def _redact(text: str, secret: str) -> str:
    """511 echoes the api_key back inside error URLs, so scrub it before this
    reaches a response body or a log."""
    message = str(text)
    return message.replace(secret, "<token>") if secret else message


def last_511_error() -> str | None:
    return _511_LAST_ERROR


def _fetch_511_events() -> list[dict] | None:
    """One call for the whole region. Returns None when 511 can't answer."""
    global _511_LAST_ERROR
    token = (os.environ.get("TRAFFIC_511_TOKEN") or "").strip()
    if not token:
        _511_LAST_ERROR = "TRAFFIC_511_TOKEN not set"
        return None
    # Live transit shares this token's 60/hour; it budgets around what this
    # uses, so every call is reported (see realtime.py).
    import realtime
    if not realtime.allowed("traffic"):
        _511_LAST_ERROR = "511 hourly request budget spent"
        return None
    realtime.record("traffic")
    try:
        resp = requests.get(
            _TRAFFIC_511_URL,
            # Without an explicit limit the API pages at 20, which silently
            # drops most of the region. 500 is the Open511 maximum and the
            # whole Bay Area sits well inside it (26 active events today).
            params={"api_key": token, "format": "json",
                    "limit": 500, "status": "ACTIVE"},
            timeout=15,
        )
        resp.raise_for_status()
        # The feed may carry a UTF-8 BOM, which json.loads rejects; utf-8-sig
        # strips it when present and is harmless when it isn't.
        data = json.loads(resp.content.decode("utf-8-sig"))
    except Exception as exc:
        _511_LAST_ERROR = _redact(f"{type(exc).__name__}: {exc}", token)
        return None

    events = data.get("events") if isinstance(data, dict) else data
    if not isinstance(events, list):
        _511_LAST_ERROR = "unexpected response shape (no events list)"
        return None
    _511_LAST_ERROR = None

    events.sort(key=lambda e: _511_SEVERITY_RANK.get(
        (e.get("severity") or "UNKNOWN").upper(), 3))

    pool = []
    for event in events[:_511_MAX_EVENTS]:
        point = _511_point(event.get("geography"))
        if not point:
            continue  # nothing to match against a route
        lon, lat = point
        severity = (event.get("severity") or "UNKNOWN").upper()
        pool.append({
            "id": str(event.get("id") or f"511-{len(pool)}"),
            "name": _511_name(event),
            "type": _511_TYPES.get((event.get("event_type") or "").upper(), "incident"),
            "lat": round(lat, 6),
            "lon": round(lon, 6),
            "time": _511_when(event),
            "note": _511_note(event),
            # 511's own impact rating. The frontend derives red/yellow from
            # distance and overwrites `severity`, so this rides under its own
            # key — available to weight alerts by real impact later.
            "impact": severity,
            "source": "511.org",
        })
    return pool


def get_disruptions() -> list[dict]:
    """The Bay Area pool of possible disruptions.

    Live from 511 SF Bay when `TRAFFIC_511_TOKEN` is set, else the mock pool.
    A failed fetch serves the last good response if one is cached, and the mock
    pool otherwise — a dead upstream degrades the feed, it never empties the map.
    """
    global _511_LAST_ERROR
    if not (os.environ.get("TRAFFIC_511_TOKEN") or "").strip():
        _511_LAST_ERROR = "TRAFFIC_511_TOKEN not set"
        return [dict(d) for d in _DISRUPTIONS]

    cached = _511_CACHE.get("events")
    if cached is not None and (monotonic() - _511_CACHE["at"]) < _511_TTL_SECONDS:
        return [dict(d) for d in cached]

    fresh = _fetch_511_events()
    if fresh is not None:
        _511_CACHE["events"] = fresh
        _511_CACHE["at"] = monotonic()
        return [dict(d) for d in fresh]
    if cached is not None:
        return [dict(d) for d in cached]  # stale beats empty
    return [dict(d) for d in _DISRUPTIONS]


# ---------------------------------------------------------------------------
# CIVIC / MOBILITY EVENTS (LIVE, SF 311 open data)
#
# The single "what's happening" source, fed by SF's real 311 cases, filtered
# to categories that affect how you move through an area. Two views consume
# this: the GPS (events near your route) and the Area Feed (events near a
# place). No database yet — fetched live, like weather/news/meters.
# ---------------------------------------------------------------------------

# data.sfgov.org now 301s here; a redirected request carrying $select comes
# back 403, so both DataSF calls address the new domain directly.
_SF311_URL = "https://data.sf.gov/resource/vw6y-z8j6.json"

# 311 service_name -> (friendly type, icon, base severity).
# Deliberately narrow: only categories that actually block or obstruct the way.
# The 311 firehose (streetlights, graffiti, tree work, etc.) is intentionally
# excluded — it's noise, not something that affects a drive.
#
# Despite the name, open "Blocked Street and Sidewalk" cases are blocked
# sidewalks and blocked parking spaces (October 2026: 272 and 24 of 296; no
# other subtype). None closes a traffic lane, so they are notes, never risk:
# shown as "nearby", never red. They used to be red, which put "Risk: high"
# on trips past a sandwich board.
_MOBILITY_CATEGORIES = {
    "Blocked Street and Sidewalk": ("Blocked street or sidewalk", "🚧", "yellow"),
}
# The honest label for each subtype seen in the data.
_311_SUBTYPE_LABELS = {
    "blocked_sidewalk": "Blocked sidewalk",
    "blocked_parking_space_or_strip": "Blocked parking space",
}


def get_civic_events(lat: float, lon: float, radius: int = 1500,
                     days: int = 21, limit: int = 60) -> dict:
    """Live civic/mobility events near a point, from SF 311 open data."""
    since = (datetime.utcnow() - timedelta(days=days)).strftime("%Y-%m-%dT00:00:00")
    names = "','".join(_MOBILITY_CATEGORIES.keys())
    where = (f"within_circle(point,{lat},{lon},{radius}) "
             f"AND requested_datetime > '{since}' "
             f"AND status_description = 'Open' "  # active only — resolved reports aren't relevant
             f"AND service_name in('{names}')")
    params = {
        "$where": where,
        "$select": "service_name,service_subtype,status_description,requested_datetime,address,lat,long",
        "$order": "requested_datetime DESC",
        "$limit": limit,
    }
    try:
        resp = requests.get(_SF311_URL, params=params, timeout=15)
        resp.raise_for_status()
        rows = resp.json()
    except Exception as exc:
        return {"error": f"311 fetch failed: {exc}", "events": []}

    events = []
    for r in rows:
        try:
            la, lo = float(r["lat"]), float(r["long"])
        except (KeyError, TypeError, ValueError):
            continue
        cat = r.get("service_name", "")
        label, icon, severity = _MOBILITY_CATEGORIES.get(cat, ("Civic report", "•", "yellow"))
        status = (r.get("status_description") or "").strip()
        raw_subtype = (r.get("service_subtype") or "").strip().lower()
        label = _311_SUBTYPE_LABELS.get(raw_subtype, label)
        subtype = raw_subtype.replace("_", " ")
        detail = subtype if subtype and subtype not in ("other", label.lower()) and raw_subtype not in _311_SUBTYPE_LABELS else ""
        events.append({
            "name": label,               # friendly, e.g. "Blocked way"
            "detail": detail,            # cleaned subtype when meaningful
            "category": label,
            "icon": icon,
            "severity": severity,
            "status": status or "Unknown",
            "time": (r.get("requested_datetime") or "")[:10],
            "address": r.get("address") or "",
            "lat": round(la, 6),
            "lon": round(lo, 6),
        })
    return {"events": events}


# ---------------------------------------------------------------------------
# PARKING — real metered streets (DataSF)
#
# Meter locations are real (every SFMTA meter). Nothing here predicts how full
# a street is or how safe it is: no live curb-occupancy feed exists, and the
# earlier invented "availability" and "break-in risk" looked like data while
# being derived from the letters of the street name. They were removed rather
# than shown. Real break-in data (SFPD incident reports) is the path back.
# ---------------------------------------------------------------------------

def street_case(name: str) -> str:
    """DataSF street names arrive in capitals ("04TH ST", "MISSION BAY BLVD
    SOUTH"). str.title() turns "04TH" into "04Th"; numbered streets read
    "4th St" on every sign."""
    words = []
    for word in (name or "").split():
        ordinal = re.fullmatch(r"0*(\d+)(ST|ND|RD|TH)", word.upper())
        words.append(f"{ordinal.group(1)}{ordinal.group(2).lower()}" if ordinal else word.capitalize())
    return " ".join(words)


_METERS_URL = "https://data.sf.gov/resource/8vzz-qzz9.json"


_METER_POLICIES_URL = "https://data.sf.gov/resource/qq7v-hds4.json"
_POLICY_DAYS = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"]


def get_metered_streets(lat: float, lon: float, radius: int = 350, max_streets: int = 6,
                        when: datetime | None = None) -> dict:
    """Real metered street parking near a point, from SF's DataSF open data.

    Locations are real (every SFMTA meter), grouped by street, and each street
    carries the meter rules in force at `when` (default now): paid until what
    time and with what limit, or free.

    Nothing here says how full a street gets. Two ways of deriving it from the
    city's meter payments were tried and failed a sanity check — the share of
    meters being paid put Valencia St on a Saturday afternoon at 7 %, level
    with a quiet block, and the hourly price paid rated Hayes Valley on a
    Saturday as cheap. A wrong "easy to park" is worse than none.
    """
    params = {
        # Only spaces an ordinary car can use. The file also holds meters that
        # are switched off (flag U) and ones reserved by cap colour: yellow
        # and red for loading, black for motorcycles. Counting those all
        # showed hundreds of "spaces" downtown that nobody could park in.
        "$where": (f"within_circle(shape,{lat},{lon},{radius}) AND on_offstreet_type='ON' "
                   "AND active_meter_flag in('M','T','P') AND cap_color in('Grey','Green')"),
        "$select": "street_name,latitude,longitude,post_id",
        "$limit": 800,
    }
    try:
        resp = requests.get(_METERS_URL, params=params, timeout=15)
        resp.raise_for_status()
        rows = resp.json()
    except Exception as exc:
        return {"error": f"meter fetch failed: {exc}", "streets": []}

    groups: dict[str, list[tuple[float, float]]] = {}
    posts: dict[str, list[str]] = {}
    for r in rows:
        try:
            la, lo = float(r["latitude"]), float(r["longitude"])
        except (KeyError, TypeError, ValueError):
            continue
        name = r.get("street_name") or "Unknown"
        groups.setdefault(name, []).append((lo, la))
        if r.get("post_id"):
            posts.setdefault(name, []).append(r["post_id"])

    top = sorted(groups.items(), key=lambda kv: len(kv[1]), reverse=True)[:max_streets]
    rules = _meter_rules([p for name, _ in top for p in posts.get(name, [])[:60]], when or _pacific_now())
    streets = []
    for name, pts in top:
        clon = sum(p[0] for p in pts) / len(pts)
        clat = sum(p[1] for p in pts) / len(pts)
        streets.append({
            "street": street_case(name),
            "count": len(pts),
            "lat": round(clat, 6),
            "lon": round(clon, 6),
            "note": "Metered — paid street parking",
            "rules": _street_rule([rules[p] for p in posts.get(name, []) if p in rules]),
            "meters": [[round(lo, 6), round(la, 6)] for lo, la in pts[:40]],
        })
    return {"streets": streets}


def _street_rule(found: list[dict]) -> dict | None:
    """One line for a street whose meters may differ: the commonest rule, and
    "some spaces differ" when a good share of them say something else."""
    if not found:
        return None
    counts: dict[str, int] = {}
    for rule in found:
        counts[rule["text"]] = counts.get(rule["text"], 0) + 1
    text, n = max(counts.items(), key=lambda kv: kv[1])
    rule = next(f for f in found if f["text"] == text)
    return {**rule, "varies": n < 0.75 * len(found)}


def _pacific_now() -> datetime:
    try:
        from zoneinfo import ZoneInfo
        return datetime.now(ZoneInfo("America/Los_Angeles")).replace(tzinfo=None)
    except Exception:
        return datetime.now()


def _meter_rules(post_ids: list[str], when: datetime) -> dict[str, dict]:
    """The rule in force at `when` for each meter, from SFMTA's Meter Policies
    (updated daily): `{"paid": bool, "text": "Paid until 10 PM · 4 h limit"}`.
    A meter with no answer is simply left out."""
    if not post_ids:
        return {}
    quoted = ",".join("'" + p.replace("'", "") + "'" for p in post_ids)
    stamp = when.strftime("%Y-%m-%dT%H:%M:%S")
    try:
        resp = requests.get(_METER_POLICIES_URL, timeout=15, params={
            "$where": (f"postid in({quoted}) AND dayofweek='{_POLICY_DAYS[when.weekday()]}' "
                       f"AND startdate <= '{stamp}' AND enddate > '{stamp}'"),
            "$select": "postid,starttime,endtime,scheduletype,timelimitminutes", "$limit": 5000})
        resp.raise_for_status()
        rows = resp.json()
    except Exception:
        return {}
    by_post: dict[str, list[dict]] = {}
    for r in rows:
        by_post.setdefault(r.get("postid"), []).append(r)
    return {post: rule for post, periods in by_post.items() if (rule := meter_rule_at(periods, when))}


def _minutes(clock: str) -> int:
    hours, _, mins = (clock or "0:00").partition(":")
    return int(hours) * 60 + int(mins or 0)


def _clock_text(minutes: int) -> str:
    if minutes >= 24 * 60:
        return "midnight"
    hour, minute = divmod(minutes, 60)
    return f"{hour % 12 or 12}{f':{minute:02d}' if minute else ''} {'AM' if hour < 12 else 'PM'}"


def meter_rule_at(periods: list[dict], when: datetime) -> dict | None:
    """One day's schedule for a meter -> what applies at `when`.

    `OP` is paid parking. `TOW` is a tow-away lane and `ALT` is set aside for
    loading: neither is parking, and both matter even when they start later,
    while the car is still there. `FREE`, and `PRE` (the early-morning prepay
    window), cost nothing yet."""
    try:
        spans = sorted((_minutes(p["starttime"]), _minutes(p["endtime"]), p.get("scheduletype"),
                        int(p["timelimitminutes"]) if p.get("timelimitminutes") else None) for p in periods)
    except (KeyError, ValueError):
        return None
    now = when.hour * 60 + when.minute
    blocked = {"TOW": "tow-away", "ALT": "loading only"}
    current = next((x for x in spans if x[0] <= now < x[1]), None)
    if not current:
        return None
    if current[2] in blocked:
        return {"paid": False, "blocked": True,
                "text": f"No parking until {_clock_text(current[1])} ({blocked[current[2]]})"}
    closing = next((x for x in spans if x[0] > now and x[2] in blocked), None)
    warn = f" · {blocked[closing[2]]} from {_clock_text(closing[0])}" if closing else ""
    paid = [x for x in spans if x[2] == "OP"]
    if current[2] == "OP":
        end = current[1]
        for x in paid:                              # paid periods that follow on without a gap
            if x[0] == end:
                end = x[1]
        limit = current[3]
        limit_text = ("" if not limit else "" if limit >= 24 * 60
                      else f" · {limit // 60} h limit" if limit % 60 == 0 else f" · {limit} min limit")
        until = "Paid" if closing and closing[0] == end else f"Paid until {_clock_text(end)}"
        return {"paid": True, "blocked": False, "text": until + limit_text + warn}
    later = next((x for x in paid if x[0] > now), None)
    if later:
        return {"paid": False, "blocked": False, "text": f"Free now · meters start at {_clock_text(later[0])}{warn}"}
    return {"paid": False, "blocked": False, "text": ("Free all day" if not paid else "Free for the rest of the day") + warn}



# ---------------------------------------------------------------------------
# TRAFFIC baseline (mocked). Real: Google Maps Routes API typical traffic.
# ---------------------------------------------------------------------------

_TRAFFIC_BASELINE = {
    "rt_alex_home": {"18:00": "heavy", "17:00": "moderate", "19:00": "heavy"},
    "rt_priya_work": {"07:30": "moderate", "07:00": "light", "08:30": "heavy"},
    "rt_sam_market": {"09:30": "light", "10:00": "light"},
}


def get_traffic_baseline(route_id: str) -> dict:
    routine = get_routine(route_id)
    dep = routine["usual_departure"]
    return {
        "route_id": route_id,
        "departure_time": dep,
        "typical_congestion": _TRAFFIC_BASELINE.get(route_id, {}).get(dep, "unknown"),
    }


# ---------------------------------------------------------------------------
# WEATHER (LIVE, OpenWeather 5-day / 3-hour forecast, free tier)
# ---------------------------------------------------------------------------

_OW_URL = "https://api.openweathermap.org/data/2.5/forecast"


_weather_cache: dict[tuple[float, float], tuple[float, dict]] = {}


def get_weather_at(lat: float, lon: float, date: str, win_start: int, win_end: int,
                   area: str = "the Bay Area") -> dict:
    """Live forecast for a point, filtered to an hour window on `date`.

    Uses the free /data/2.5/forecast endpoint (5 days, 3-hour steps). The
    paid One Call API is not required. Timestamps are converted to local time
    using the timezone offset the API returns.

    `win_start`/`win_end` are local hours. Keep the span at least 3 hours wide:
    the forecast comes in 3-hour steps, so a narrower window can fall between
    two of them and match nothing.
    """
    key = os.environ.get("OPENWEATHER_API_KEY")
    if not key:
        return {"date": date, "error": "OPENWEATHER_API_KEY not set", "alerts": []}

    # The forecast changes every three hours; the same neighbourhood asked
    # about again within half an hour gets the same answer.
    spot = (round(lat, 1), round(lon, 1))
    kept = _weather_cache.get(spot)
    try:
        if kept and time.monotonic() - kept[0] < 1800:
            data = kept[1]
        else:
            resp = requests.get(
                _OW_URL,
                params={"lat": lat, "lon": lon, "appid": key, "units": "imperial"},
                timeout=10,
            )
            resp.raise_for_status()
            data = resp.json()
            _weather_cache[spot] = (time.monotonic(), data)
    except Exception as exc:
        return {"date": date, "error": f"weather fetch failed: {exc}", "alerts": []}

    tz_offset = data.get("city", {}).get("timezone", 0)
    steps = []
    for item in data.get("list", []):
        local = datetime.utcfromtimestamp(item["dt"] + tz_offset)
        if local.strftime("%Y-%m-%d") == date and win_start <= local.hour <= win_end:
            steps.append({
                "time": local.strftime("%H:%M"),
                "conditions": item["weather"][0]["main"],
                "description": item["weather"][0]["description"],
                "temp_f": round(item["main"]["temp"]),
                "wind_mph": round(item["wind"]["speed"]),
                "precip_probability": item.get("pop", 0),
            })

    if not steps:
        return {
            "date": date, "area": area, "window": f"{win_start:02d}:00-{win_end:02d}:00",
            "summary": "No forecast for this window (beyond the 5-day range or no matching step).",
            "alerts": [],
        }

    max_pop = max(s["precip_probability"] for s in steps)
    max_wind = max(s["wind_mph"] for s in steps)
    worst = max(steps, key=lambda s: (s["precip_probability"], s["wind_mph"]))

    alerts = []
    if max_pop >= 0.6:
        alerts.append(f"High chance of rain ({int(max_pop*100)}%) during the trip window.")
    if max_wind >= 30:
        alerts.append(f"Strong winds up to {max_wind} mph during the window.")

    return {
        "date": date,
        "area": area,
        "window": f"{win_start:02d}:00-{win_end:02d}:00 local",
        "summary": worst["description"],
        "temp_f": worst["temp_f"],
        "max_precip_probability": round(max_pop, 2),
        "max_wind_mph": max_wind,
        "alerts": alerts,
        "hourly": steps,
    }


def get_weather_forecast(route_id: str, date: str) -> dict:
    """Live forecast for the route origin, filtered to the commute window."""
    routine = get_routine(route_id)
    dep_hour = int(routine["usual_departure"].split(":")[0])
    return get_weather_at(
        routine["lat"], routine["lon"], date,
        dep_hour - 1,
        dep_hour + (routine["typical_duration_min"] // 60) + 1,
        area=routine["origin"],
    )


# ---------------------------------------------------------------------------
# NEWS (LIVE, NewsAPI /v2/everything, free developer tier, Bay Area scoped)
# ---------------------------------------------------------------------------

_NEWS_URL = "https://newsapi.org/v2/everything"


def get_news_for_area(area: str, date: str) -> dict:
    """Recent Bay Area news that could signal a disruption near `area`.

    News is inherently about what has recently been reported, not a future
    date, so `date` is contextual only. The query is scoped to the Bay Area
    and to `area`, plus disruption keywords.
    """
    key = os.environ.get("NEWSAPI_KEY")
    if not key:
        return {"error": "NEWSAPI_KEY not set", "articles": []}

    # Bay Area scope + this corridor + disruption signals.
    disruption = "traffic OR closure OR protest OR construction OR crash OR delay OR flooding"
    query = f'("{area}" OR "Bay Area") AND ({disruption})'
    since = (datetime.utcnow() - timedelta(days=5)).strftime("%Y-%m-%d")

    try:
        resp = requests.get(
            _NEWS_URL,
            params={"q": query, "language": "en", "sortBy": "publishedAt",
                    "from": since, "pageSize": 5, "apiKey": key},
            timeout=10,
        )
        resp.raise_for_status()
        data = resp.json()
    except Exception as exc:
        return {"error": f"news fetch failed: {exc}", "articles": []}

    articles = [
        {
            "headline": a.get("title"),
            "source": a.get("source", {}).get("name"),
            "published": a.get("publishedAt"),
            "description": a.get("description"),
            "url": a.get("url"),
        }
        for a in data.get("articles", [])
    ]
    return {"query_area": area, "as_of": date, "articles": articles}


def get_local_news(route_id: str, date: str) -> dict:
    """Recent Bay Area news scoped to this route's corridor."""
    return get_news_for_area(get_routine(route_id)["news_area"], date)
