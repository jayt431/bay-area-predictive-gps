// ---- AI trip brief (planning view) ----
async function loadBrief(name, route, onRoute, destLon, destLat, mine) {
  const brief = document.getElementById("brief");
  brief.className = "open waiting";
  document.getElementById("brief-risk").textContent = "";
  document.getElementById("brief-headline").textContent = "Checking events, weather and delays…";
  document.getElementById("brief-rec").textContent = "";

  const context = {
    destination: stops.length > 1 ? `${name} (via ${stops.slice(0, -1).map(st => st.name).join(", ")})` : name,
    mode: travelMode,
    traffic_delta_min: trafficDelta(route),
    traffic_min: travelMode === "drive" && route.freeFlow != null
      ? Math.max(0, Math.round((route.duration - route.freeFlow) / 60)) : null,
    depart_at: timeMode !== "now" && route.leaveAt ? localIso(route.leaveAt) : null,
    leave_by_text: timeMode === "arrive" && travelMode !== "transit" && route.leaveAt
      ? route.leaveAt.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : null,
    typical_min: route.duration_typical != null ? Math.round(route.duration_typical / 60) : null,
    transit_plan: route.transit
      ? { ...route.transit, segments: route.transit.segments.map(({ coords, ...rest }) => rest) } : null,
    dest_lat: destLat,
    dest_lon: destLon,
    eta_min: Math.round(route.duration / 60),
    distance_mi: +(route.distance / 1609.34).toFixed(1),
    disruptions: onRoute.map(d => ({ name: d.name, type: d.type, severity: d.severity, reason: d.reason })),
    parking: currentZones.filter(z => z.type !== "garage").map(z => ({ name: z.name, count: z.count })),
  };
  try {
    const res = await fetch("/api/brief", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(context),
    });
    if (!res.ok) throw new Error(res.status);
    const data = await res.json();
    if (mine === showSeq) renderBrief(data.alert);
  } catch {
    // Say so: a forecast that silently vanished once hid a crash for weeks.
    if (mine !== showSeq) return;
    brief.className = "open";
    document.getElementById("brief-headline").textContent = "The forecast isn't available right now.";
    document.getElementById("brief-rec").textContent = "The route and times above are still good.";
  }
}

function renderBrief(a) {
  if (!a) return;
  const risk = RISK_WORD[(a.risk || "none").toLowerCase()] ? (a.risk || "none").toLowerCase() : "none";
  document.getElementById("brief").className = "open " + risk;      // colours the block
  const rEl = document.getElementById("brief-risk");
  rEl.className = "brief-risk " + risk;
  rEl.innerHTML = `${icon(risk === "none" ? "check" : risk === "high" ? "alert" : "info")}${RISK_WORD[risk]}`;
  document.getElementById("brief-headline").textContent = a.headline || "";
  // "No action needed" under "Clear drive" says nothing; only real advice shows.
  const rec = (a.recommendation || "").trim();
  document.getElementById("brief-rec").textContent = /^no action needed\.?$/i.test(rec) ? "" : rec;
  // The forecast makes the phone's sheet taller, which can cover the start
  // of the route: fit again now that its height is final.
  if (isPhone() && lastRouteBounds && !document.body.classList.contains("trip-mode")) setTimeout(fitRoute, 0);
}

// ---- Parking (panel auto-shows; geometry renders on "Show on map") ----
let currentZones = [];
let parkingError = null;
let currentDestPt = null;
let parkingShown = false;
let lastRouteBounds = null;
let tripRoute = null, tripDisruptions = [], tripName = "";

function clearParking(lon, lat) {
  currentZones = [];
  parkingError = null;
  currentDestPt = [lon, lat];
  ["pstreets", "pbuildings", "pmeters"].forEach(id => map.getSource(id).setData(emptyFC()));
  parkingShown = false;
  document.getElementById("parking-panel").classList.remove("open");
}

