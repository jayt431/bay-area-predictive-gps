// ---- Committed trip view: step-through navigation ----
let tripSteps = [], stepIndex = 0;

function startTrip() {
  if (!tripRoute) return;
  document.body.classList.add("trip-mode");
  tripSteps = (tripRoute.legs || []).flatMap(leg => leg.steps || []);
  stepIndex = 0;

  const mins = Math.round(tripRoute.duration / 60);
  const miles = (tripRoute.distance / 1609.34).toFixed(1);
  document.getElementById("trip-eta").textContent = `▶ ${mins} min`;
  document.getElementById("trip-dist").textContent = ` · ${miles} mi`;
  document.getElementById("nav-drive").textContent = "▶ Simulate";
  document.getElementById("sim-tag").textContent = `◉ Simulating ${modeInfo().sim}`;
  // fitBounds leaves its padding on the map, and every later camera move
  // honours it. The route view's padding (a tall sheet at the bottom on a
  // phone, wide side panels on a desktop) is wrong for navigating, where
  // the trip panel sits on top on a phone and on the left on a desktop.
  map.setPadding(isPhone()
    ? { top: Math.round(document.getElementById("trip-panel").getBoundingClientRect().height) + 16,
        bottom: 40, left: 0, right: 0 }
    : { top: 0, bottom: 0, left: 380, right: 0 });

  renderTripBody();
  prepDrive();
  progressKm = 0;
  gotoStep(0);
  // On a phone or tablet, navigation follows you. On a laptop (Wi-Fi
  // location, no movement) it waits for a tap on "Use GPS" or "Simulate".
  if (navigator.geolocation && matchMedia("(pointer: coarse)").matches) startLive();
}

function endTrip() {
  stopDrive();
  stopLive();
  showLanes(-1, null);
  setFollowing(true);
  document.body.classList.remove("trip-mode");
  map.getSource("nav").setData(emptyFC());
  map.easeTo({ pitch: 0, bearing: 0, duration: 600 });
  fitRoute();
}

function stepBy(d) { stopDrive(); gotoStep(stepIndex + d); }

// Update just the instruction banner + list highlight for step i (no camera)
function updateStepBanner(i) {
  stepIndex = i;
  const step = tripSteps[i];
  document.getElementById("nav-instruction").textContent = step.maneuver.instruction;
  const next = tripSteps[i + 1];
  let sub = next ? `Then in ${fmtDist(step.distance)}: ${next.maneuver.instruction}` :
                   "Arriving at your destination";
  const near = disruptionNearStep(step.maneuver.location);
  if (near) sub += ` · <span class="${near.severity === 'red' ? 'danger' : 'warn'}">⚠ ${near.name} ahead</span>`;
  document.getElementById("nav-sub").innerHTML = sub;

  if (!driving) showLanes(i, null);
  document.getElementById("nav-prev").disabled = i === 0;
  document.getElementById("nav-next").disabled = i === tripSteps.length - 1;

  document.querySelectorAll(".step-item[data-step]").forEach(el =>
    el.classList.toggle("current", +el.dataset.step === i));
  const cur = document.querySelector(`.step-item[data-step="${i}"]`);
  if (cur) cur.scrollIntoView({ block: "nearest", behavior: "smooth" });
}

// Step mode: fly the camera to a maneuver, facing the direction of travel
function gotoStep(i) {
  if (i < 0 || i >= tripSteps.length) return;
  const step = tripSteps[i];
  const loc = step.maneuver.location;
  curPos = loc; curBearing = step.maneuver.bearing_after ?? 0;
  setFollowing(true);   // a deliberate step re-centers the camera
  map.easeTo({ center: loc, zoom: 16.5, pitch: 60, bearing: curBearing, duration: 900 });
  if (live) { setFollowing(false); updateStepBanner(i); return; }   // a preview; Re-center returns to you
  map.getSource("nav").setData(pt(loc[0], loc[1]));
  updateStepBanner(i);
}

