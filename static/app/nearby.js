// ---- Civic/mobility events (SF 311) — the shared "what's happening" source ----
let lastCivic = [];  // cache of the most recent fetch, reused by the feed

async function fetchCivic(lon, lat, radius = 1500) {
  try {
    const res = await fetch(`/api/civic?lat=${lat}&lon=${lon}&radius=${radius}`);
    const data = await res.json();
    lastCivic = data.events || [];
  } catch { lastCivic = []; }
  return lastCivic;
}

// View 1: civic events that fall near the route line -> disruption shape
async function fetchEvents(from, to) {
  try {
    const d = await (await fetch(`/api/events?from=${localIso(from)}&to=${localIso(to)}`)).json();
    return d.events || [];
  } catch { return []; }
}

// Red means likely to affect the trip; yellow is a note. Distance decides,
// except that a long-term work zone stays a note: 511 gives no daily hours,
// so being on one says nothing about a crew being out when you pass — the
// drive's traffic comparison says that. Same rule as alerts.on_route_severity.
function onRouteSeverity(type, km) {
  if (km > NEAR_YELLOW) return null;
  return km <= NEAR_RED && type !== "construction" ? "red" : "yellow";
}

// What the count, the bell and the brief treat as risk: anything red, and a
// big event's crowd, which spills well past the venue. Everything else is a
// note in the alert panel.
function affectsTrip(d) { return d.severity === "red" || d.type === "event"; }

async function civicNearRoute(destLon, destLat, lines) {
  const events = await fetchCivic(destLon, destLat, 1800);
  const out = [];
  events.forEach(e => {
    const km = kmToRoute(e.lon, e.lat, lines);
    if (km > NEAR_YELLOW) return;
    const severity = (e.severity === "red" && km <= NEAR_RED) ? "red" : "yellow";
    out.push({
      name: e.name, lat: e.lat, lon: e.lon, severity, km, type: "report",
      reason: `311 report${e.detail ? " — " + e.detail : ""} · ${e.status} · reported ${e.time} (${(km / 1.609).toFixed(1)} miles from route)`,
    });
  });
  return out;
}

const milesAway = km => `${(km / 1.609).toFixed(1)} miles away`;

const EVENT_ICON = {
  concert: "ticket", event: "ticket", protest: "alert", market: "pin",
  construction: "cone", incident: "alert", weather: "info",
};

// View 2: the Area Feed — major events + drive-affecting closures near a place
async function toggleFeed() {
  if (!openOnlyPanel("feed-panel")) return;

  const focus = currentDestPt || [origin.lon, origin.lat];
  const label = currentDest ? currentDest.name : (origin.kind === "home" ? (hasHome() ? "home" : SAMPLE_START) : origin.name);
  document.getElementById("feed-place").textContent = `Near ${label}`;
  document.getElementById("feed-list").innerHTML = '<div class="alert-empty">Loading…</div>';

  // Live incidents (511) within ~3 km of the focus point
  const here = turf.point(focus);
  const items = [];
  disruptions.forEach(d => {
    const km = turf.distance(here, turf.point([d.lon, d.lat]), { units: "kilometers" });
    if (km > 3) return;
    items.push({
      icon: EVENT_ICON[d.type] || "info", title: d.name,
      meta: `${d.time} · ${milesAway(km)}`, sub: d.note,
      severity: ["incident", "construction", "weather"].includes(d.type) ? "red" : "yellow",
      km,
    });
  });
  // Big events in the next 24 hours within ~3 km
  (await fetchEvents(new Date(), new Date(Date.now() + 24 * 3600 * 1000))).forEach(e => {
    const km = turf.distance(here, turf.point([e.lon, e.lat]), { units: "kilometers" });
    if (km > 3) return;
    items.push({ icon: "ticket", title: e.name, meta: `${e.start_text} · ${milesAway(km)}`,
      sub: `${e.venue} · about ${e.crowd.toLocaleString()} people`, severity: e.major ? "red" : "yellow", km });
  });
  // Real, active road/sidewalk closures (SF 311) near the focus — nearest few
  const closures = await fetchCivic(focus[0], focus[1], 1500);
  closures.map(c => ({ c, km: turf.distance(here, turf.point([c.lon, c.lat]), { units: "kilometers" }) }))
    .sort((a, b) => a.km - b.km)
    .slice(0, 6)
    .forEach(({ c, km }) => items.push({
      icon: "sidewalk", title: c.name, meta: `reported ${c.time} · ${milesAway(km)}`,
      sub: c.address, severity: c.severity, km,
    }));

  items.sort((a, b) => a.km - b.km);
  renderFeed(items);
}

function renderFeed(items) {
  const el = document.getElementById("feed-list");
  document.getElementById("feed-panel").classList.remove("show-minor");
  if (!items.length) {
    el.innerHTML = '<div class="alert-empty">Nothing major happening nearby.</div>';
    return;
  }
  const major = items.filter(e => e.severity === "red");
  const minor = items.filter(e => e.severity !== "red");
  const row = e => `
    <div class="feed-item">
      <div class="feed-icon ${e.severity}">${icon(e.icon)}</div>
      <div>
        <div class="feed-name">${escapeHtml(e.title)}</div>
        <div class="feed-meta">${escapeHtml(e.meta)}</div>
        ${e.sub ? `<div class="feed-addr">${escapeHtml(e.sub)}</div>` : ""}
      </div>
    </div>`;

  let html = major.length
    ? major.map(row).join("")
    : '<div class="alert-empty">Nothing major happening nearby.</div>';

  if (minor.length) {
    html += `<button class="feed-more" onclick="toggleFeedMinor(event)">
      <span>${minor.length} more nearby</span>${icon("chev", "chev")}</button>`;
    html += `<div id="feed-minor">${minor.map(row).join("")}</div>`;
  }
  el.innerHTML = html;
}

function toggleFeedMinor(e) {
  e.stopPropagation();
  document.getElementById("feed-panel").classList.toggle("show-minor");
}

function pt(lon, lat) { return { type: "Point", coordinates: [lon, lat] }; }
function emptyFC() { return { type: "FeatureCollection", features: [] }; }
  
