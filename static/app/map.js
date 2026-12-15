const TOKEN = window.BAPG.token;

// Bay Area bounding box + center, to scope geocoding results
const BAY_BBOX = "-122.65,37.20,-121.70,38.20";
const BAY_PROX = "-122.42,37.77";

// Distance thresholds (km) from the route line -> severity
const NEAR_RED = 0.5;    // basically on your path
const NEAR_YELLOW = 2.0; // close enough to spill over

// A few one-tap destinations so you can demo without typing
const QUICK = [
  { name: "Chase Center", lon: -122.3874, lat: 37.7680 },
  // The terminals and the BART station, not the middle of the airfield —
  // routes had to snap ~700 m to reach a road from there.
  { name: "SFO Airport",  lon: -122.3925, lat: 37.6159 },
  { name: "Oracle Park",  lon: -122.3893, lat: 37.7786 },
  { name: "Downtown Berkeley", lon: -122.2680, lat: 37.8700 },
  { name: "Ferry Building", lon: -122.3934, lat: 37.7956 },
];

// Where a visitor's trips start until they say otherwise.
const SAMPLE_START = "Downtown San Francisco";
let disruptionsReady = Promise.resolve();

async function loadDisruptions() {
  try { disruptions = (await (await fetch("/api/disruptions")).json()).disruptions || []; } catch { disruptions = []; }
  // Credit 511 only when its data is what was loaded; the sample pool has no source.
  document.getElementById("alert-credit").hidden = !disruptions.some(d => d.source === "511.org");
}

let home = null;         // { label, lat, lon } — your home once unlocked, else the demo start
let origin = null;       // where routes start: { name, lat, lon, kind: "home" | "here" | "place" }
let myPlaces = null;     // { home, saved } from the server; null until the passcode unlocks it
let disruptions = [];    // full Bay Area pool
let currentDest = null;  // the trip's final destination (the last stop)
// The trip's destinations in order; the last is where you end up. One
// stop is an ordinary trip. "+ Add stop" appends; the list on the route
// card reorders (drag ⠿) and removes (×).
let stops = [];
const MAX_STOPS = 5;
let addingStop = false;
let routeSeq = 0;        // only the newest route request may draw
// Resolves once the map's sources and layers exist. On a slow phone
// connection someone can tap a destination before the map has loaded;
// picking waits for it instead of drawing into layers that aren't there.
let markMapReady;
const mapReady = new Promise(resolve => { markMapReady = resolve; });

// Travel modes and the Mapbox Directions profile each routes with. Transit
// has no Mapbox profile; it comes from our own planner over 511 schedule
// data, through /api/transit.
const MODES = [
  // driving-traffic: live traffic, plus a "typical" time to compare with.
  { id: "drive", icon: "car", label: "Drive", profile: "driving-traffic", verb: "Drive", sim: "drive" },
  { id: "walk", icon: "walk", label: "Walk", profile: "walking", verb: "Walk",  sim: "walk" },
  { id: "bike", icon: "bike", label: "Bike", profile: "cycling", verb: "Ride",  sim: "ride" },
  { id: "transit", icon: "transit", label: "Transit", profile: null,  verb: "Ride",  sim: "ride" },
];
let transitError = null;   // why the Transit tab is unavailable, shown on hover
let transitChoice = 0;     // which of the transit alternatives is shown
const MODE_KEY = "bapg_mode";
let travelMode = (() => {
  try { const m = localStorage.getItem(MODE_KEY); if (MODES.some(x => x.id === m)) return m; } catch {}
  return "drive";
})();
let routeOptions = {};   // mode id -> Mapbox route (or null) for the current destination
const modeInfo = () => MODES.find(m => m.id === travelMode);
const SAVED_KEY = "bapg_saved";
let saved = [];          // saved destinations; boot() fills it