// ---- Auto-drive: continuous fly-through along the route geometry ----
let driving = false, driveRAF = null, progressKm = 0, routeLineKm = 0, lastTs = 0;
let stepCumKm = [];      // distance from start to each maneuver
let smoothedBearing = null;  // eased camera heading, to avoid jitter
let speedMult = 3;       // 1× / 2× / 3×
let following = true;    // does the camera track the position?
let recentering = false; // playing the smooth snap-back animation
let curPos = null, curBearing = 0;  // latest position/heading, for re-center

function setFollowing(v) {
  following = v;
  const btn = document.getElementById("recenter-btn");
  if (btn) btn.style.display = v ? "none" : "flex";
}

function recenter() {
  setFollowing(true);
  if (!curPos) return;
  // Let the eased animation play without the per-frame jumpTo cutting it off
  recentering = true;
  const dur = 900;
  map.easeTo({ center: curPos, zoom: 16.5, pitch: 60, bearing: curBearing, duration: dur, easing: t => t * (2 - t) });
  setTimeout(() => { recentering = false; }, dur);
}
const DRIVE_BASE_SEC = 60;  // a full route plays in ~60s at 1× (compressed sim, not real time)

function prepDrive() {
  const coords = tripRoute.geometry.coordinates;
  routeLineKm = turf.length(turf.lineString(coords), { units: "kilometers" });
  // cumulative distance from start to each step's maneuver
  stepCumKm = [];
  let acc = 0;
  tripSteps.forEach((s, i) => { stepCumKm[i] = acc; acc += s.distance / 1000; });
}

function toggleDrive() { driving ? stopDrive() : startDrive(); }

function startDrive() {
  if (!tripSteps.length) return;
  stopLive();
  driving = true;
  document.getElementById("nav-drive").textContent = "⏸ Pause";
  document.getElementById("sim-tag").textContent = `◉ Simulating ${modeInfo().sim}`;
  if (progressKm >= routeLineKm) progressKm = 0;  // restart if at the end
  lastTs = 0; smoothedBearing = null;
  driveRAF = requestAnimationFrame(driveFrame);
}

function stopDrive() {
  driving = false;
  if (driveRAF) cancelAnimationFrame(driveRAF);
  const btn = document.getElementById("nav-drive");
  if (btn) btn.textContent = "▶ Simulate";
}

function driveFrame(ts) {
  if (!driving) return;
  if (!lastTs) lastTs = ts;
  const dt = (ts - lastTs) / 1000; lastTs = ts;

  progressKm += (routeLineKm / DRIVE_BASE_SEC) * speedMult * dt;
  if (progressKm >= routeLineKm) {
    progressKm = routeLineKm; drawDriveAt(progressKm);
    drawParkingGeometry();        // arrived: render curb lines + garages at destination
    stopDrive(); return;
  }
  drawDriveAt(progressKm);
  driveRAF = requestAnimationFrame(driveFrame);
}

const _driveLine = () => turf.lineString(tripRoute.geometry.coordinates);

function drawDriveAt(km) {
  const line = _driveLine();
  const here = turf.along(line, km, { units: "kilometers" }).geometry.coordinates;
  // Longer look-ahead => steadier heading (less jitter)
  const ahead = turf.along(line, Math.min(km + 0.06, routeLineKm), { units: "kilometers" }).geometry.coordinates;
  const target = turf.bearing(turf.point(here), turf.point(ahead));

  // Ease the camera heading toward the target via the shortest angle
  if (smoothedBearing === null) smoothedBearing = target;
  else {
    const diff = ((target - smoothedBearing + 540) % 360) - 180;
    smoothedBearing += diff * 0.12;
  }

  curPos = here; curBearing = smoothedBearing;
  // Position dot always advances; the camera only follows if not panned away
  map.getSource("nav").setData(pt(here[0], here[1]));
  if (following && !recentering) map.jumpTo({ center: here, zoom: 16.5, pitch: 60, bearing: smoothedBearing });

  showProgress(km);
}

