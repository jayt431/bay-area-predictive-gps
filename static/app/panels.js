// Traffic now against what's usual at this hour (driving only).
function trafficDelta(route) {
  return travelMode === "drive" && route.duration_typical != null
    ? Math.round((route.duration - route.duration_typical) / 60) : null;
}

function updateTraffic(route) {
  const el = document.getElementById("rs-traffic");
  const delta = trafficDelta(route);
  if (delta == null) { el.hidden = true; return; }
  el.hidden = false;
  // First how much traffic is in this time at all (against empty roads),
  // then how that compares with a normal day at this hour.
  const inTraffic = route.freeFlow != null ? Math.round((route.duration - route.freeFlow) / 60) : null;
  const versus = delta >= 3 ? `${delta} min worse than usual` : delta <= -3 ? `${-delta} min lighter than usual` : "normal";
  const hour = timeMode === "now" ? "for this time" : "for that time";
  el.className = "rs-traffic" + (delta >= 10 ? " bad" : delta >= 3 ? " slow" : delta <= -3 ? " fast" : "");
  el.textContent = inTraffic == null
    ? (delta >= 3 || delta <= -3 ? `Traffic is ${versus} ${hour}` : `Traffic is normal ${hour}`)
    : inTraffic >= 12 ? `Traffic is ${versus} ${hour}`       // the forecast below gives the minutes
    : inTraffic >= 5 ? `Includes about ${inTraffic} min of traffic, ${versus} ${hour}`
    : delta >= 3 ? `Light traffic, but ${versus} ${hour}` : timeMode === "now" ? "Roads are clear" : "Roads are usually clear then";
}

function updateSummary(name, route) {
  document.body.classList.add("has-route");
  document.getElementById("route-summary").classList.remove("planning", "failed");
  document.getElementById("route-error").hidden = true;
  updateTraffic(route);
  const when = document.getElementById("rs-when");
  when.innerHTML = route.leaveAt && route.arriveAt
    ? timeMode === "now" && !route.transit ? `Arrive <b>${whenText(route.arriveAt)}</b>`
      : `Leave <b>${whenText(route.leaveAt)}</b>, arrive <b>${route.arriveAt.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</b>`
    : "";
  document.getElementById("route-summary").classList.add("open");
  document.getElementById("rs-dest").textContent = stops.length > 1 ? `${stops.length} stops to ${name}` : name;
  document.body.classList.toggle("multi-stop", stops.length > 1);
  renderStopList(route);
  const miles = (route.distance / 1609.34).toFixed(1);
  document.getElementById("rs-eta").innerHTML = formatDuration(route.duration).replace(/ ?([a-z]+)/g, "<small>$1</small>");
  document.getElementById("rs-dist").textContent = `${miles} miles`;
}

function updateBell(onRoute) {
  const badge = document.getElementById("bell-badge");
  const counted = onRoute.filter(affectsTrip);
  if (!counted.length) { badge.style.display = "none"; return; }
  badge.style.display = "flex";
  badge.textContent = counted.length;
  badge.style.background = onRoute.some(d => d.severity === "red") ? "var(--red)" : "var(--yellow)";
}

function renderAlertList(onRoute) {
  const counted = onRoute.filter(affectsTrip).length;
  document.getElementById("alert-count").textContent = counted ? `${counted}` : "";
  const el = document.getElementById("alert-list");
  // Collapse the minor list whenever the route changes
  document.getElementById("alert-panel").classList.remove("show-minor");

  if (!onRoute.length) {
    el.innerHTML = `<div class="alert-empty">${currentDest ? "Nothing on this route." : "Plan a trip to see what's on the way."}</div>`;
    return;
  }
  const urgent = onRoute.filter(affectsTrip);
  const minor  = onRoute.filter(d => !affectsTrip(d));
  const row = d => `
    <div class="alert-item">
      <div class="alert-dot ${d.severity}"></div>
      <div><div class="alert-name">${escapeHtml(d.name)}</div><div class="alert-reason">${escapeHtml(d.reason)}</div></div>
    </div>`;

  let html = urgent.length
    ? urgent.map(row).join("")
    : '<div class="alert-empty">No crashes, closures or big events on this route.</div>';

  if (minor.length) {
    html += `<button class="alert-more" onclick="toggleMinor(event)">
      <span>${minor.length} minor ${minor.length === 1 ? "note" : "notes"}</span>${icon("chev", "chev")}</button>`;
    html += `<div id="alert-minor">${minor.map(row).join("")}</div>`;
  }
  el.innerHTML = html;
}

function toggleMinor(e) {
  e.stopPropagation();
  document.getElementById("alert-panel").classList.toggle("show-minor");
}

// The three top-right panels share the same corner, so only one is open at a time.
const TOP_PANELS = ["alert-panel", "feed-panel", "sched-panel"];
function openOnlyPanel(id) {
  const opening = !document.getElementById(id).classList.contains("open");
  TOP_PANELS.forEach(p => document.getElementById(p).classList.remove("open"));
  if (opening) document.getElementById(id).classList.add("open");
  syncPanelButtons();
  return opening;
}

function toggleAlerts() { openOnlyPanel("alert-panel"); }
function closePanels() { TOP_PANELS.forEach(p => document.getElementById(p).classList.remove("open")); syncPanelButtons(); }

const PANEL_BUTTON = { "alert-panel": "bell", "feed-panel": "nearby-btn", "sched-panel": "sched-btn" };
function syncPanelButtons() {
  TOP_PANELS.forEach(p => document.getElementById(PANEL_BUTTON[p]).setAttribute("aria-expanded", document.getElementById(p).classList.contains("open")));
}
document.addEventListener("keydown", e => { if (e.key === "Escape") closePanels(); });
