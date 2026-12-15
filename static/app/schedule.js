// ---- Scheduler ----------------------------------------------------
// Scheduled trips live on the server, not in localStorage: the nightly
// alert job has to read them while this page is closed.
const SCHED_DAYS = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"];
const PASSCODE_KEY = "bapg_passcode";
let schedDays = new Set();

// The passcode rides in a custom header rather than a cookie: a custom
// header cannot be sent cross-origin without CORS, so there is no CSRF
// surface and no session state on the server.
function schedHeaders(extra) {
  const headers = Object.assign({}, extra || {});
  let code = null;
  try { code = localStorage.getItem(PASSCODE_KEY); } catch {}
  if (code) headers["X-Schedule-Passcode"] = code;
  return headers;
}

async function schedFetch(url, options) {
  const opts = Object.assign({}, options || {});
  opts.headers = schedHeaders(opts.headers);
  const res = await fetch(url, opts);
  if (res.status === 401) showLock("");         // stale or missing passcode
  else if (res.status === 429) showLock("Too many attempts. Wait a few minutes.");
  return res;
}

function showLock(message) {
  document.getElementById("sched-lock").hidden = false;
  document.getElementById("sched-main").hidden = true;
  const note = document.getElementById("sched-lock-note");
  note.className = message ? "sc-note err" : "sc-note";
  note.textContent = message || "";
}

function hideLock() {
  document.getElementById("sched-lock").hidden = true;
  document.getElementById("sched-main").hidden = false;
}

