// ---- The first screen ----
// What a stranger sees: what this is, a trip to try, and the big crowds
// coming up, each one tap from a forecast. The location prompt waits for a
// tap on "Use my location": asked cold on load, most people refuse, and a
// refusal is hard to undo.
const SEEN_KEY = "bapg_seen";

function welcomeSeen() { try { return !!localStorage.getItem(SEEN_KEY); } catch { return false; } }

function closeWelcome() {
  try { localStorage.setItem(SEEN_KEY, "1"); } catch {}
  document.getElementById("welcome").hidden = true;
}

async function welcomeLocate() {
  closeWelcome();
  await useCurrentLocation();
}

function openAbout() { applyTheme(); document.getElementById("about").showModal(); }

let toastTimer = null;
function toast(text) {
  const el = document.getElementById("toast");
  el.textContent = text;
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), 3200);
}

// ---- Big crowds coming up ----
let crowdEvents = [];

async function loadCrowds() {
  const found = await fetchEvents(new Date(), new Date(Date.now() + 13 * 86400000));
  // One row per event, soonest first, and only ones you could still get to.
  crowdEvents = found.filter(e => new Date(e.start) > Date.now()).sort((a, b) => a.start.localeCompare(b.start)).slice(0, 4);
  document.getElementById("crowds").hidden = !crowdEvents.length;
  document.getElementById("crowds-list").innerHTML = crowdEvents.map((e, i) => {
    const d = new Date(e.start);
    return `<button class="crowd-row" onclick="planCrowd(${i})">
      <span class="crowd-day"><b>${d.getDate()}</b>${d.toLocaleDateString([], { weekday: "short" })}</span>
      <span class="crowd-main"><span class="crowd-name">${escapeHtml(e.name)}</span>
        <span class="crowd-where">${escapeHtml(e.venue)}, ${d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</span></span>
      ${icon("right")}</button>`;
  }).join("");
}

// Going to it: arrive half an hour before it starts.
function planCrowd(i) {
  const e = crowdEvents[i];
  timeValue = localIso(new Date(Math.max(new Date(e.start) - 30 * 60000, Date.now() + 60 * 60000)));
  setTimeMode("arrive", { route: false });
  pickDestination(e.lon, e.lat, escape(e.venue));
}

// ---- Sharing a trip ----
// The trip rides after the #, which browsers never send to a server, so a
// shared address doesn't end up in anyone's logs.
async function shareTrip() {
  if (!currentDest) return;
  const q = new URLSearchParams({ to: `${currentDest.lat.toFixed(5)},${currentDest.lon.toFixed(5)}`, name: currentDest.name, by: travelMode });
  if (timeMode !== "now" && timeValue) q.set(timeMode, timeValue);
  const url = `${location.origin}/#${q}`;
  try {
    if (navigator.share && isPhone()) await navigator.share({ title: `Trip to ${currentDest.name}`, url });
    else { await navigator.clipboard.writeText(url); toast("Link copied. It has the destination and time, not your start."); }
  } catch (err) { if (err.name !== "AbortError") toast("Couldn't copy the link."); }
}

function openSharedTrip() {
  const q = new URLSearchParams(location.hash.slice(1));
  const [lat, lon] = (q.get("to") || "").split(",").map(Number);
  if (!inBay({ lat, lon })) return false;
  history.replaceState(null, "", location.pathname);
  if (MODES.some(m => m.id === q.get("by"))) travelMode = q.get("by");
  for (const when of ["leave", "arrive"]) {
    if (q.get(when) && new Date(q.get(when)) > new Date()) { timeValue = q.get(when).slice(0, 16); setTimeMode(when, { route: false }); }
  }
  pickDestination(lon, lat, escape((q.get("name") || "Shared place").slice(0, 80)));
  return true;
}
