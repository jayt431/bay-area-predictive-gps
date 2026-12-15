// ---- Saved destinations (persisted in the browser via localStorage) ----
function loadSaved() {
  try { return JSON.parse(localStorage.getItem(SAVED_KEY)) || []; }
  catch { return []; }
}
function persistSaved() {
  if (myPlaces) { myPlaces.saved = saved.map(({ name, lat, lon }) => ({ name, lat, lon })); savePlaces(); }
  else { try { localStorage.setItem(SAVED_KEY, JSON.stringify(saved)); } catch {} }
}
function isSaved(name) { return saved.some(s => s.name === name); }

function toggleSaveCurrent() {
  if (!currentDest) return;
  if (isSaved(currentDest.name)) saved = saved.filter(s => s.name !== currentDest.name);
  else saved.push({ ...currentDest });
  persistSaved(); renderSaved(); updateStar();
}

function removeSaved(nameEnc) {
  const name = unescape(nameEnc);
  saved = saved.filter(s => s.name !== name);
  persistSaved(); renderSaved(); updateStar();
}

function renderSaved() {
  const section = document.getElementById("saved-section");
  const row = document.getElementById("saved-row");
  section.hidden = !saved.length;
  row.innerHTML = saved.map(s => `
    <div class="saved-chip">
      <button class="go" onclick="pickDestination(${+s.lon},${+s.lat},'${escape(s.name)}')">${escapeHtml(s.name)}</button>
      <button class="x" onclick="removeSaved('${escape(s.name)}')" aria-label="Remove ${escapeHtml(s.name)}">${icon("close")}</button>
    </div>`).join("");
}

function updateStar() {
  const btn = document.getElementById("star-btn");
  const on = currentDest && isSaved(currentDest.name);
  btn.classList.toggle("on", !!on);
  btn.setAttribute("aria-pressed", !!on);
  btn.title = on ? "Remove from saved" : "Save destination";
}

// ---- Layout: phones get one bottom sheet; the map fits around it ----
const isPhone = () => window.matchMedia("(max-width: 640px)").matches;

// Room around a route when the map zooms to it. On a desktop the side
// panel takes the left 380 px and the buttons the top right; on a phone
// the panel is a sheet over the bottom, and desktop margins are wider
// than the screen.
function fitPadding() {
  if (!isPhone()) return { top: 96, bottom: 70, left: 440, right: 70 };
  const sheet = document.getElementById("side").getBoundingClientRect().height || innerHeight * 0.45;
  return { top: 84, bottom: Math.min(sheet, innerHeight * 0.62) + 32, left: 32, right: 32 };
}

// Close the route: back to the search sheet, nothing drawn.
function clearRoute() {
  currentDest = null; tripRoute = null; routeOptions = {}; stops = []; routeSeq++;
  setAddingStop(false);
  ["route", "dest", "alerts", "pstreets", "pbuildings", "pmeters"].forEach(id => {
    if (map.getSource(id)) map.getSource(id).setData(emptyFC());
  });
  ["route-summary", "parking-panel"].forEach(id => document.getElementById(id).classList.remove("open"));
  document.body.classList.remove("has-route", "trip-mode", "multi-stop");
  document.getElementById("search-input").value = "";
  updateBell([]); renderAlertList([]); updateStar();
}


// ---- Where from: home, current location, or any place ----
// Your real home and saved places live on the server behind the schedule
// passcode (the map is a public demo); until it's unlocked, routes start
// from the demo home and saved places stay in this browser.
async function loadMyPlaces() {
  let res;
  try { res = await fetch("/api/places", { headers: schedHeaders() }); } catch { return; }
  if (!res.ok) { myPlaces = null; updateFromUI(); return; }
  myPlaces = await res.json();
  // Places saved in this browser before unlocking join the server's list.
  const local = loadSaved().filter(l => !myPlaces.saved.some(s => s.name === l.name));
  if (local.length) {
    myPlaces.saved = [...myPlaces.saved, ...local.map(({ name, lat, lon }) => ({ name, lat, lon }))];
    await savePlaces();
    try { localStorage.removeItem(SAVED_KEY); } catch {}
  }
  saved = myPlaces.saved.slice();
  renderSaved(); updateStar();
  if (myPlaces.home) {
    home = { label: myPlaces.home.name, lat: myPlaces.home.lat, lon: myPlaces.home.lon };
    if (origin.kind === "home") setOrigin({ name: "Home", lat: home.lat, lon: home.lon, kind: "home" });
  }
  updateFromUI();
  loadToday();          // unlocked: show what's coming up
}

// ---- Coming up: your next scheduled trips, on the home view ----
// The app's promise is knowing before you leave, so the first screen says
// what's next and how it looks, rather than waiting for a notification.
// Each row carries the forecast from the alert already sent for it, or
// when that alert is due. Tapping one plans it on the map for its time.
// Only shown once the schedule is unlocked; a visitor sees the plain map.
let todayTrips = [];

