// ---- Pick a destination: route to it, then find disruptions on the way ----
async function pickDestination(lon, lat, nameEnc) {
  const place = { name: unescape(nameEnc), lon, lat };
  closeSuggestions();
  // A plain pick starts a new trip; while adding a stop it's appended.
  const next = addingStop && stops.length && stops.length < MAX_STOPS ? [...stops, place] : [place];
  setAddingStop(false);
  document.body.classList.remove("trip-mode");  // picking a new place exits any active trip
  await setStops(next);
}

async function setStops(next) {
  stops = next;
  currentDest = stops.length ? stops[stops.length - 1] : null;
  if (!currentDest) { clearRoute(); return; }
  document.getElementById("search-input").value = stops.length === 1 ? currentDest.name : "";
  updateStar();
  const mine = ++routeSeq;
  await mapReady;
  if (mine !== routeSeq) return;              // changed again while the map loaded
  drawStops();
  await loadRoutes();
}

// Numbered pins when there's more than one stop; one plain pin otherwise.
function drawStops() {
  map.getSource("dest").setData({ type: "FeatureCollection", features: stops.map((st, i) => ({
    type: "Feature", geometry: { type: "Point", coordinates: [st.lon, st.lat] },
    properties: stops.length > 1 ? { n: String(i + 1) } : {},
  })) });
}

function removeStop(i) { setStops(stops.filter((_, k) => k !== i)); }

function setAddingStop(on) {
  addingStop = on;
  document.body.classList.toggle("adding-stop", on);
  const input = document.getElementById("search-input");
  input.placeholder = on ? "Add a stop" : "Where to?";
  document.getElementById("dest-label-text").textContent = on ? `Stop ${stops.length + 1}` : "Destination";
  if (on) { input.value = ""; input.focus(); }
  else if (stops.length === 1) input.value = currentDest.name;
}

function startAddStop() {
  if (stops.length >= MAX_STOPS) return;
  setAddingStop(true);
}

// The stops on the route card: drag ⠿ to reorder, × to remove, each with
// its arrival time. Shown once there's more than one stop.
function renderStopList(route) {
  const box = document.getElementById("rs-stops");
  const times = stopArrivals(route);
  const rows = stops.length > 1 ? stops.map((st, i) => `
    <div class="stop-row" data-i="${i}">
      <span class="stop-handle" title="Drag to reorder" aria-label="Drag to reorder">${icon("drag")}</span>
      <span class="stop-n">${i + 1}</span>
      <span class="stop-name">${escapeHtml(st.name)}</span>
      <span class="stop-time">${times[i] ? whenText(times[i]) : ""}</span>
      <button class="stop-x" onclick="removeStop(${i})" title="Remove stop" aria-label="Remove stop">${icon("close")}</button>
    </div>`).join("") : "";
  box.innerHTML = rows;
  document.getElementById("add-stop").hidden = stops.length >= MAX_STOPS;
  wireStopDrag(box);
}

// When you reach each stop: Mapbox gives a duration per leg; a transit
// plan carries a "stop" row per intermediate stop.
function stopArrivals(route) {
  if (route.transit) {
    const t = route.transit.segments.filter(sg => sg.kind === "stop").map(sg => new Date(sg.arrive));
    return [...t, route.arriveAt];
  }
  let at = route.leaveAt ? route.leaveAt.getTime() : null;
  return (route.legs || []).map(leg => at == null ? null : new Date(at += leg.duration * 1000));
}

