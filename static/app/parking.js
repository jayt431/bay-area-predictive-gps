// Zoom to the destination, then draw real curbside lines + garage outlines.
// Street/building geometry only exists at street-level zoom, so fly in first.
function showParkingGeometry() {
  if (!currentDestPt || !currentZones.length) return;
  // Frame the destination AND all parking zones so every zone is on-screen
  // (queryRenderedFeatures only sees what's in view). Cap zoom so streets
  // and buildings still render.
  const pts = [currentDestPt, ...currentZones.map(z => [z.lon, z.lat])];
  const b = pts.reduce((bb, c) => bb.extend(c), new mapboxgl.LngLatBounds(pts[0], pts[0]));
  map.fitBounds(b, { padding: isPhone() ? 60 : 140, maxZoom: 16.5, duration: 800 });
  map.once("idle", drawParkingGeometry);
  setTimeout(drawParkingGeometry, 1800); // backup if idle already fired
}

function drawParkingGeometry() {
  const streets = [], buildings = [], meterDots = [];
  const streetZones = currentZones;  // all real metered streets now

  streetZones.forEach(z => {
    // curbside line: snap the street's meter-centroid to the nearest real road
    const p = map.project([z.lon, z.lat]);
    const box = [[p.x - 90, p.y - 90], [p.x + 90, p.y + 90]];
    const road = nearestFeature(box, "road", [z.lon, z.lat], "line");
    if (road) { road.properties = {}; streets.push(road); }
    // real meter locations as dots
    (z.meters || []).forEach(m => meterDots.push({
      type: "Feature", geometry: { type: "Point", coordinates: m },
      properties: {},
    }));
  });

  // Garages: real parking POIs from the map, building outlined
  const garages = findRealGarages();
  garages.forEach(g => { if (g.building) { g.building.properties = {}; buildings.push(g.building); } });

  map.getSource("pstreets").setData({ type: "FeatureCollection", features: streets });
  map.getSource("pmeters").setData({ type: "FeatureCollection", features: meterDots });
  map.getSource("pbuildings").setData({ type: "FeatureCollection", features: buildings });

  renderParkingPanel([...streetZones, ...garages.map(g => ({
    name: g.name, type: "garage", note: g.note,
  }))]);
}

// Recolor Mapbox's dark base into the LEMMINO look: near-black land,
// white building outlines, dark thin roads, minimal labels. Roads and
// buildings stay *rendered* (just restyled) — the parking/garage detection
// reads their geometry, so they must never be hidden. Only labels/POIs hide.
function applyLemminoStyle() {
  const layers = (map.getStyle().layers) || [];
  layers.forEach(l => {
    const id = l.id;
    try {
      if (l.type === "symbol") {
        // Keep road/street name labels (useful for nav) but dim them; hide the rest.
        const keep = /road|street|highway|motorway|shield/i.test(id);
        map.setLayoutProperty(id, "visibility", keep ? "visible" : "none");
        if (keep) {
          map.setPaintProperty(id, "text-color", "#5c5c66");
          map.setPaintProperty(id, "text-halo-color", "#000000");
          map.setPaintProperty(id, "text-halo-width", 1.2);
        }
      } else if (l.type === "background") {
        map.setPaintProperty(id, "background-color", "#08080A");
      } else if (l.type === "fill") {
        if (/water/i.test(id)) map.setPaintProperty(id, "fill-color", "#0c1016");
        else if (/building/i.test(id)) map.setPaintProperty(id, "fill-color", "#101014");
        else map.setPaintProperty(id, "fill-color", "#0A0A0B");   // land / landuse
      } else if (l.type === "fill-extrusion") {
        map.setPaintProperty(id, "fill-extrusion-color", "#101014");
      } else if (l.type === "line" && /road|street|bridge|tunnel|motorway/i.test(id)) {
        map.setPaintProperty(id, "line-color", "#26262c");
      }
    } catch (e) { /* property not on this layer — ignore */ }
  });

  // The signature: thin white building outlines over the near-black base.
  const src = vectorSourceId();
  if (src && !map.getLayer("lemmino-building-outline")) {
    try {
      map.addLayer({
        id: "lemmino-building-outline", type: "line",
        source: src, "source-layer": "building",
        paint: {
          "line-color": "#c9c9d2",
          "line-opacity": ["interpolate", ["linear"], ["zoom"], 13, 0.25, 16, 0.55],
          "line-width": ["interpolate", ["linear"], ["zoom"], 13, 0.3, 17, 1.0],
        },
      });
    } catch (e) { /* source-layer name differs — skip outlines */ }
  }
}

function vectorSourceId() {
  const s = map.getStyle().sources;
  for (const id in s) { if (s[id].type === "vector" && String(s[id].url || "").includes("mapbox")) return id; }
  return "composite";
}

