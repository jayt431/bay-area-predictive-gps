// ---- When to leave ----
// The question other maps leave to you: is there a better time? The same
// drive is priced at a handful of departures around the chosen one, and each
// bar is a tap away from being the plan. For "arrive by", only departures that
// still get there in time are offered.
const DEP_MIN_TRIP_S = 12 * 60;      // a ten-minute hop barely changes
const DEP_WORTH_MIN = 4;             // smaller differences are noise
let depSeq = 0, depTimes = [];

async function loadDepartures(route) {
  const box = document.getElementById("departures"), mine = ++depSeq;
  box.hidden = true;
  if (travelMode !== "drive" || route.duration < DEP_MIN_TRIP_S) return;
  const base = route.leaveAt || new Date();
  const steps = timeMode === "arrive" ? [-100, -80, -60, -40, -20, 0] : timeMode === "leave" ? [-40, -20, 0, 20, 40, 60, 80] : [0, 20, 40, 60, 80, 100, 120];
  const times = steps.map(m => ({ at: new Date(base.getTime() + m * 60000), chosen: m === 0 }))
    .filter(t => t.chosen || t.at > Date.now() + 5 * 60000);
  const path = [origin, ...stops].map(p => `${p.lon},${p.lat}`).join(";");
  await Promise.all(times.map(async t => {
    if (t.chosen) { t.min = Math.round(route.duration / 60); return; }
    try {
      const url = `https://api.mapbox.com/directions/v5/mapbox/driving-traffic/${path}?overview=false&exclude=ferry&depart_at=${localIso(t.at)}&access_token=${TOKEN}`;
      const r = ((await (await fetch(url)).json()).routes || [])[0];
      t.min = r ? Math.round(r.duration / 60) : null;
    } catch { t.min = null; }
  }));
  if (mine !== depSeq || travelMode !== "drive") return;
  depTimes = times.filter(t => t.min != null);
  if (depTimes.length < 3) return;

  const now = depTimes.find(t => t.chosen).min;
  const best = depTimes.reduce((a, b) => b.min < a.min ? b : a);
  const worst = Math.max(...depTimes.map(t => t.min));
  const clock = d => d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const title = now - best.min >= DEP_WORTH_MIN ? `Leave at ${clock(best.at)} and save ${now - best.min} min`
    : worst - now >= DEP_WORTH_MIN ? `Good time to leave. It gets up to ${worst - now} min slower`
    : "Leaving earlier or later makes little difference";
  document.getElementById("dep-title").textContent = title;
  const max = worst * 1.05;
  document.getElementById("dep-bars").innerHTML = depTimes.map((t, i) => `
    <button class="dep${t.chosen ? " on" : ""}${t === best && now - best.min >= DEP_WORTH_MIN ? " best" : ""}" onclick="pickDeparture(${i})"
            aria-label="Leave at ${clock(t.at)}: ${t.min} minutes"${t.chosen ? ' aria-current="true"' : ""}>
      <span class="dep-min">${t.min}</span><span class="dep-bar" style="height:${Math.round(t.min / max * 56)}px"></span>
      <span class="dep-at">${clock(t.at).replace(/ [AP]M/, "")}</span></button>`).join("");
  box.hidden = false;
}

function pickDeparture(i) {
  const t = depTimes[i];
  if (!t || t.chosen) return;
  timeValue = localIso(t.at);
  setTimeMode("leave");
}