// While moving (simulated or real), the banner shows what's coming next and
// how far: "In 400 ft · Turn left onto Lombard Street". Step-through keeps
// showing the maneuver on screen (updateStepBanner).
let movingKey = "";
function showProgress(km) {
  let i = 0;
  for (let k = 0; k < stepCumKm.length; k++) { if (stepCumKm[k] <= km + 0.0001) i = k; }
  const next = tripSteps[i + 1];
  const left = next ? Math.max(stepCumKm[i + 1] - km, 0) : null;
  showLanes(i + 1, left, true);
  const instruction = next ? next.maneuver.instruction : tripSteps[i].maneuver.instruction;
  let sub = next ? `In ${fmtDist(left * 1000)}` : "Arriving";
  const after = tripSteps[i + 2];
  if (after && left !== null && left < 0.3) sub += ` · then ${after.maneuver.instruction}`;
  const near = next && disruptionNearStep(next.maneuver.location);
  if (near) sub += ` · <span class="${near.severity === "red" ? "danger" : "warn"}">⚠ ${escapeHtml(near.name)} ahead</span>`;
  const key = `${instruction}|${sub}`;
  if (key === movingKey && i === stepIndex) return;   // touch the DOM only on a change
  movingKey = key;
  stepIndex = i;
  document.getElementById("nav-instruction").textContent = instruction;
  document.getElementById("nav-sub").innerHTML = sub;
  const target = next ? i + 1 : i;
  document.querySelectorAll(".step-item[data-step]").forEach(el =>
    el.classList.toggle("current", +el.dataset.step === target));
}

// ---- Live navigation: the device's own GPS ----
// One code path for every device: the browser's Geolocation API reports
// position as you move (iPhone, Android, tablet, laptop). Each fix is
// snapped to the route to find where you are along it; the banner, the
// lane card and the arrival time follow from that. Three fixes in a row
// off the route plans a new one from where you are. The screen is kept on
// (Wake Lock), because phones pause a page whose screen has gone dark —
// which is also the limit: the page must stay open, there's no background
// navigation or CarPlay without a native app.
let live = false, liveWatch = null, wakeLock = null;
let offRouteFixes = 0, rerouting = false, arrived = false;
const OFF_ROUTE_M = 50;    // further than this from the line (or the fix's own error) is "off"
const OFF_ROUTE_FIXES = 3; // in a row, so one bad fix in a tunnel doesn't reroute
const ARRIVED_M = 35;

function toggleLive() { live ? stopLive() : startLive(); }

function startLive() {
  if (!navigator.geolocation) { setNavNote("This browser can't share its location."); return; }
  stopDrive();
  live = true; arrived = false; offRouteFixes = 0; movingKey = "";
  document.getElementById("nav-live").textContent = "■ Stop GPS";
  document.getElementById("sim-tag").textContent = "◉ Live GPS · finding you…";
  setFollowing(true);
  keepScreenOn();
  liveWatch = navigator.geolocation.watchPosition(onFix, onFixError,
    { enableHighAccuracy: true, maximumAge: 2000, timeout: 20000 });
}

function stopLive() {
  if (liveWatch !== null) navigator.geolocation.clearWatch(liveWatch);
  liveWatch = null;
  live = false;
  if (wakeLock) { wakeLock.release().catch(() => {}); wakeLock = null; }
  const btn = document.getElementById("nav-live");
  if (btn) btn.textContent = "◉ Use GPS";
}

async function keepScreenOn() {
  try { wakeLock = await navigator.wakeLock.request("screen"); } catch { wakeLock = null; }
}
// The lock is dropped whenever the page is hidden; take it back on return.
document.addEventListener("visibilitychange", () => {
  if (live && document.visibilityState === "visible") keepScreenOn();
});

function setNavNote(text) { document.getElementById("nav-sub").textContent = text; movingKey = ""; }