// Find real parking garages from the map's tile data (rendered or not)
function findRealGarages() {
  let pl = [];
  try { pl = map.querySourceFeatures(vectorSourceId(), { sourceLayer: "poi_label" }); } catch {}
  const dest = turf.point(currentDestPt);
  const near = pl.filter(f => f.geometry.type === "Point" &&
    turf.distance(dest, turf.point(f.geometry.coordinates), { units: "kilometers" }) < 0.5);

  const parking = near.filter(f => {
    const c = String(f.properties.class || "").toLowerCase();
    const mk = String(f.properties.maki || "").toLowerCase();
    const ty = String(f.properties.type || "").toLowerCase();
    return mk === "parking" || c.includes("parking") || ty.includes("parking");
  });

  const seen = new Set(), out = [];
  parking.forEach(f => {
    const c = f.geometry.coordinates;
    const key = (f.properties.name || "") + c[0].toFixed(4) + c[1].toFixed(4);
    if (seen.has(key)) return; seen.add(key);
    const p = map.project(c);
    const bld = nearestFeature([[p.x - 45, p.y - 45], [p.x + 45, p.y + 45]], "building", c, "polygon");
    out.push({ name: f.properties.name || "Parking garage", lon: c[0], lat: c[1],
               note: "Parking garage", building: bld });
  });
  return out;
}

// Nearest rendered road line / building polygon to a point (real Mapbox geometry)
function nearestFeature(box, sourceLayer, near, kind) {
  let feats;
  try { feats = map.queryRenderedFeatures(box); } catch { return null; }
  feats = feats.filter(f => f.sourceLayer === sourceLayer);
  const target = turf.point(near);

  if (kind === "polygon") {
    const polys = feats.filter(f => f.geometry.type === "Polygon" || f.geometry.type === "MultiPolygon");
    for (const f of polys) {
      try { if (turf.booleanPointInPolygon(target, f)) return { type: "Feature", geometry: f.geometry, properties: {} }; } catch {}
    }
    let best = null, bestD = Infinity;
    polys.forEach(f => {
      try { const d = turf.distance(target, turf.centroid(f)); if (d < bestD) { bestD = d; best = { type: "Feature", geometry: f.geometry, properties: {} }; } } catch {}
    });
    return best;
  }

  let best = null, bestD = Infinity;
  feats.filter(f => f.geometry.type === "LineString" || f.geometry.type === "MultiLineString").forEach(f => {
    try {
      turf.flatten(f).features.forEach(seg => {
        if (seg.geometry.type !== "LineString") return;
        const d = turf.pointToLineDistance(target, seg, { units: "kilometers" });
        if (d < bestD) { bestD = d; best = { type: "Feature", geometry: seg.geometry, properties: {} }; }
      });
    } catch {}
  });
  return best;
}

function availLabel(a) { return a === "easy" ? "Open" : a === "moderate" ? "Tight" : "Full"; }

function renderParkingPanel(zones) {
  document.getElementById("parking-panel").classList.add("open");
  const list = document.getElementById("parking-list"), sum = document.getElementById("pk-sum");
  // Streets whose rules are known; "Metered" alone tells a driver nothing.
  const known = zones.filter(z => z.type !== "garage" && z.rules);
  const streets = (known.length ? known : zones.filter(z => z.type !== "garage")).slice(0, 4);
  // Garages by name from the search, plus any the map itself shows once zoomed in.
  const garages = parkingGarages.slice();
  zones.filter(z => z.type === "garage").forEach(z => {
    if (!garages.some(g => g.name.toLowerCase() === (z.name || "").toLowerCase())) garages.push({ name: z.name, m: null });
  });
  if (!streets.length && !garages.length) {
    // Two very different empty states: the feed failed, or the feed is fine
    // and this place genuinely has no parking data.
    sum.textContent = parkingError ? "unavailable right now" : "no data for this area";
    list.innerHTML = parkingError
      ? '<div class="pk-foot">Parking data is unavailable right now.</div>'
      : '<div class="pk-foot">No garages or metered streets found here. Street data covers San Francisco only.</div>';
    return;
  }
  sum.textContent = [garages.length ? `${garages.length} garage${garages.length === 1 ? "" : "s"}` : "",
                     streets.length ? "street parking" : ""].filter(Boolean).join(" · ");
  const walk = m => m == null ? "" : `${Math.max(1, Math.round(m * 1.3 / 80))} min walk`;
  let html = "";
  // A game or concert at the destination is when street parking runs out.
  if (parkingEvent) html += `<div class="pk-event"><b>${escapeHtml(parkingEvent)}</b> around when you arrive.
    Street parking fills early; a garage is the safer bet.</div>`;
  if (garages.length) {
    html += `<div class="pk-sec"><span class="pk-dot garage"></span><span class="mono-label">Garages and lots</span></div>`;
    html += garages.map(g => `
      <div class="pk-row"><span class="nm">${escapeHtml(g.name)}</span><span class="ct">${walk(g.m)}</span></div>`).join("");
  }
  if (streets.length) {
    const when = parkingWhen ? whenText(parkingWhen) : "now";
    html += `<div class="pk-sec"><span class="pk-dot metered"></span><span class="mono-label">Street meters · ${escapeHtml(when)}</span></div>`;
    html += streets.map(z => `
      <div class="pk-row">
        <span class="nm">${escapeHtml(z.name)}</span>
        <span class="ct${!z.rules || z.rules.paid ? "" : z.rules.blocked ? " no" : " free"}">${
          z.rules ? escapeHtml(z.rules.text) + (z.rules.varies ? " · some spaces differ" : "") : "Metered"}</span>
      </div>`).join("");
    html += `<div class="pk-foot">From SFMTA's meter rules; check the sign. How full a street gets isn't published, so it isn't guessed.</div>`;
  }
  list.innerHTML = html;
}