// Garages and lots near the destination, by name, nearest first (Mapbox
// Search Box category search — the same places the map shows). Bike
// valets and unnamed pins are left out.
let parkingGarages = [], parkingWhen = null, parkingEvent = null;
async function fetchGarages(lon, lat) {
  try {
    const url = `https://api.mapbox.com/search/searchbox/v1/category/parking?proximity=${lon},${lat}&limit=10&access_token=${TOKEN}`;
    const feats = (await (await fetch(url)).json()).features || [];
    const here = turf.point([lon, lat]);
    return feats.map(f => ({
      name: f.properties.name || "",
      address: f.properties.address || "",
      m: turf.distance(here, turf.point(f.geometry.coordinates), { units: "kilometers" }) * 1000,
    })).filter(g => /garage|parking|\blot\b|structure/i.test(g.name) && !/bicycle|bike|valet|motorcycle/i.test(g.name) && g.m <= 900)
      .sort((a, b) => a.m - b.m).slice(0, 4);
  } catch { return []; }
}

function toggleParkingOpen() {
  const btn = document.getElementById("pk-toggle"), body = document.getElementById("pk-body");
  const open = btn.getAttribute("aria-expanded") !== "true";
  btn.setAttribute("aria-expanded", open);
  body.hidden = !open;
}

async function loadParking(lon, lat, route) {
  let data;
  try {
    // Meter rules are for when you get there, not for now.
    const at = route && route.arriveAt ? `&at=${localIso(route.arriveAt)}` : "";
    const [meters, garages] = await Promise.all([
      fetch(`/api/meters?lat=${lat}&lon=${lon}${at}`).then(r => r.json()),
      fetchGarages(lon, lat),
    ]);
    data = meters; parkingGarages = garages;
    parkingWhen = route && route.arriveAt ? route.arriveAt : new Date();
  } catch (e) {
    data = { error: String(e), streets: [] };
  }
  // The lookup takes about a second; if the mode switched away from
  // driving meanwhile, don't reopen parking over a walking or bike route.
  if (travelMode !== "drive") return;
  parkingError = data.error || null;
  currentZones = (data.streets || []).map(s => ({
    name: s.street, lat: s.lat, lon: s.lon,
    note: s.note, type: "street", count: s.count, rules: s.rules || null, meters: s.meters || [],
  }));
  currentDestPt = [lon, lat];

  // Clear the previous destination's curb lines / garages / caution
  map.getSource("pstreets").setData(emptyFC());
  map.getSource("pbuildings").setData(emptyFC());
  parkingShown = false;
  setParkingBtn();

  // Meter dots are data-driven, so show them on the map right away — they
  // reveal where parking is as you drive toward the destination.
  const meterDots = [];
  currentZones.forEach(z => (z.meters || []).forEach(m =>
    meterDots.push({ type: "Feature", geometry: { type: "Point", coordinates: m }, properties: {} })));
  map.getSource("pmeters").setData({ type: "FeatureCollection", features: meterDots });

  renderParkingPanel(currentZones);
}

// The button is only live when there is geometry to draw. Without this it
// silently no-ops wherever SFMTA has no meters — the whole Peninsula, SFO
// included — and looks broken rather than empty.
function setParkingBtn() {
  const btn = document.getElementById("pk-show");
  if (!btn) return;
  const usable = currentZones.length > 0;
  btn.disabled = !usable;
  btn.textContent = usable ? "Show on map" : "No map data";
}

function toggleParkingView() {
  const btn = document.getElementById("pk-show");
  if (!currentZones.length) return;
  if (!parkingShown) {
    showParkingGeometry();
    btn.textContent = "Back to route";
    parkingShown = true;
  } else {
    fitRoute();
    map.getSource("pstreets").setData(emptyFC());
    map.getSource("pbuildings").setData(emptyFC());
      btn.textContent = "Show on map";
    parkingShown = false;
  }
}

function fitRoute() {
  if (lastRouteBounds) map.fitBounds(lastRouteBounds, { padding: fitPadding(), duration: 700 });
}