function onFixError(err) {
  if (err.code === 1) {                     // permission denied: no point retrying
    stopLive();
    setNavNote("Location is off for this site. Allow it in your browser's settings, or use Simulate.");
    document.getElementById("sim-tag").textContent = "◉ Location blocked";
  } else {
    document.getElementById("sim-tag").textContent = "◉ Live GPS · waiting for a signal…";
  }
}

function onFix(pos) {
  if (!live || !tripRoute) return;
  const here = [pos.coords.longitude, pos.coords.latitude];
  const accuracy = pos.coords.accuracy || 0;
  document.getElementById("sim-tag").textContent =
    `◉ Live GPS · ±${Math.round(accuracy)} m${accuracy > 100 ? " · weak signal" : ""}`;

  const line = _driveLine();
  const snap = turf.nearestPointOnLine(line, turf.point(here), { units: "kilometers" });
  const offM = snap.properties.dist * 1000;
  const km = Math.min(snap.properties.location, routeLineKm);

  if (offM > Math.max(OFF_ROUTE_M, accuracy)) {
    if (++offRouteFixes >= OFF_ROUTE_FIXES && !rerouting) reroute(here);
  } else offRouteFixes = 0;
  const onRoute = offRouteFixes === 0;
  const shown = onRoute ? snap.geometry.coordinates : here;

  // Heading: the device's own while it's moving, else the road's direction.
  const moving = pos.coords.speed != null && pos.coords.speed > 1.5;
  const ahead = turf.along(line, Math.min(km + 0.03, routeLineKm), { units: "kilometers" }).geometry.coordinates;
  const bearing = moving && pos.coords.heading != null && !isNaN(pos.coords.heading)
    ? pos.coords.heading : turf.bearing(turf.point(shown), turf.point(ahead));

  curPos = shown; curBearing = bearing; progressKm = km;
  map.getSource("nav").setData(pt(shown[0], shown[1]));
  if (following && !recentering)
    map.easeTo({ center: shown, zoom: 16.5, pitch: 60, bearing, duration: 900, easing: t => t });
  if (rerouting) return;

  const dest = tripRoute.geometry.coordinates[tripRoute.geometry.coordinates.length - 1];
  const toEnd = turf.distance(turf.point(here), turf.point(dest), { units: "kilometers" }) * 1000;
  if (!arrived && (toEnd < ARRIVED_M || (onRoute && routeLineKm - km < ARRIVED_M / 1000))) return arrive();
  if (onRoute) { showProgress(km); updateLiveEta(km); }
}