// Reordering with a pointer (mouse or finger) on the ⠿ handle: rows swap
// places live as you drag, and the new order is routed when you let go.
function wireStopDrag(box) {
  box.querySelectorAll(".stop-handle").forEach(handle => {
    handle.addEventListener("pointerdown", e => {
      e.preventDefault();
      const row = handle.closest(".stop-row");
      row.classList.add("dragging");
      try { handle.setPointerCapture(e.pointerId); } catch {}   // keeps the drag on the handle
      const move = ev => {
        const others = [...box.querySelectorAll(".stop-row:not(.dragging)")];
        const before = others.find(o => { const r = o.getBoundingClientRect(); return ev.clientY < r.top + r.height / 2; });
        box.insertBefore(row, before || box.querySelector(".add-stop"));
      };
      const up = () => {
        handle.removeEventListener("pointermove", move);
        handle.removeEventListener("pointerup", up);
        handle.removeEventListener("pointercancel", up);
        row.classList.remove("dragging");
        const order = [...box.querySelectorAll(".stop-row")].map(r => Number(r.dataset.i));
        if (order.some((v, k) => v !== k)) setStops(order.map(k => stops[k]));
      };
      handle.addEventListener("pointermove", move);
      handle.addEventListener("pointerup", up);
      handle.addEventListener("pointercancel", up);
    });
  });
}

// ---- When: now, leave at a time, or arrive by a time ----
// Every mode honours it: driving asks Mapbox for predicted traffic at the
// departure, transit plans against that day's timetable, and walking and
// biking (no traffic) just add or subtract their duration.
let timeMode = "now";      // "now" | "leave" | "arrive"
const needsFerry = new Set();  // profiles whose only route used a ferry
let timeValue = "";        // "YYYY-MM-DDTHH:MM", local time

