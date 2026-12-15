// Last to load: everything above is defined, so the app can start.
applyTheme();
if (!TOKEN) {
  document.getElementById("map").innerHTML =
    '<div class="no-token">No Mapbox token found.<br>Add <code>MAPBOX_TOKEN=pk.your_token</code> to your .env, then restart.</div>';
} else {
  boot();
}