async function unlockSchedule() {
  const field = document.getElementById("sched-passcode");
  const code = field.value.trim();
  if (!code) return;
  const res = await fetch("/api/schedule/unlock", {
    method: "POST", headers: { "X-Schedule-Passcode": code },
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    showLock(data.error || "Incorrect passcode.");
    return;
  }
  try { localStorage.setItem(PASSCODE_KEY, code); } catch {}
  field.value = "";
  hideLock();
  loadMyPlaces();
  await refreshSchedule();
}

// The panel is a month calendar. Trips are expanded onto it client-side
// from the raw rows in GET /api/schedule: a one-off lands on its date, a
// repeating trip on each matching weekday. Repeating trips carry no start
// date, so they are drawn from today forward only.
const WEEKDAY_NAMES = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
let schedData = { all: [], calendar: {} };
let calCursor = null;     // first day of the month on screen
let selectedKey = null;   // "YYYY-MM-DD" of the selected day
let schedWhere = null;    // { name, lat, lon } chosen in the add form

const pad2 = n => String(n).padStart(2, "0");
const dateKey = d => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const parseKey = k => { const [y, m, d] = k.split("-").map(Number); return new Date(y, m - 1, d); };
const weekdayIndex = d => (d.getDay() + 6) % 7;   // Monday = 0, matching SCHED_DAYS
const todayKey = () => dateKey(new Date());

function formatTime(hhmm) {
  const [h, m] = hhmm.split(":").map(Number);
  return `${h % 12 || 12}:${pad2(m)} ${h < 12 ? "AM" : "PM"}`;
}

function repeatLabel(trip) {
  const days = (trip.days || "").split(",").map(d => d.trim()).filter(Boolean);
  if (days.length === 7) return "Daily";
  if (days.length === 5 && !days.includes("SA") && !days.includes("SU")) return "Weekdays";
  if (days.length === 1) return "Weekly";
  return days.map(d => d[0] + d[1].toLowerCase()).join(" · ");
}

function tripsOn(key) {
  const out = [];
  const dayCode = SCHED_DAYS[weekdayIndex(parseKey(key))];
  for (const t of schedData.all || []) {
    if (t.enabled === 0 || t.enabled === false) continue;
    if (t.arrive_at) {
      if (t.arrive_at.slice(0, 10) === key) out.push({ trip: t, time: t.arrive_at.slice(11, 16) });
    } else if (t.days && t.time_of_day && key >= todayKey()
               && t.days.split(",").map(d => d.trim()).includes(dayCode)) {
      out.push({ trip: t, time: t.time_of_day.slice(0, 5) });
    }
  }
  return out.sort((a, b) => a.time.localeCompare(b.time));
}

function renderCalendar() {
  document.getElementById("cal-month").textContent =
    calCursor.toLocaleDateString([], { month: "long", year: "numeric" });
  const start = new Date(calCursor);
  start.setDate(1 - calCursor.getDay());               // back to the Sunday
  const last = new Date(calCursor.getFullYear(), calCursor.getMonth() + 1, 0);
  const cells = Math.ceil((calCursor.getDay() + last.getDate()) / 7) * 7;
  const today = todayKey();
  let html = "";
  for (let i = 0; i < cells; i++) {
    const d = new Date(start); d.setDate(start.getDate() + i);
    const key = dateKey(d);
    const trips = tripsOn(key);
    const cls = ["cal-day"];
    if (d.getMonth() !== calCursor.getMonth()) cls.push("other");
    if (key < today) cls.push("past");
    if (key === today) cls.push("today");
    if (key === selectedKey) cls.push("sel");
    const dots = trips.slice(0, 3).map(o =>
      `<i class="${o.trip.source === "ics" ? "cal" : ""}"></i>`).join("");
    html += `<button class="${cls.join(" ")}" onclick="selectDay('${key}')">
               <span>${d.getDate()}</span><span class="dots">${dots}</span></button>`;
  }
  document.getElementById("cal-grid").innerHTML = html;
}

function renderDay() {
  const d = parseKey(selectedKey);
  document.getElementById("day-title").textContent =
    d.toLocaleDateString([], { weekday: "long", month: "short", day: "numeric" });
  document.getElementById("day-add").hidden = selectedKey < todayKey();
  const trips = tripsOn(selectedKey);
  document.getElementById("day-list").innerHTML = trips.length ? trips.map(({ trip, time }) => {
    const tag = trip.source === "ics" ? "Calendar" : (trip.days ? repeatLabel(trip) : "");
    // Calendar trips come back on the next sync, so they are removed in the calendar itself.
    const del = trip.source === "ics" ? "" :
      `<button class="sc-del" title="${trip.days ? "Remove every repeat" : "Remove"}"
               onclick="deleteScheduled('${trip.id}')" aria-label="Delete">${icon("close")}</button>`;
    return `<div class="sc-row">
              <span class="when">${formatTime(time)}</span>
              <span class="nm">${escapeHtml(trip.label)}</span>
              ${trip.mode && trip.mode !== "drive"
                ? `<span class="sc-tag">${MODES.find(m => m.id === trip.mode)?.label || ""}</span>` : ""}
              ${tag ? `<span class="sc-tag${trip.source === "ics" ? " cal" : ""}">${tag}</span>` : ""}
              ${del}
            </div>`;
  }).join("") : '<div class="day-empty">No trips this day.</div>';
}

function selectDay(key) {
  selectedKey = key;
  const d = parseKey(key);
  if (d.getMonth() !== calCursor.getMonth() || d.getFullYear() !== calCursor.getFullYear())
    calCursor = new Date(d.getFullYear(), d.getMonth(), 1);
  renderCalendar(); renderDay();
  if (!document.getElementById("add-form").hidden) {
    if (key < todayKey()) closeAddForm();
    else { document.getElementById("sched-date").value = key; renderRepeatOptions(); }
  }
}

function shiftMonth(delta) {
  calCursor = new Date(calCursor.getFullYear(), calCursor.getMonth() + delta, 1);
  renderCalendar();
}

function goToday() { selectDay(todayKey()); }

// ---- Add form ----
function openAddForm() {
  document.getElementById("add-form").hidden = false;
  document.getElementById("day-add").hidden = true;
  document.getElementById("sched-date").value = selectedKey;
  document.getElementById("sched-date").min = todayKey();
  document.getElementById("sched-add-note").textContent = "";
  // Start from whatever is on the map, if anything.
  schedWhere = currentDest ? { ...currentDest } : null;
  document.getElementById("sched-where").value = schedWhere ? schedWhere.name : "";
  document.getElementById("sched-repeat").value = "none";
  document.getElementById("sched-mode").value = travelMode;
  schedDays.clear();
  renderRepeatOptions();
  if (!schedWhere) document.getElementById("sched-where").focus();
}

function closeAddForm() {
  document.getElementById("add-form").hidden = true;
  document.getElementById("day-add").hidden = selectedKey < todayKey();
  closeWhereSuggestions();
}

function renderRepeatOptions() {
  const select = document.getElementById("sched-repeat");
  const keep = select.value || "none";
  const dateValue = document.getElementById("sched-date").value || selectedKey;
  const day = WEEKDAY_NAMES[weekdayIndex(parseKey(dateValue))];
  select.innerHTML = `
    <option value="none">Doesn't repeat</option>
    <option value="weekly">Weekly on ${day}</option>
    <option value="weekdays">Every weekday (Mon–Fri)</option>
    <option value="custom">Custom days…</option>`;
  select.value = keep;
  onRepeatChange();
}

function onRepeatChange() {
  const custom = document.getElementById("sched-repeat").value === "custom";
  document.getElementById("sched-days").hidden = !custom;
  if (custom && !schedDays.size) {
    const dateValue = document.getElementById("sched-date").value || selectedKey;
    schedDays.add(SCHED_DAYS[weekdayIndex(parseKey(dateValue))]);
  }
  if (custom) renderDayPicker();
}

function renderDayPicker() {
  document.getElementById("sched-days").innerHTML = SCHED_DAYS.map(d =>
    `<div class="sc-day${schedDays.has(d) ? " on" : ""}" onclick="toggleSchedDay('${d}')">${d[0]}${d[1].toLowerCase()}</div>`).join("");
}

function toggleSchedDay(day) {
  schedDays.has(day) ? schedDays.delete(day) : schedDays.add(day);
  renderDayPicker();
}

function wireWhereSearch() {
  attachPlaceSearch({
    input: document.getElementById("sched-where"), box: document.getElementById("where-sugg"),
    onType: () => { schedWhere = null; },   // typed text is not a place until one is picked
    onPick: p => { schedWhere = { name: p.name, lon: p.lon, lat: p.lat };
                   document.getElementById("sched-where").value = p.name; },
  });
}

function closeWhereSuggestions() { document.getElementById("where-sugg").classList.remove("open"); }

async function toggleSchedule() {
  if (!openOnlyPanel("sched-panel")) return;
  if (!calCursor) {
    const now = new Date();
    calCursor = new Date(now.getFullYear(), now.getMonth(), 1);
    selectedKey = todayKey();
    wireWhereSearch();
  }
  renderCalendar(); renderDay();
  await refreshSchedule();
}

// ---- The prediction log: what each alert forecast, what was actually
// happening at departure, and your verdict. The scorecard is the 3-week
// test: how often an alert changed your plans, and how often it was right.
let predictionLog = [];

async function loadPredictionLog() {
  let data;
  try {
    const res = await schedFetch("/api/predictions");
    if (!res.ok) return;
    data = await res.json();
  } catch { return; }
  predictionLog = data.items || [];
  document.getElementById("log-sec").hidden = !predictionLog.length;
  const s = data.score || {};
  const parts = [`<b>${s.trips}</b> trip${s.trips === 1 ? "" : "s"} forecast in ${data.days} days`];
  if (s.measured) parts.push(`travel time right within 5 min <b>${s.time_within_5} of ${s.measured}</b>`);
  if (s.warnings) parts.push(`warnings <b>${s.warnings}</b>, false alarms <b>${s.false_alarms}</b>`);
  parts.push(`changed your plans <b>${s.changed_plans}</b> time${s.changed_plans === 1 ? "" : "s"}`);
  document.getElementById("log-score").innerHTML = parts.join(" · ");
  renderPredictionLog();
}

const RISK_WORD = { none: "No risk", low: "Low risk", medium: "Medium risk", high: "High risk" };

function renderPredictionLog() {
  const now = new Date();
  const verdicts = [["as_predicted", "As predicted"], ["worse", "Worse"], ["better", "Better"]];
  // Trips that have happened (or at least departed) are the ones to judge.
  const done = predictionLog.filter(p => p.checked_at || new Date(p.occurrence) <= now).slice(0, 10);
  document.getElementById("log-list").innerHTML = done.length ? done.map(p => {
    const when = new Date(p.occurrence);
    const day = `${when.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" })}, ${
      when.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`;
    const forecast = `${RISK_WORD[p.risk] || "Forecast"}${p.predicted_min != null ? ` · ${p.predicted_min} min` : ""}`;
    let actual = "Not measured at departure";
    if (p.actual_min != null) {
      const off = p.predicted_min != null && Math.abs(p.actual_min - p.predicted_min) > 5;
      const a = p.actual || {};
      const why = a.traffic_delta_min >= 3 ? ` · traffic ${a.traffic_delta_min} min slower than usual`
        : a.live_delay_min ? ` · ${a.live_delay_min} min transit delay`
        : (a.on_route || []).length ? ` · ${escapeHtml(a.on_route[0])}` : "";
      actual = `At departure: <span class="${off ? "off" : ""}">${p.actual_min} min</span>${why}`;
    }
    const id = escapeHtml(p.id);
    return `<div class="log-item">
      <div class="log-top"><span>${escapeHtml(p.label || "Trip")}</span><span class="when">${day}</span></div>
      <div class="log-line">Forecast: ${forecast}${p.headline && p.risk !== "none" ? ` — ${escapeHtml(p.headline)}` : ""}</div>
      <div class="log-line">${actual}</div>
      <div class="log-rate">
        ${verdicts.map(([v, label]) => `<button class="${p.verdict === v ? "on" : ""}"
            onclick="ratePrediction('${id}', { verdict: ${p.verdict === v ? "null" : `'${v}'`} })">${label}</button>`).join("")}
        <label><input type="checkbox" ${p.changed_plans ? "checked" : ""}
            onchange="ratePrediction('${id}', { changed_plans: this.checked })"> Changed my plans</label>
      </div>
    </div>`;
  }).join("") : '<div class="sc-note">Forecasts appear here once a trip has happened.</div>';
}

async function ratePrediction(id, change) {
  const res = await schedFetch(`/api/predictions/${encodeURIComponent(id)}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(change),
  });
  if (res.ok) loadPredictionLog();
}

async function refreshSchedule() {
  let data;
  try {
    const res = await schedFetch("/api/schedule");
    if (!res.ok) return;                  // 401/429 already showed the lock
    data = await res.json();
  } catch {
    document.getElementById("day-list").innerHTML =
      '<div class="day-empty">Schedule unavailable.</div>';
    return;
  }
  hideLock();
  schedData = data;
  renderCalendar(); renderDay();

  const cal = data.calendar || {};
  document.getElementById("sched-cal-status").textContent =
    cal.connected ? `Connected${cal.hint ? " · " + cal.hint : ""}` : "Not connected";
  document.getElementById("cal-toggle").textContent = cal.connected ? "Manage" : "Connect";
  if (cal.connected) document.getElementById("cal-form").hidden = true;
  else document.getElementById("cal-actions").hidden = true;
  if (data.alert_email) document.getElementById("sched-email").value = data.alert_email;
  updatePushUI();
  loadPredictionLog();
}

function toggleCalForm() {
  const which = schedData.calendar && schedData.calendar.connected ? "cal-actions" : "cal-form";
  const el = document.getElementById(which);
  el.hidden = !el.hidden;
  document.getElementById("sched-cal-note").textContent = "";
}

function escapeHtml(s) {
  return String(s || "").replace(/[&<>"']/g, c =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

async function addScheduled() {
  const note = document.getElementById("sched-add-note");
  const fail = msg => { note.className = "sc-note err"; note.textContent = msg; };
  const date = document.getElementById("sched-date").value;
  const time = document.getElementById("sched-time").value;
  const repeat = document.getElementById("sched-repeat").value;
  if (!schedWhere) return fail("Pick a place from the search results.");
  if (!date || !time) return fail("Set a date and an arrival time.");

  const body = {
    label: document.getElementById("sched-label").value.trim() || schedWhere.name,
    destination: schedWhere.name,
    dest_lat: schedWhere.lat, dest_lon: schedWhere.lon,
    mode: document.getElementById("sched-mode").value,
  };
  const weekday = SCHED_DAYS[weekdayIndex(parseKey(date))];
  if (repeat === "none") {
    if (new Date(`${date}T${time}`) < new Date()) return fail("That time has already passed.");
    body.arrive_at = `${date}T${time}`;
  } else {
    const days = repeat === "weekly" ? [weekday]
               : repeat === "weekdays" ? ["MO", "TU", "WE", "TH", "FR"]
               : SCHED_DAYS.filter(d => schedDays.has(d));
    if (!days.length) return fail("Pick at least one day.");
    body.days = days.join(",");
    body.time_of_day = time;
  }

  const res = await schedFetch("/api/schedule", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return fail(data.error || "Could not add that trip.");
  document.getElementById("sched-label").value = "";
  closeAddForm();
  selectedKey = date;
  await refreshSchedule();
}

async function deleteScheduled(id) {
  await schedFetch(`/api/schedule/${id}`, { method: "DELETE" });
  await refreshSchedule();
}

async function connectCalendar() {
  const note = document.getElementById("sched-cal-note");
  const url = document.getElementById("sched-ics").value.trim();
  const connected = schedData.calendar && schedData.calendar.connected;
  if (!url && !connected) {
    note.className = "sc-note err";
    note.textContent = "Paste your calendar's iCal address first.";
    return;
  }
  note.className = "sc-note";
  note.textContent = url ? "Importing…" : "Syncing…";
  try {
    // With a URL this connects or replaces; empty re-syncs what is stored.
    const res = url
      ? await schedFetch("/api/schedule/calendar", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ url }) })
      : await schedFetch("/api/schedule/sync", { method: "POST" });
    const data = await res.json();
    if (!res.ok) {
      note.className = "sc-note err";
      note.textContent = data.error || "Could not connect that calendar.";
    } else {
      const sync = data.sync || data;
      note.className = "sc-note ok";
      note.textContent = `Imported ${sync.imported || 0} event(s)` +
        (sync.skipped && sync.skipped.length
          ? `. ${sync.skipped.length} skipped: they need a street address as the location.` : ".");
      document.getElementById("sched-ics").value = "";
    }
  } catch {
    note.className = "sc-note err";
    note.textContent = "Could not reach the server.";
  }
  await refreshSchedule();
}

async function disconnectCalendar() {
  if (!confirm("Disconnect the calendar? Its imported events will be removed from the schedule.")) return;
  await schedFetch("/api/schedule/calendar", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url: null }),
  });
  document.getElementById("cal-actions").hidden = true;
  document.getElementById("sched-cal-note").textContent = "";
  await refreshSchedule();
}

async function sendTestEmail() {
  const note = document.getElementById("sched-email-note");
  note.className = "sc-note";
  note.textContent = "Sending…";
  try {
    const res = await schedFetch("/api/schedule/test-email", { method: "POST" });
    const data = await res.json();
    note.className = data.sent ? "sc-note ok" : "sc-note err";
    note.textContent = data.sent ? "Sent. Check your inbox." : `Not sent: ${data.reason || "unknown error"}.`;
  } catch {
    note.className = "sc-note err";
    note.textContent = "Could not reach the server.";
  }
}