function localIso(d) {
  const p = n => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

function plannedTime() { return timeMode === "now" || !timeValue ? null : new Date(timeValue); }

function setTimeMode(mode, { route = true } = {}) {
  timeMode = mode;
  document.querySelectorAll("#time-seg button").forEach(b => b.classList.toggle("on", b.dataset.t === mode));
  const input = document.getElementById("time-input");
  input.hidden = mode === "now";
  if (mode !== "now") {
    const now = new Date();
    input.min = localIso(now);
    if (!timeValue || new Date(timeValue) < now) {
      // A sensible starting point: leave in a few minutes, or arrive in an hour.
      const start = new Date(now.getTime() + (mode === "leave" ? 15 : 60) * 60000);
      start.setMinutes(Math.ceil(start.getMinutes() / 15) * 15, 0, 0);
      timeValue = localIso(start);
    }
    input.value = timeValue;
  }
  if (route && currentDest) loadRoutes();
}

function onTimeInput() {
  const input = document.getElementById("time-input");
  if (!input.value) return;
  // The past isn't plannable: clamp to now.
  timeValue = new Date(input.value) < new Date() ? localIso(new Date()) : input.value;
  input.value = timeValue;
  if (currentDest) loadRoutes();
}

function whenText(d) {
  const today = new Date();
  const sameDay = d.toDateString() === today.toDateString();
  const time = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return sameDay ? time : `${d.toLocaleDateString([], { weekday: "short" })} ${time}`;
}

// One route per travel mode, fetched together so each tab can show its
// time and switching between them is instant.
async function loadRoutes() {
  const mine = ++routeSeq;
  needsFerry.clear();
  transitChoice = 0;
  routeOptions = {};
  pendingModes = new Set(MODES.map(m => m.id));
  showPlanning();
  // Each mode appears as it arrives, and the chosen one draws at once: a
  // drive shouldn't wait for a transit search to finish.
  let shown = false;
  await Promise.all(MODES.map(async m => {
    const r = await (m.profile ? fetchRoute(m.profile) : fetchTransit());
    if (mine !== routeSeq) return;         // the trip, start or time changed meanwhile
    routeOptions[m.id] = r;
    pendingModes.delete(m.id);
    renderModeTabs();
    if (r && !shown && m.id === travelMode) { shown = true; await showRoute(); }
  }));
  if (mine !== routeSeq || shown) return;
  // Walking across the Bay has no route; fall back to a mode that has one.
  const usable = MODES.find(m => routeOptions[m.id]);
  if (!usable) { showNoRoute(); return; }
  travelMode = usable.id;
  await showRoute();
}

let pendingModes = new Set();

// The panel answers the tap straight away: where you're going, and blocks
// where the numbers will be.
function showPlanning() {
  const panel = document.getElementById("route-summary");
  document.body.classList.add("has-route");
  document.body.classList.toggle("multi-stop", stops.length > 1);
  panel.classList.add("open", "planning");
  panel.classList.remove("failed");
  document.getElementById("rs-dest").textContent = stops.length > 1 ? `${stops.length} stops to ${currentDest.name}` : currentDest.name;
  document.getElementById("brief").className = "";
  ["departures", "transit-plan", "route-error"].forEach(id => document.getElementById(id).hidden = true);
  document.getElementById("parking-panel").classList.remove("open");
  renderModeTabs();
}

function showNoRoute() {
  const panel = document.getElementById("route-summary");
  panel.classList.remove("planning");
  panel.classList.add("failed");
  const box = document.getElementById("route-error");
  box.hidden = false;
  box.innerHTML = `${navigator.onLine ? "Couldn't find a way there." : "You're offline."}
    <button class="conn-btn" onclick="loadRoutes()">Try again</button>`;
}

// `from` and `now` are for rerouting mid-trip: from where you are, leaving now.
async function fetchRoute(profile, points = stops, { from = origin, now = false } = {}) {
  // exclude=ferry: left to itself Mapbox will put a bike or a walk on the
  // Alameda–South San Francisco ferry (30 km straight across the Bay, and
  // it runs only at commute hours). Ferries belong to the Transit tab,
  // which knows their timetables.
  const url = `https://api.mapbox.com/directions/v5/mapbox/${profile}/`
    + [from, ...points].map(p => `${p.lon},${p.lat}`).join(";")
    + `?geometries=geojson&overview=full&steps=true&exclude=ferry&access_token=${TOKEN}`
    // Banner instructions carry the lane guidance (which lanes, which way).
    + (profile.startsWith("driving") ? "&banner_instructions=true" : "");
  const get = async (departAt) => {
    // depart_at must be in the future; for anything else, ask about now.
    const extra = departAt && departAt > new Date(Date.now() + 60000) ? `&depart_at=${localIso(departAt)}` : "";
    const dir = await (await fetch(url + extra)).json();
    return (dir.routes && dir.routes[0]) || null;
  };
  const t = now ? null : plannedTime();
  // The same drive on empty roads (3 AM tomorrow), to say how much of the
  // time is traffic. "3 min slower than usual" at 8 AM hid that "usual"
  // already had 20 minutes of rush hour in it. Asked alongside the real one.
  const quiet = new Date(); quiet.setDate(quiet.getDate() + 1); quiet.setHours(3, 0, 0, 0);
  const emptyRoads = profile === "driving-traffic" ? get(quiet).catch(() => null) : null;
  try {
    let r;
    if (profile === "driving-traffic" && t && timeMode === "arrive") {
      // The traffic profile ignores arrive_by, so: guess a departure half an
      // hour early, then leave exactly that drive's length before arriving.
      const first = await get(new Date(t - 30 * 60000));
      r = (first && await get(new Date(t - first.duration * 1000))) || first;
    } else {
      r = await get(profile === "driving-traffic" ? t : null);
    }
    if (!r) return null;
    // exclude=ferry isn't airtight: Mapbox still walks you onto the Alameda
    // Seaplane ferry to reach Oakland. A route with any ferry step isn't a
    // walk, a ride or a drive — Transit plans ferries against timetables.
    if ((r.legs || []).some(l => (l.steps || []).some(s => s.mode === "ferry"))) {
      needsFerry.add(profile);
      return null;
    }
    const empty = await emptyRoads;
    if (empty) r.freeFlow = empty.duration;
    if (timeMode === "arrive" && t) { r.arriveAt = t; r.leaveAt = new Date(t - r.duration * 1000); }
    else { r.leaveAt = t || new Date(); r.arriveAt = new Date(r.leaveAt.getTime() + r.duration * 1000); }
    return r;
  } catch { return null; }
}

// Transit options shaped like a Mapbox route (duration, distance, geometry)
// so the rest of the map — fitting, disruption matching, the summary —
// treats every mode alike. The step-by-step plan rides along as `transit`.
async function transitLeg(from, to, when) {
  const q = `dest_lat=${to.lat}&dest_lon=${to.lon}&origin_lat=${from.lat}&origin_lon=${from.lon}${when}`;
  return (await fetch(`/api/transit?${q}`)).json();
}

async function fetchTransit(points = stops) {
  transitError = null;
  try {
    const t = plannedTime();
    if (points.length === 1) {
      const when = t ? (timeMode === "arrive" ? `&arrive_by=${localIso(t)}` : `&leave_at=${localIso(t)}`) : "";
      const data = await transitLeg(origin, points[0], when);
      if (!data.routes || !data.routes.length) { transitError = data.error || "No transit route"; return null; }
      return { options: data.routes, ...transitAsRoute(data.routes[0]) };
    }
    // Several stops: plan leg by leg, each leaving when the last one gets
    // in — or, arriving by a time, backwards from the end.
    const ends = [origin, ...points], legs = new Array(points.length);
    if (timeMode === "arrive" && t) {
      let deadline = t;
      for (let i = points.length - 1; i >= 0; i--) {
        const data = await transitLeg(ends[i], ends[i + 1], `&arrive_by=${localIso(deadline)}`);
        legs[i] = (data.routes && data.routes[0]) || await walkInstead(data, ends[i], ends[i + 1], deadline, true);
        if (!legs[i]) { transitError = legError(i, data); return null; }
        deadline = new Date(legs[i].leave_at);
      }
    } else {
      let start = t;
      for (let i = 0; i < points.length; i++) {
        const data = await transitLeg(ends[i], ends[i + 1], start ? `&leave_at=${localIso(start)}` : "");
        legs[i] = (data.routes && data.routes[0]) || await walkInstead(data, ends[i], ends[i + 1], start || new Date(), false);
        if (!legs[i]) { transitError = legError(i, data); return null; }
        start = new Date(legs[i].arrive_at);
      }
    }
    const plan = joinTransitLegs(legs, points);
    return { options: [plan], ...transitAsRoute(plan) };
  } catch {
    transitError = "Transit directions unavailable";
    return null;
  }
}

// A leg the planner turns down because walking is as fast (a stop around
// the corner) shouldn't sink the whole trip: walk that leg instead. `at`
// is when the walk starts, or with `backwards`, when it has to end.
async function walkInstead(data, from, to, at, backwards) {
  if (!/walking is about as fast/.test(data.error || "")) return null;
  try {
    const url = `https://api.mapbox.com/directions/v5/mapbox/walking/${from.lon},${from.lat};${to.lon},${to.lat}`
      + `?geometries=geojson&overview=full&access_token=${TOKEN}`;
    const r = ((await (await fetch(url)).json()).routes || [])[0];
    if (!r) return null;
    const leave = backwards ? new Date(at - r.duration * 1000) : at;
    const arrive = new Date(leave.getTime() + r.duration * 1000);
    const clock = d => d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    return {
      duration_s: Math.round(r.duration), distance_m: Math.round(r.distance), lines: [],
      leave_at: leave.toISOString(), leave_text: clock(leave),
      arrive_at: arrive.toISOString(), arrive_text: clock(arrive),
      segments: [{ kind: "walk", duration_s: Math.round(r.duration), distance_m: Math.round(r.distance),
                   coords: r.geometry.coordinates, to: to.name }],
    };
  } catch { return null; }
}

function legError(i, data) {
  const from = i === 0 ? "the start" : stops[i - 1].name;
  return `No transit from ${from} to ${stops[i].name}: ${data.error || "no route"}`;
}

// Several legs as one plan: their steps in order, with an "arrive at"
// row where each stop is reached.
function joinTransitLegs(legs, points) {
  const segments = [];
  legs.forEach((leg, i) => {
    segments.push(...leg.segments.map(s => s.kind === "walk" && !s.to ? { ...s, to: points[i].name } : s));
    if (i < legs.length - 1) segments.push({ kind: "stop", n: i + 1, name: points[i].name,
                                             arrive: leg.arrive_at, arrive_text: leg.arrive_text });
  });
  const first = legs[0], last = legs[legs.length - 1];
  const lives = legs.map(l => l.live).filter(Boolean);
  return {
    duration_s: Math.round((new Date(last.arrive_at) - new Date(first.leave_at)) / 1000),
    distance_m: legs.reduce((sum, l) => sum + (l.distance_m || 0), 0),
    leave_at: first.leave_at, leave_text: first.leave_text,
    arrive_at: last.arrive_at, arrive_text: last.arrive_text,
    lines: legs.flatMap(l => l.lines || []),
    segments,
    live: lives.length ? {
      available: lives.some(l => l.available),
      as_of_text: lives.find(l => l.as_of_text)?.as_of_text,
      summary: lives.map(l => l.summary).find(x => x && x !== "Running to schedule") || lives.find(l => l.summary)?.summary,
      arrive_text: last.live && last.live.arrive_text,
      warnings: lives.flatMap(l => l.warnings || []),
    } : undefined,
  };
}

function transitAsRoute(plan) {
  return {
    duration: plan.duration_s,
    distance: plan.distance_m,
    leaveAt: plan.leave_at ? new Date(plan.leave_at) : null,
    arriveAt: plan.arrive_at ? new Date(plan.arrive_at) : null,
    geometry: { type: "LineString", coordinates: plan.segments.flatMap(s => s.coords || []) },
    transit: plan,
  };
}

function pickTransitOption(i) {
  const t = routeOptions.transit;
  transitChoice = i;
  routeOptions.transit = { options: t.options, ...transitAsRoute(t.options[i]) };
  showRoute();
}

// A street incident can't delay a train underground or a ferry, so a
// transit route is matched against its walking, bus and streetcar parts
// only. Each part is its own line: joining them would draw a false
// straight line across the gap a train covers.
const OFF_STREET = new Set(["Train", "Ferry"]);
function streetLines(route) {
  const whole = [turf.lineString(route.geometry.coordinates)];
  if (!route.transit) return whole;
  const parts = route.transit.segments
    .filter(s => s.coords && s.coords.length > 1 && !(s.kind === "transit" && OFF_STREET.has(s.vehicle)))
    .map(s => turf.lineString(s.coords));
  return parts.length ? parts : whole;
}

function kmToRoute(lon, lat, lines) {
  const p = turf.point([lon, lat]);
  return Math.min(...lines.map(l => turf.pointToLineDistance(p, l, { units: "kilometers" })));
}

function lineBadge(seg, mini) {
  const bg = seg.color || "var(--accent)";
  const fg = seg.text_color || (seg.color ? "#fff" : "#05221e");
  return `<span class="tp-badge${mini ? " mini" : ""}" style="background:${escapeHtml(bg)};color:${escapeHtml(fg)}"
            title="${escapeHtml(seg.line_name || seg.line)}">${escapeHtml(seg.line || (seg.vehicle === "Ferry" ? "Ferry" : seg.agency) || seg.vehicle)}</span>`;
}

function renderTransitPlan() {
  const box = document.getElementById("transit-plan");
  const route = routeOptions.transit;
  if (travelMode !== "transit" || !route) { box.hidden = true; return; }
  const plan = route.transit;
  const miles = m => (m / 1609.34).toFixed(1);
  let html = plan.leave_text
    ? `<div class="tp-head">Leave <b>${plan.leave_text}</b> · Arrive <b>${plan.arrive_text}</b></div>`
    : "";
  // Live: when the predictions are from, and the arrival as things are
  // actually running. Warnings (a cancellation, a missed connection) up top.
  const live = plan.live;
  if (live && live.available) {
    const later = live.arrive_text && live.arrive_text !== plan.arrive_text;
    html += `<div class="tp-livehead">Live${live.as_of_text ? ` as of ${live.as_of_text}` : ""}${
      live.summary ? ` · ${escapeHtml(live.summary)}` : ""}${
      later ? ` · now arriving <b>${live.arrive_text}</b>` : ""}</div>`;
  }
  (live && live.warnings || []).forEach(w => { html += `<div class="tp-warn">${escapeHtml(w)}</div>`; });
  if (route.options.length > 1) {
    html += `<div class="tp-opts">` + route.options.map((o, i) => `
      <button class="tp-opt${i === transitChoice ? " on" : ""}" onclick="pickTransitOption(${i})">
        ${o.segments.filter(s => s.kind === "transit").map(s => lineBadge(s, true)).join(icon("right"))}
        <span class="gap"></span>${o.leave_text || ""} to ${o.arrive_text || ""}<b>${formatDuration(o.duration_s)}</b>
      </button>`).join("") + `</div>`;
  }
  html += `<ol class="tp-steps">` + plan.segments.map((seg, idx) => {
    // Changing lines at the same stop: say so, and how long the wait is.
    const prev = plan.segments[idx - 1];
    let change = "";
    if (seg.kind === "transit" && prev && prev.kind === "transit") {
      const wait = Math.round((new Date(seg.depart) - new Date(prev.arrive)) / 60000);
      change = `<li class="tp-step"><span class="tp-badge walk">change</span><div>
        <div class="tp-t">Change at ${escapeHtml(seg.from_stop || "")}</div>
        <div class="tp-sub">${wait > 0 ? `${wait} min wait` : "Connect right away"}</div></div></li>`;
    }
    if (seg.kind === "stop") {
      return `<li class="tp-step"><span class="tp-badge stop">${seg.n}</span><div>
        <div class="tp-t">Arrive at ${escapeHtml(seg.name)}</div>
        <div class="tp-sub">${seg.arrive_text || ""}</div></div></li>`;
    }
    if (seg.kind === "walk") {
      return `<li class="tp-step"><span class="tp-badge walk">walk</span><div>
        <div class="tp-t">Walk ${formatDuration(seg.duration_s)}</div>
        <div class="tp-sub">${miles(seg.distance_m)} mi to ${escapeHtml(seg.to || "your destination")}</div></div></li>`;
    }
    const name = seg.line_name && seg.line_name !== seg.line ? `${seg.line} ${seg.line_name}` : (seg.line || seg.line_name);
    // "Powell-Hyde Cable Car", not "Powell-Hyde Cable Car cable car".
    const vehicle = (seg.vehicle || "").toLowerCase();
    const kind = vehicle && !name.toLowerCase().includes(vehicle) ? ` ${vehicle}` : "";
    return `${change}<li class="tp-step">${lineBadge(seg)}<div>
      <div class="tp-t">${escapeHtml(name.trim())}${escapeHtml(kind)}${seg.headsign ? ` toward ${escapeHtml(seg.headsign)}` : ""}</div>
      <div class="tp-sub">Board at <b>${escapeHtml(seg.from_stop || "")}</b>${seg.depart_text ? ` · ${seg.depart_text}` : ""}</div>
      <div class="tp-sub">${seg.stops ? `${seg.stops} stop${seg.stops === 1 ? "" : "s"} · ` : ""}get off at <b>${escapeHtml(seg.to_stop || "")}</b>${seg.arrive_text ? ` · ${seg.arrive_text}` : ""}</div>
      ${seg.agency ? `<div class="tp-sub">${escapeHtml(seg.agency)}</div>` : ""}
      ${liveBadge(seg.live)}${liveAlerts(seg.live)}</div></li>`;
  }).join("") + `</ol><div class="tp-note">Transit data and live predictions from 511 SF Bay.</div>`;
  box.innerHTML = html;
  box.hidden = false;
}

// One ride's live status, in a few words. No live data says so quietly:
// the time shown is the timetable's, not a prediction.
function liveBadge(live) {
  if (!live) return "";
  const mins = live.delay_s == null ? 0 : Math.round(Math.abs(live.delay_s) / 60);
  if (live.status === "canceled") return `<div class="tp-live bad">Cancelled</div>`;
  let text, cls;
  if (live.status === "late") { text = `${mins} min late · departs ${live.depart_live_text}`; cls = "late"; }
  else if (live.status === "early") { text = `${mins} min early · departs ${live.depart_live_text}`; cls = "late"; }
  else if (live.status === "on_time") { text = "On time"; cls = "ok"; }
  else { text = "Scheduled time · no live data yet"; cls = "quiet"; }
  const missed = live.missed_connection ? `<div class="tp-live bad">May miss this connection</div>`
    : live.tight_connection ? `<div class="tp-live late">Tight connection</div>` : "";
  return `<div class="tp-live ${cls}">${escapeHtml(text)}</div>${missed}`;
}

function liveAlerts(live) {
  return ((live && live.alerts) || []).map(a => {
    const more = a.description && a.description !== a.header
      ? ` ${escapeHtml(a.description.length > 160 ? a.description.slice(0, 157) + "…" : a.description)}` : "";
    // Links come from 511's data; only ordinary web links become clickable.
    const link = /^https?:\/\//i.test(a.url || "")
      ? ` <a href="${escapeHtml(a.url)}" target="_blank" rel="noopener noreferrer">More</a>` : "";
    return `<div class="tp-alert"><b>${escapeHtml(a.header || "Service alert")}</b>${more}${link}</div>`;
  }).join("");
}

function setMode(mode) {
  if (!routeOptions[mode] && currentDest) return;
  travelMode = mode;
  try { localStorage.setItem(MODE_KEY, mode); } catch {}
  if (currentDest) showRoute();
}

function renderModeTabs() {
  document.getElementById("mode-tabs").innerHTML = MODES.map(m => {
    const r = routeOptions[m.id];
    const time = r ? formatDuration(r.duration)
      : m.id === "transit" ? transitShortReason()
      : needsFerry.has(m.profile) ? "No way" : "None";
    const why = !r && m.id === "transit" && transitError ? `title="${escapeHtml(transitError)}"` : "";
    const waiting = pendingModes.has(m.id);
    return `<button class="mode-tab${m.id === travelMode ? " on" : ""}${waiting ? " waiting" : ""}" ${r ? "" : "disabled"} ${why}
              aria-pressed="${m.id === travelMode}" aria-label="${m.label}, ${waiting ? "loading" : time}"
              onclick="setMode('${m.id}')">${icon(m.icon)}<span class="t">${waiting ? "" : time}</span></button>`;
  }).join("");
}

// Why there's no transit option, in a word or two for the tab itself.
function transitShortReason() {
  const e = (transitError || "").toLowerCase();
  if (e.includes("walking")) return "Walk it";
  return "None";
}

function formatDuration(seconds) {
  const mins = Math.round(seconds / 60);
  return mins < 60 ? `${mins} min` : `${Math.floor(mins / 60)} h${mins % 60 ? ` ${mins % 60}` : ""}`;
}

// Draw the selected mode's route and everything that depends on it:
// disruptions along it, parking (driving only), and the brief.
let showSeq = 0;
async function showRoute() {
  const { name, lon, lat } = currentDest;
  const route = routeOptions[travelMode];
  const mine = ++showSeq;                  // switching modes quickly: only the last one finishes
  tripRoute = route; tripDisruptions = []; tripName = name;
  const line = route.geometry; // GeoJSON LineString
  renderModeTabs();
  // Dashed for walking, the usual map convention; solid otherwise.
  map.setPaintProperty("route-core", "line-dasharray", travelMode === "walk" ? [1, 1.8] : null);

  map.getSource("route").setData(route.transit
    ? { type: "FeatureCollection", features: route.transit.segments.filter(seg => seg.coords).map(seg => ({
          type: "Feature", geometry: { type: "LineString", coordinates: seg.coords },
          properties: { kind: seg.kind, color: seg.color || null } })) }
    : { type: "Feature", geometry: line, properties: {} });
  renderTransitPlan();
  // The simulated drive steps through Mapbox maneuvers, which transit has none of.
  document.getElementById("start-btn").style.display = route.transit ? "none" : "";

  updateSummary(name, route);
  if (travelMode !== "drive") clearParking(lon, lat);
  loadDepartures(route);

  // Fit the map to the whole route
  const coords = line.coordinates;
  // The route plus both ends: a route starts at the nearest road, which
  // can sit well away from the home dot.
  const b = coords.reduce((bb, c) => bb.extend(c), new mapboxgl.LngLatBounds(coords[0], coords[0]))
    .extend([origin.lon, origin.lat]);
  stops.forEach(st => b.extend([st.lon, st.lat]));
  lastRouteBounds = b;
  map.fitBounds(b, { padding: fitPadding(), duration: 900 });

  // Which disruptions fall near this route line?
  const leave = route.leaveAt || new Date();
  const arrive = route.arriveAt || new Date(leave.getTime() + route.duration * 1000);
  const [civic, events] = await Promise.all([civicNearRoute(lon, lat, streetLines(route)), fetchEvents(leave, arrive), disruptionsReady]);
  if (mine !== showSeq || !currentDest) return;
  const lines = streetLines(route);
  let onRoute = [];
  disruptions.forEach(d => {
    const km = kmToRoute(d.lon, d.lat, lines);
    const severity = onRouteSeverity(d.type, km);
    if (!severity) return;
    onRoute.push({ ...d, severity, km,
      reason: `${d.note} (${d.time} · ${(km / 1.609).toFixed(1)} miles from route)` });
  });
  // Real civic/mobility events (SF 311) that fall near this route
  onRoute.push(...civic);
  // Big events (games, concerts) whose busy window overlaps this trip. A
  // big crowd reaches further than a crash, so major ones count from
  // further away; for transit the whole route counts — a game doesn't
  // block BART's tracks, but it fills its trains.
  const eventLines = route.transit ? [turf.lineString(route.geometry.coordinates)] : lines;
  parkingEvent = null;
  events.forEach(e => {
    if (turf.distance(turf.point([lon, lat]), turf.point([e.lon, e.lat]), { units: "kilometers" }) <= 1) parkingEvent = e.name;
    const km = kmToRoute(e.lon, e.lat, eventLines);
    const severity = km <= (e.major ? 1.0 : NEAR_RED) ? "red" : km <= (e.major ? 3.0 : NEAR_YELLOW) ? "yellow" : null;
    if (!severity) return;
    onRoute.push({ name: e.name, lat: e.lat, lon: e.lon, severity, km, type: "event",
      reason: `${e.reason}; ${route.transit ? "expect crowded trains and buses" : "expect heavy traffic"} (${(km / 1.609).toFixed(1)} miles from route)` });
  });
  // Prioritize what matters: reds first, then closest. Cap so the map and
  // alerts stay digestible instead of flooding with every minor report.
  const sevRank = { red: 0, yellow: 1 };
  onRoute.sort((a, b) => (sevRank[a.severity] - sevRank[b.severity]) || (a.km - b.km));
  onRoute = onRoute.slice(0, 6);

  // Update pins
  map.getSource("alerts").setData({
    type: "FeatureCollection",
    features: onRoute.map(d => ({
      type: "Feature", geometry: pt(d.lon, d.lat),
      properties: { name: d.name, reason: d.reason, severity: d.severity, note: !affectsTrip(d) },
    })),
  });

  tripDisruptions = onRoute;
  updateBell(onRoute);
  renderAlertList(onRoute);
  loadBrief(name, route, onRoute, lon, lat, mine);
  if (travelMode === "drive") loadParking(lon, lat, route);      // parking only matters to a driver
}