async function loadToday() {
  const box = document.getElementById("today");
  try {
    const [sched, log] = await Promise.all([
      fetch("/api/schedule", { headers: schedHeaders() }),
      fetch("/api/predictions?days=3", { headers: schedHeaders() }),
    ]);
    if (!sched.ok) { box.hidden = true; return; }
    todayTrips = ((await sched.json()).trips || []).filter(t => t.hours_away <= 36).slice(0, 4);
    const forecasts = {};
    if (log.ok) ((await log.json()).items || []).forEach(f => { forecasts[f.id] = f; });
    box.hidden = !todayTrips.length;
    document.getElementById("today-list").innerHTML = todayTrips.map((t, i) => {
      const f = forecasts[`${t.id}:${t.next_at}`];
      const badge = f && f.risk ? `<span class="today-fc brief-risk ${escapeHtml(f.risk)}">${RISK_WORD[f.risk] || "Forecast"}</span>`
        : `<span class="today-fc">${forecastDue(new Date(t.next_at))}</span>`;
      const how = (MODES.find(m => m.id === t.mode) || MODES[0]).label;
      return `<button class="today-row" onclick="goToTrip(${i})">
        <div class="today-main">
          <div class="today-name">${escapeHtml(t.label || t.destination)}</div>
          <div class="today-when">Arrive ${dayAndTime(new Date(t.next_at))} · ${how}</div>
        </div>${badge}</button>`;
    }).join("");
  } catch { box.hidden = true; }
}

function dayAndTime(d) {
  const days = Math.round((new Date(d).setHours(0, 0, 0, 0) - new Date().setHours(0, 0, 0, 0)) / 86400000);
  const day = days === 0 ? "today" : days === 1 ? "tomorrow" : d.toLocaleDateString([], { weekday: "short" });
  return `${day} ${d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`;
}

// When the alert for a trip goes out (alerts.alert_due_at): 8 PM the
// evening before a morning trip, 7 AM the day of a later one.
function forecastDue(start) {
  const due = new Date(start);
  if (start.getHours() < 12) { due.setDate(due.getDate() - 1); due.setHours(20, 0, 0, 0); }
  else due.setHours(7, 0, 0, 0);
  return new Date() < due ? `Forecast at ${due.getHours() === 20 ? "8 PM" : "7 AM"}` : "Tap to check";
}

function goToTrip(i) {
  const t = todayTrips[i];
  if (!t) return;
  if (MODES.some(m => m.id === t.mode)) { travelMode = t.mode; try { localStorage.setItem(MODE_KEY, t.mode); } catch {} }
  timeValue = t.next_at;                 // arrive by the trip's time
  setTimeMode("arrive", { route: false });     // pickDestination plans it
  pickDestination(t.dest_lon, t.dest_lat, escape(t.label || t.destination));
}

async function savePlaces() {
  if (!myPlaces) return;
  try {
    const res = await fetch("/api/places", {
      method: "PUT", headers: schedHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify(myPlaces),
    });
    if (res.ok) myPlaces = await res.json();
  } catch {}
}

function setOrigin(o, { route = true } = {}) {
  origin = o;
  updateFromUI();
  if (window.map && map.getSource && map.getSource("me")) map.getSource("me").setData(pt(o.lon, o.lat));
  if (!route) return;
  if (currentDest) loadRoutes();
  else if (window.map && map.flyTo) map.flyTo({ center: [o.lon, o.lat], zoom: Math.max(map.getZoom(), 12) });
}

function useHome() { setOrigin({ name: "Home", lat: home.lat, lon: home.lon, kind: "home" }); }

// ⇅: the destination becomes the start and the start the destination —
// "how do I get back?" in one tap. Home and your current location become
// a fixed point once they're the destination.
function swapTrip() {
  if (!currentDest) return;
  const from = origin;
  const fromName = from.kind === "home" ? (myPlaces && myPlaces.home ? myPlaces.home.name : "Home")
    : from.kind === "here" ? "Your location" : from.name;
  const to = currentDest;
  // Swapping back onto Home makes the start Home again, not a copy of it.
  const isHome = Math.abs(to.lat - home.lat) < 1e-5 && Math.abs(to.lon - home.lon) < 1e-5;
  setOrigin(isHome ? { name: "Home", lat: home.lat, lon: home.lon, kind: "home" }
                   : { name: to.name, lat: to.lat, lon: to.lon, kind: "place" }, { route: false });
  // With several stops the whole trip runs backwards.
  setStops([...stops.slice(0, -1).reverse(), { name: fromName, lon: from.lon, lat: from.lat }]);
}

// ---- Start from where you are ----
// Trips start from your current location by default: on opening, the
// browser's position replaces Home as the starting point (it asks once if
// it hasn't been allowed yet). Denied or unavailable falls back to Home
// and says why. Coming back to the app refreshes the position, and only
// re-plans if you've actually moved — never in the middle of a trip.
const MOVED_M = 150;
let lastHere = null;       // the most recent position fix, if any

// Why trips aren't starting from your location, if they aren't. Kept in a
// variable so a later redraw of the From box (places loading after
// unlock, say) doesn't wipe it.
let fromMessage = "";
function fromNote(text) {
  fromMessage = text || "";
  const note = document.getElementById("from-note");
  note.hidden = !fromMessage;
  note.textContent = fromMessage;
}

