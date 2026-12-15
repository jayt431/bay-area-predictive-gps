// ---- Day and night ----
// The page follows the device's light or dark setting unless the person picks
// one in About. The stylesheet handles the panels (data-theme on <html>); this
// file holds the same two moods for the map: the base map's land, water, parks
// and roads, and everything the app draws on top.
//
// One base style (dark-v11) is recoloured for both. Switching Mapbox styles
// would drop every source and layer the app has added.
const MAP_COLORS = {
  dark: {
    land: "#15232D", water: "#0A1822", park: "#17332F", built: "#1A2A35", buildLine: "#3B5262", sand: "#1B2A30",
    street: "#24363F", road: "#30464F", main: "#3F5A66", highway: "#587585", path: "#24363F", rail: "#2E434E",
    label: "#A9BBC5", labelSoft: "#7E939F", labelWater: "#4F7083", labelPark: "#6FA08F", halo: "#0F1B23",
    route: "#3FD6BE", casing: "#071016", walk: "#D5DEE2", pin: "#FFFFFF", pinEdge: "#071016",
    red: "#FF5A36", yellow: "#FFB22E", note: "#8296A2", meter: "#B9A3FF", garage: "#6FA8FF",
  },
  light: {
    land: "#F1EFE8", water: "#B4D6E4", park: "#CFE2C3", built: "#E3DFD5", buildLine: "#CFC9BB", sand: "#EFE6CF",
    street: "#FFFFFF", road: "#FFFFFF", main: "#FFFFFF", highway: "#F8D68F", path: "#E2DED3", rail: "#CFCBC0",
    label: "#33454F", labelSoft: "#6A7B84", labelWater: "#4E88A0", labelPark: "#4E7C48", halo: "#FBFAF6",
    route: "#007A6C", casing: "#FFFFFF", walk: "#45575F", pin: "#FFFFFF", pinEdge: "#13232D",
    red: "#D63A1C", yellow: "#E08A00", note: "#7C8D96", meter: "#7A55E0", garage: "#2B6CD4",
  },
};

// An icon from the sprite at the top of the page. It takes the text's colour.
const icon = (name, cls = "") => `<svg class="i ${cls}" aria-hidden="true"><use href="#i-${name}"></use></svg>`;

const THEME_KEY = "bapg_theme";
const prefersLight = window.matchMedia("(prefers-color-scheme: light)");

function themeChoice() {            // "auto" | "light" | "dark"
  try { return localStorage.getItem(THEME_KEY) || "auto"; } catch { return "auto"; }
}
function themeName() {
  const choice = themeChoice();
  return choice === "auto" ? (prefersLight.matches ? "light" : "dark") : choice;
}
const mapColors = () => MAP_COLORS[themeName()];

function setThemeChoice(choice) {
  try { choice === "auto" ? localStorage.removeItem(THEME_KEY) : localStorage.setItem(THEME_KEY, choice); } catch {}
  applyTheme();
}

function applyTheme() {
  document.documentElement.dataset.theme = themeName();
  document.querySelector('meta[name="theme-color"]').content = themeName() === "light" ? "#F1EFE8" : "#0F1B23";
  document.querySelectorAll("[data-theme-choice]").forEach(b =>
    b.setAttribute("aria-pressed", b.dataset.themeChoice === themeChoice()));
  if (window.map && map.getLayer && map.getLayer("route-core")) { paintBaseMap(); paintOverlays(); }
}
prefersLight.addEventListener("change", applyTheme);

function paint(layer, values) {
  if (!map.getLayer(layer)) return;
  for (const [key, value] of Object.entries(values)) {
    try { map.setPaintProperty(layer, key, value); } catch { /* not a property of this layer */ }
  }
}

function paintBaseMap() {
  const c = mapColors();
  const byClass = ["match", ["get", "class"],
    ["motorway", "trunk", "motorway_link", "trunk_link"], c.highway,
    ["primary", "primary_link"], c.main, ["secondary", "tertiary", "secondary_link", "tertiary_link"], c.road, c.street];
  paint("land", { "background-color": c.land });
  paint("national-park", { "fill-color": c.park, "fill-opacity": 0.8 });
  paint("landuse", { "fill-opacity": 1, "fill-color": ["match", ["get", "class"],
    ["park", "grass", "wood", "scrub", "cemetery", "pitch", "golf_course", "recreation", "sports_centre"], c.park,
    ["sand", "beach"], c.sand, ["airport", "industrial", "hospital", "school", "commercial_area"], c.built, c.land] });
  ["water"].forEach(l => paint(l, { "fill-color": c.water }));
  paint("waterway", { "line-color": c.water });
  paint("land-structure-polygon", { "fill-color": c.land });
  paint("land-structure-line", { "line-color": c.land });
  paint("aeroway-polygon", { "fill-color": c.road }); paint("aeroway-line", { "line-color": c.road });
  paint("building", { "fill-color": c.built, "fill-outline-color": c.buildLine });
  ["road-simple", "bridge-simple", "tunnel-simple"].forEach(l => paint(l, { "line-color": byClass }));
  paint("bridge-case-simple", { "line-color": c.land });
  ["road", "bridge", "tunnel"].forEach(k => {
    ["path-trail", "path-cycleway-piste", "path", "steps", "pedestrian"].forEach(t => paint(`${k}-${t}`, { "line-color": c.path }));
    paint(`${k}-rail`, { "line-color": c.rail });
  });
  // Names a person steers by: cities, neighbourhoods, parks, the Bay itself.
  // Shops stay off; search finds those.
  const label = (layer, color) => {
    if (!map.getLayer(layer)) return;
    map.setLayoutProperty(layer, "visibility", "visible");
    paint(layer, { "text-color": color, "text-halo-color": c.halo, "text-halo-width": 1.4 });
  };
  label("settlement-major-label", c.label); label("settlement-minor-label", c.label);
  label("settlement-subdivision-label", c.labelSoft); label("road-label-simple", c.labelSoft);
  label("natural-point-label", c.labelPark); label("water-point-label", c.labelWater); label("water-line-label", c.labelWater);
  label("airport-label", c.labelSoft);
  ["poi-label", "waterway-label", "natural-line-label"].forEach(l => map.getLayer(l) && map.setLayoutProperty(l, "visibility", "none"));
}

function paintOverlays() {
  const c = mapColors();
  const severity = ["match", ["get", "severity"], "red", c.red, "yellow", c.yellow, c.note];
  const line = ["coalesce", ["get", "color"], c.route];
  paint("pbuild-fill", { "fill-color": c.garage }); paint("pbuild-outline", { "line-color": c.garage });
  paint("pstreet-line", { "line-color": c.meter }); paint("pmeter-dot", { "circle-color": c.meter });
  paint("route-case", { "line-color": c.casing });
  paint("route-core", { "line-color": line });
  paint("route-walk", { "line-color": c.walk });
  paint("me-pulse", { "circle-color": c.route });
  paint("me-core", { "circle-color": c.route, "circle-stroke-color": c.pin });
  paint("dest-core", { "circle-color": c.pin, "circle-stroke-color": c.route });
  paint("dest-num", { "text-color": "#13232D" });
  paint("nav-halo", { "circle-color": c.route }); paint("nav-pos", { "circle-color": c.route, "circle-stroke-color": c.pin });
  paint("alert-note", { "circle-color": c.note, "circle-stroke-color": c.casing });
  paint("alert-glow", { "circle-color": severity });
  paint("alert-core", { "circle-color": severity, "circle-stroke-color": c.pin });
}