// Time left: the remaining steps, plus the unfinished part of this one.
function updateLiveEta(km) {
  let secs = 0;
  tripSteps.forEach((s, k) => {
    const start = stepCumKm[k], len = s.distance / 1000;
    if (start >= km) secs += s.duration;
    else if (start + len > km && len > 0) secs += s.duration * (start + len - km) / len;
  });
  const mins = Math.max(1, Math.round(secs / 60));
  const at = new Date(Date.now() + secs * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  document.getElementById("trip-eta").textContent = `▶ ${mins} min`;
  document.getElementById("trip-dist").textContent = ` · ${((routeLineKm - km) / 1.60934).toFixed(1)} mi · ${at}`;
}

function arrive() {
  arrived = true;
  stopLive();
  showLanes(-1, null);
  document.getElementById("nav-instruction").textContent = `You've arrived at ${tripName || "your destination"}.`;
  setNavNote("");
  document.getElementById("sim-tag").textContent = "◉ Arrived";
  if (travelMode === "drive") drawParkingGeometry();
}

// Off the route: plan again from here to the stops not yet reached.
async function reroute(here) {
  rerouting = true;
  setNavNote("Off route · finding a new way…");
  // Which stop you're heading to: each Mapbox leg ends at one stop.
  let legStart = 0, leg = 0;
  (tripRoute.legs || []).forEach((l, k) => {
    if (stepIndex >= legStart) leg = k;
    legStart += (l.steps || []).length;
  });
  const remaining = stops.slice(leg);
  const fresh = remaining.length
    ? await fetchRoute(modeInfo().profile, remaining, { from: { lon: here[0], lat: here[1] }, now: true })
    : null;
  if (live && fresh) {
    tripRoute = fresh;
    tripSteps = (fresh.legs || []).flatMap(l => l.steps || []);
    prepDrive();
    map.getSource("route").setData({ type: "Feature", geometry: fresh.geometry, properties: {} });
    renderTripBody();
    laneKey = ""; movingKey = "";
    setNavNote("New route found.");
  } else if (live) {
    setNavNote("Couldn't find a new route. Head back toward the line.");
  }
  offRouteFixes = 0;
  rerouting = false;
}

function cycleSpeed() {
  speedMult = speedMult === 3 ? 1 : speedMult + 1;
  document.getElementById("nav-speed").textContent = `${speedMult}×`;
}

// ---- Lane guidance ----
// Mapbox attaches lane data to the banner of the step *before* a turn —
// the stretch you drive while approaching it: one entry per lane, left to
// right, with the directions painted on it and whether it's a lane you can
// take for this route. Merges, ramps and forks get a heads-up even where
// there's no lane data.
const MANEUVER_TAG = { merge: "MERGE", "on ramp": "RAMP", "off ramp": "EXIT", fork: "FORK" };
// Road-marking arrows, drawn in a 28×32 box: a stem from the bottom, then
// the turn. Rotating one straight arrow ran the turns off the edge.
const LANE_ARROW = {
  straight:       ["M14 29 V7", "M8 13 L14 7 L20 13"],
  left:           ["M17 29 V17 Q17 11 11 11 H5", "M9 7 L5 11 L9 15"],
  right:          ["M11 29 V17 Q11 11 17 11 H23", "M19 7 L23 11 L19 15"],
  "slight left":  ["M16 29 V18 L8 9", "M8 15 V9 H14"],
  "slight right": ["M12 29 V18 L20 9", "M20 15 V9 H14"],
  "sharp left":   ["M18 29 V14 Q18 9 13 11 L6 18", "M6 12 V18 H12"],
  "sharp right":  ["M10 29 V14 Q10 9 15 11 L22 18", "M22 12 V18 H16"],
  uturn:          ["M18 29 V13 A5 5 0 0 0 8 13 V22", "M4 18 L8 22 L12 18"],
};
let laneKey = "";

function laneGuidance(i) {
  const step = tripSteps[i], prev = tripSteps[i - 1];
  if (!step || !prev || travelMode !== "drive") return null;
  const banner = (prev.bannerInstructions || []).find(b =>
    b.sub && (b.sub.components || []).some(c => c.type === "lane"));
  let lanes = banner ? banner.sub.components.filter(c => c.type === "lane") : null;
  // Every lane works, or none is marked: there's nothing to tell the driver.
  if (lanes && (lanes.every(l => l.active) || !lanes.some(l => l.active))) lanes = null;
  const tag = MANEUVER_TAG[step.maneuver.type] || null;
  if (!lanes && !tag) return null;
  // Show from where Mapbox's banner starts, at least ~0.3 mi out on a quick
  // street; a merge with no banner gets half a kilometre.
  return { lanes, tag, fromKm: Math.max((banner ? banner.distanceAlongGeometry : 500) / 1000, 0.5) };
}

function laneSvg(lane) {
  const lit = d => lane.active && (!lane.active_direction || d === lane.active_direction);
  // Unlit arrows first so the lit one is drawn on top.
  const dirs = [...lane.directions].sort((a, b) => lit(a) - lit(b));
  const paths = dirs.map(d => `<path class="${lit(d) ? "on" : ""}" d="${(LANE_ARROW[d] || LANE_ARROW.straight).join(" ")}"/>`);
  return `<div class="lane${lane.active ? " ok" : ""}"><svg viewBox="0 0 28 32">${paths.join("")}</svg></div>`;
}

// "Use the left 2 of 4 lanes", "Use the right lane", "Use the middle 2 lanes".
function laneSummary(lanes) {
  const ok = lanes.map((l, k) => l.active ? k : -1).filter(k => k >= 0);
  const n = lanes.length, count = ok.length;
  const word = count === 1 ? "lane" : `${count} lanes`;
  let where = "highlighted";
  if (ok[0] === 0 && ok[count - 1] === count - 1) where = "left";
  else if (ok[count - 1] === n - 1 && ok[0] === n - count) where = "right";
  else if (ok[count - 1] - ok[0] === count - 1) where = "middle";
  return count === 1 ? `Use the <b>${where} lane</b> of ${n}` : `Use the <b>${where} ${word}</b> of ${n}`;
}

// Show the guidance for maneuver i. `km` is the distance left to it (auto-
// drive), or null when the camera is at the maneuver (step-through).
function showLanes(i, km, approaching) {
  const card = document.getElementById("lane-card");
  const g = i >= 0 ? laneGuidance(i) : null;
  const visible = g && (km === null ? !approaching : km <= g.fromKm);
  const key = visible ? `${i}|${km === null ? "here" : fmtDist(km * 1000)}` : "";
  if (key === laneKey) return;              // redraw only when something changed
  laneKey = key;
  if (!visible) { card.classList.remove("show"); return; }
  const when = km === null ? "Here" : `In ${fmtDist(km * 1000)}`;
  card.innerHTML = `
    <div class="lane-head"><span class="in">${when}</span><span>${g.tag ? `<span class="lane-tag">${g.tag}</span> ` : ""}${
      escapeHtml(tripSteps[i].maneuver.instruction)}</span></div>
    ${g.lanes ? `<div class="lanes">${g.lanes.map(laneSvg).join("")}</div>
                 <div class="lane-say">${laneSummary(g.lanes)}</div>` : ""}`;
  card.classList.add("show");
}

// Nearest on-route disruption to a step location, if close (<600m)
function disruptionNearStep(loc) {
  let best = null, bestD = 0.6;
  // Only what can slow you (affectsTrip): a blocked sidewalk isn't worth a
  // warning while driving, any more than it raises the trip's risk.
  tripDisruptions.filter(affectsTrip).forEach(d => {
    const km = turf.distance(turf.point(loc), turf.point([d.lon, d.lat]), { units: "kilometers" });
    if (km < bestD) { bestD = km; best = d; }
  });
  return best;
}

function renderTripBody() {
  let html = "";
  // What can slow you only; notes (a blocked sidewalk) stay in the alert panel.
  const headsUp = tripDisruptions.filter(affectsTrip);
  if (headsUp.length) {
    html += `<span class="mono-label trip-sec-title">Heads up on the way</span>`;
    html += headsUp.map(d => `
      <div class="alert-item"><div class="alert-dot ${d.severity}"></div>
      <div><div class="alert-name">${escapeHtml(d.name)}</div><div class="alert-reason">${escapeHtml(d.reason)}</div></div></div>`).join("");
  }
  html += `<span class="mono-label trip-sec-title">Directions</span>`;
  html += tripSteps.map((s, i) => `
    <div class="step-item" data-step="${i}" onclick="gotoStep(${i})" style="cursor:pointer">
      <div>${s.maneuver.instruction}</div><div class="step-dist">${fmtDist(s.distance)}</div></div>`).join("");

  const streets = currentZones.filter(z => z.type !== "garage");
  html += `<span class="mono-label trip-sec-title">Parking at destination</span>`;
  html += streets.length
    ? streets.map(z => `<div class="step-item"><div><span class="pk-badge metered">Metered</span> ${z.name}</div>
      <div class="step-dist">${z.count} spaces</div></div>`).join("")
    : `<div class="alert-empty">No metered parking data near here.</div>`;

  document.getElementById("trip-body").innerHTML = html;
}

function fmtDist(m) {
  return m < 300 ? `${Math.round(m / 0.3048 / 10) * 10} ft` : `${(m / 1609.34).toFixed(1)} mi`;
}