function locate({ quiet = false, maxAge = 60000 } = {}) {
  return new Promise(resolve => {
    if (!navigator.geolocation) {
      fromNote(quiet ? "" : "This browser can't share its location."); resolve(null); return;
    }
    if (!quiet) fromNote("Finding you…");
    navigator.geolocation.getCurrentPosition(
      pos => resolve(lastHere = { lat: pos.coords.latitude, lon: pos.coords.longitude }),
      err => {
        const why = err.code === 1 ? "Location is off for this site" : "Couldn't find your location";
        fromNote(quiet ? "" : origin.kind === "home" ? `${why}, so trips start from ${startName()}.` : `${why}.`);
        resolve(null);
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: maxAge });
  });
}

// Trips are planned inside the Bay Area. Someone opening the app elsewhere
// keeps the downtown start instead of being offered a 40-hour drive.
const inBay = p => p.lat > 36.9 && p.lat < 38.9 && p.lon > -123.6 && p.lon < -121.2;

async function useCurrentLocation() {
  const here = await locate();
  if (!here) return;
  if (!inBay(here)) { fromNote(`You're outside the Bay Area, so trips start from ${startName()}.`); return; }
  fromNote("");
  setOrigin({ name: "Current location", ...here, kind: "here" });
}

const hasHome = () => !!(myPlaces && myPlaces.home);
const startName = () => hasHome() ? "home" : "downtown San Francisco";

async function startFromCurrentLocation() {
  let state = "prompt";
  try { state = (await navigator.permissions.query({ name: "geolocation" })).state; } catch {}
  // Only when it's already allowed. The first ask waits for a tap (home.js).
  if (state !== "granted") { document.getElementById("welcome").hidden = welcomeSeen() || hasHome(); return; }
  const here = await locate({ quiet: true });
  // Don't override a start you picked yourself while the position was coming in.
  if (here && inBay(here) && origin.kind === "home") setOrigin({ name: "Current location", ...here, kind: "here" });
}

document.addEventListener("visibilitychange", async () => {
  if (document.visibilityState !== "visible" || !origin || origin.kind !== "here") return;
  if (document.body.classList.contains("trip-mode")) return;
  const here = await locate({ quiet: true, maxAge: 30000 });
  if (!here || origin.kind !== "here") return;
  const moved = turf.distance(turf.point([origin.lon, origin.lat]), turf.point([here.lon, here.lat]), { units: "meters" });
  if (moved > MOVED_M) setOrigin({ name: "Current location", ...here, kind: "here" });
});

// The From box shows where routes start, and offers to make a non-home
// start your home (only with the passcode — home is stored on the server).
function updateFromUI() {
  const input = document.getElementById("from-input");
  // Home and current location show as placeholders: the box stays empty
  // and ready to type a different start into.
  if (document.activeElement !== input) input.value = origin.kind === "place" ? origin.name : "";
  input.placeholder = origin.kind === "home" ? (hasHome() ? `Home, ${myPlaces.home.name}` : SAMPLE_START)
    : origin.kind === "here" ? "Current location" : "";
  const homeBtn = document.getElementById("from-home");
  homeBtn.hidden = !hasHome();                 // nothing to go back to until you've set one
  homeBtn.classList.toggle("on", origin.kind === "home");
  document.getElementById("from-here").classList.toggle("on", origin.kind === "here");
  const note = document.getElementById("from-note");
  if (origin.kind === "home") { note.hidden = !fromMessage; note.textContent = fromMessage; return; }
  fromMessage = "";
  if (origin.kind === "here") {
    // Offer "make this home" only while there's no home yet.
    note.hidden = !(myPlaces && !myPlaces.home);
    note.innerHTML = note.hidden ? "" : `Starting from your location. <button onclick="makeHome()">Make this home</button>`;
    return;
  }
  note.hidden = false;
  note.innerHTML = myPlaces
    ? `Starting from ${escapeHtml(origin.name)}. <button onclick="makeHome()">Make this home</button>`
    : `Starting from ${escapeHtml(origin.name)}`;
}

async function makeHome() {
  if (!myPlaces) return;
  const name = origin.kind === "here" ? "Current location" : origin.name;
  myPlaces.home = { name, lat: origin.lat, lon: origin.lon };
  await savePlaces();
  home = { label: name, lat: origin.lat, lon: origin.lon };
  setOrigin({ name: "Home", lat: home.lat, lon: home.lon, kind: "home" });
}

function wireFromSearch() {
  const input = document.getElementById("from-input");
  attachPlaceSearch({
    input, box: document.getElementById("from-sugg"),
    onPick: p => setOrigin({ name: p.name, lon: p.lon, lat: p.lat, kind: "place" }),
  });
  input.addEventListener("blur", () => setTimeout(() => {
    // Emptying a typed start goes back to the default: where you are if
    // that's known, else Home. Tapping in and out changes nothing.
    if (!input.value.trim() && origin.kind === "place") {
      if (lastHere) setOrigin({ name: "Current location", ...lastHere, kind: "here" }); else useHome();
    } else updateFromUI();
  }, 150));
}