async function boot() {
  saved = loadSaved();
  // The page carries the public starting point, so the map draws at once.
  // Incidents arrive on their own; a route waits for them (disruptionsReady).
  home = window.BAPG.home;
  origin = { name: SAMPLE_START, lat: home.lat, lon: home.lon, kind: "home" };
  disruptionsReady = loadDisruptions();

  mapboxgl.accessToken = TOKEN;
  window.map = new mapboxgl.Map({
    container: "map",
    style: "mapbox://styles/mapbox/dark-v11",
    center: [home.lon, home.lat],
    zoom: 12,
  });

  const SEVERITY_COLOR = ["match", ["get", "severity"], "red", mapColors().red, "yellow", mapColors().yellow, mapColors().note];
  const zoomRadius = (s, b) => ["interpolate", ["linear"], ["zoom"], 10, s, 15, b];

  map.on("load", () => {
    const c = mapColors();   // paintOverlays sets them again when day turns to night

    // Empty sources; filled as the user routes (init once, update in place)
    map.addSource("route",  { type: "geojson", data: emptyFC() });
    map.addSource("me",     { type: "geojson", data: pt(origin.lon, origin.lat) });
    map.addSource("dest",   { type: "geojson", data: emptyFC() });
    map.addSource("alerts", { type: "geojson", data: emptyFC() });
    map.addSource("pstreets",   { type: "geojson", data: emptyFC() });
    map.addSource("pbuildings", { type: "geojson", data: emptyFC() });
    map.addSource("pmeters",    { type: "geojson", data: emptyFC() });

    // Parking (drawn first, beneath route + pins)
    // Garage: outlined building footprint (real map POIs)
    map.addLayer({ id: "pbuild-fill", type: "fill", source: "pbuildings",
      paint: { "fill-color": c.garage, "fill-opacity": 0.30 } });
    map.addLayer({ id: "pbuild-outline", type: "line", source: "pbuildings",
      paint: { "line-color": c.garage, "line-width": 3.5, "line-opacity": 1 } });
    // Street parking: a line offset to the curb of each real metered street
    map.addLayer({ id: "pstreet-line", type: "line", source: "pstreets",
      layout: { "line-cap": "round" },
      paint: { "line-color": c.meter, "line-width": 7, "line-offset": 4, "line-opacity": 1 } });
    // Real SF parking-meter locations as small dots (one "metered" color)
    map.addLayer({ id: "pmeter-dot", type: "circle", source: "pmeters",
      paint: { "circle-color": c.meter,
               "circle-radius": ["interpolate", ["linear"], ["zoom"], 13, 1.5, 16, 3.5],
               "circle-opacity": 0.9 } });

    // Route line over a casing, so it stands clear of the streets under it.
    // A transit route arrives as segments: rides carry their line's colour,
    // walking legs (kind "walk") draw dashed on their own layer.
    const notWalk = ["!=", ["get", "kind"], "walk"];
    const lineColor = ["coalesce", ["get", "color"], c.route];
    map.addLayer({ id: "route-case", type: "line", source: "route", filter: notWalk,
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": c.casing, "line-width": zoomRadius(7, 11) } });
    map.addLayer({ id: "route-core", type: "line", source: "route", filter: notWalk,
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": lineColor, "line-width": zoomRadius(4, 7) } });
    map.addLayer({ id: "route-walk", type: "line", source: "route",
      filter: ["==", ["get", "kind"], "walk"],
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": c.walk, "line-width": 2.5, "line-opacity": 0.85, "line-dasharray": [1, 2] } });

    // Home dot + pulse
    map.addLayer({ id: "me-pulse", type: "circle", source: "me",
      paint: { "circle-color": c.route, "circle-radius": 8, "circle-opacity": 0.4 } });
    map.addLayer({ id: "me-core", type: "circle", source: "me",
      paint: { "circle-color": c.route, "circle-radius": 6, "circle-stroke-width": 2, "circle-stroke-color": c.casing } });
    let t = 0;
    if (!matchMedia("(prefers-reduced-motion: reduce)").matches) setInterval(() => { t = (t + 0.5) % 18;
      map.setPaintProperty("me-pulse", "circle-radius", 8 + t);
      map.setPaintProperty("me-pulse", "circle-opacity", 0.4 * (1 - t / 18));
    }, 60);

    // Destination marker (white, distinct from disruptions)
    map.addLayer({ id: "dest-core", type: "circle", source: "dest",
      paint: { "circle-color": c.pin, "circle-stroke-width": 3, "circle-stroke-color": c.route,
               "circle-radius": ["case", ["has", "n"], 10, 7] } });
    // Stop numbers when a trip has several stops.
    map.addLayer({ id: "dest-num", type: "symbol", source: "dest", filter: ["has", "n"],
      layout: { "text-field": ["get", "n"], "text-size": 11, "text-allow-overlap": true,
                "text-font": ["DIN Offc Pro Bold", "Arial Unicode MS Bold"] },
      paint: { "text-color": "#13232D" } });

    // Current position during a simulated drive
    map.addSource("nav", { type: "geojson", data: emptyFC() });
    map.addLayer({ id: "nav-halo", type: "circle", source: "nav",
      paint: { "circle-color": c.route, "circle-radius": 12, "circle-opacity": 0.25 } });
    map.addLayer({ id: "nav-pos", type: "circle", source: "nav",
      paint: { "circle-color": c.route, "circle-radius": 7, "circle-stroke-width": 2, "circle-stroke-color": c.pinEdge } });

    // Disruption pins (glow, core, label) — sit on top
    // Notes (a blocked sidewalk, something 1 km off the route) are small
    // grey dots: there if you look, but not a warning — the card says
    // "no risk", and the map shouldn't argue with it.
    const IS_NOTE = ["==", ["get", "note"], true];
    map.addLayer({ id: "alert-note", type: "circle", source: "alerts", filter: IS_NOTE,
      paint: { "circle-color": c.note, "circle-radius": zoomRadius(3, 5), "circle-opacity": 0.85,
               "circle-stroke-width": 1.5, "circle-stroke-color": c.casing } });
    map.addLayer({ id: "alert-glow", type: "circle", source: "alerts", filter: ["!", IS_NOTE],
      paint: { "circle-color": SEVERITY_COLOR, "circle-radius": zoomRadius(10, 20), "circle-blur": 1, "circle-opacity": 0.5 } });
    map.addLayer({ id: "alert-core", type: "circle", source: "alerts", filter: ["!", IS_NOTE],
      paint: { "circle-color": SEVERITY_COLOR, "circle-radius": zoomRadius(5, 9), "circle-stroke-width": 2, "circle-stroke-color": c.casing } });
    // Pins carry no always-on text (kept the map uncluttered); the name
    // appears on click (popup) and in the alert panel / trip list.

    ["alert-core", "alert-note"].forEach(layer => {
      map.on("click", layer, (e) => {
        const p = e.features[0].properties;
        new mapboxgl.Popup({ offset: 12 }).setLngLat(e.features[0].geometry.coordinates)
          .setHTML(`<strong>${escapeHtml(p.name)}</strong><br>${escapeHtml(p.reason)}`).addTo(map);
      });
      map.on("mouseenter", layer, () => map.getCanvas().style.cursor = "pointer");
      map.on("mouseleave", layer, () => map.getCanvas().style.cursor = "");
    });

    paintBaseMap(); paintOverlays();
    renderQuick();
    renderSaved();
    markMapReady();
  });

  map.on("error", e => { if (e.error && [401, 403].includes(e.error.status)) toast("The map couldn't load. Try again in a minute."); });
  wireSearch();
  wireFromSearch();
  loadMyPlaces();
  updateFromUI();
  loadCrowds();
  if (!openSharedTrip()) startFromCurrentLocation();

  // Release the camera the instant the user touches the map during a trip,
  // so a single press grabs it (no fighting the per-frame camera update).
  const releaseOnTouch = () => {
    if (document.body.classList.contains("trip-mode")) setFollowing(false);
  };
  const canvas = map.getCanvas();
  canvas.addEventListener("mousedown", releaseOnTouch);
  canvas.addEventListener("touchstart", releaseOnTouch, { passive: true });
  canvas.addEventListener("wheel", releaseOnTouch, { passive: true });
}
