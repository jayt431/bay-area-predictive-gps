// Take the README's screenshots with headless Chrome (Node 22+, no packages).
//
//   set -a && . ./.env && set +a
//   PORT=5051 SCHEDULE_PASSCODE=locked ./venv/bin/python app.py &
//   node scripts/take_screenshots.mjs http://127.0.0.1:5051
//
// The passcode matters: without one the local app is unlocked, and the
// pictures would show your real home. Locked, it starts from the public demo
// address. The script refuses to run otherwise.
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const base = process.argv[2] || "http://127.0.0.1:5051";
if ((await fetch(`${base}/api/places`)).status !== 401) {
  console.error("The app is unlocked: set SCHEDULE_PASSCODE so your home isn't in the pictures."); process.exit(1);
}
const CHROME = process.env.CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const chrome = spawn(CHROME, ["--headless=new", "--remote-debugging-port=9333", "--hide-scrollbars",
  "--use-angle=swiftshader", "--enable-unsafe-swiftshader", `--user-data-dir=${mkdtempSync(join(tmpdir(), "shots-"))}`, "about:blank"], { stdio: "ignore" });
const sleep = ms => new Promise(r => setTimeout(r, ms));
let page;
for (let i = 0; i < 60 && !page; i++) {
  await sleep(250);
  page = await fetch("http://127.0.0.1:9333/json").then(r => r.json()).then(l => l.find(t => t.type === "page")).catch(() => null);
}
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise(r => ws.addEventListener("open", r));
let id = 0; const waiting = new Map();
ws.addEventListener("message", e => { const m = JSON.parse(e.data); if (waiting.has(m.id)) { waiting.get(m.id)(m); waiting.delete(m.id); } });
const send = (method, params = {}) => new Promise(r => { waiting.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
const run = async code => {
  const m = await send("Runtime.evaluate", { expression: `(async () => { ${code} })()`, awaitPromise: true, returnByValue: true });
  if (m.result.exceptionDetails) throw new Error(m.result.exceptionDetails.exception?.description);
  return m.result.result.value;
};

const HELPERS = `
  const until = async (f, s = 45) => { for (let i = 0; i < s * 4 && !f(); i++) await new Promise(r => setTimeout(r, 250)); };
  const planned = () => document.getElementById("brief-risk").textContent;
  await until(() => { try { return map.getLayer("alert-note") && origin; } catch { return false; } });
  const at = (days, h, m) => { const d = new Date(); d.setDate(d.getDate() + days); while (d.getDay() % 6 === 0) d.setDate(d.getDate() + 1); d.setHours(h, m, 0, 0); return localIso(d); };
  const tidy = () => { document.getElementById("from-note").hidden = true; };`;

const shots = [
  { file: "game-night.jpg", w: 1280, h: 800, code: `
      // The next evening event at Chase Center, arriving half an hour early.
      const list = (await (await fetch("/api/events?from=" + localIso(new Date()) + "&to=" + localIso(new Date(Date.now() + 13 * 864e5)))).json()).events;
      const game = list.find(e => e.venue === "Chase Center" && /Warriors/.test(e.name)) || list.find(e => e.venue === "Chase Center");
      timeValue = localIso(new Date(new Date(game.start) - 30 * 6e4)); setTimeMode("arrive", { route: false });
      setMode("drive"); setStops([{ name: "Chase Center", lon: -122.3877, lat: 37.7680 }]);
      await until(planned); toggleParkingOpen(); tidy();` },
  { file: "rush-hour.jpg", w: 375, h: 760, code: `
      timeValue = at(1, 18, 0); setTimeMode("arrive", { route: false });
      setMode("drive"); setStops([{ name: "Downtown Berkeley", lon: -122.2680, lat: 37.8700 }]);
      await until(planned); tidy();` },
  { file: "transit.jpg", w: 375, h: 760, code: `
      timeValue = at(1, 10, 0); setTimeMode("arrive", { route: false });
      setStops([{ name: "Golden Gate Park", lon: -122.4662, lat: 37.7701 }]);
      await until(() => routeOptions.transit && planned()); document.getElementById("brief-risk").textContent = "";
      setMode("transit"); await until(planned); tidy();
      document.getElementById("side-body").scrollTop = document.getElementById("transit-plan").offsetTop - 190;` },
  { file: "lanes.jpg", w: 375, h: 760, code: `
      setMode("drive"); setStops([{ name: "Golden Gate Bridge", lon: -122.4752, lat: 37.8066 }]);
      await until(planned); startTrip();
      const i = tripSteps.findIndex((s, k) => /Lombard/.test(s.maneuver.instruction) && laneGuidance(k)?.lanes);
      gotoStep(i > 0 ? i : tripSteps.findIndex((s, k) => laneGuidance(k)?.lanes));` },
];
for (const s of shots) {
  await send("Emulation.setDeviceMetricsOverride", { width: s.w, height: s.h, deviceScaleFactor: 2, mobile: s.w < 600 });
  await send("Page.navigate", { url: base }); await sleep(1500);
  await run(HELPERS + s.code);
  await sleep(6000);                                     // camera moves, then tiles
  const said = await run(`return document.body.classList.contains("trip-mode") ? document.getElementById("lane-card").innerText : document.getElementById("brief-headline").textContent;`);
  const { result } = await send("Page.captureScreenshot", { format: "jpeg", quality: 82 });
  writeFileSync(new URL(`../docs/images/${s.file}`, import.meta.url), Buffer.from(result.data, "base64"));
  console.log(s.file, "|", String(said).replace(/\n+/g, " · "));
}
ws.close(); chrome.kill();
