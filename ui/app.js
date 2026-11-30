import * as maplibregl from "/vendor/maplibre-gl.mjs";

const libraryStatus = document.querySelector("#status");
const capabilityList = document.querySelector("#capability-list");
const message = document.querySelector("#map-message");
const coverageBanner = document.querySelector("#coverage-banner");
const credit = document.querySelector("#credit");
const explorerSection = document.querySelector(".explorer");

const featureCard = document.querySelector("#feature-card");
const featureTitle = document.querySelector("#feature-title");
const featureProps = document.querySelector("#feature-props");
const featureClose = document.querySelector("#feature-close");

const searchForm = document.querySelector("#search-form");
const searchInput = document.querySelector("#search-input");
const searchInView = document.querySelector("#search-in-view");
const searchClear = document.querySelector("#search-clear");
const searchStatus = document.querySelector("#search-status");
const searchResults = document.querySelector("#search-results");
const searchCredit = document.querySelector("#search-credit");

const routeForm = document.querySelector("#route-form");
const routeCosting = document.querySelector("#route-costing");
const routeStart = document.querySelector("#route-start");
const routeEnd = document.querySelector("#route-end");
const routePickStart = document.querySelector("#route-pick-start");
const routePickEnd = document.querySelector("#route-pick-end");
const routeSubmit = document.querySelector("#route-submit");
const routeClear = document.querySelector("#route-clear");
const routeStatus = document.querySelector("#route-status");
const routeSummary = document.querySelector("#route-summary");
const routeMetrics = document.querySelector("#route-metrics");
const routeProfileNote = document.querySelector("#route-profile-note");
const routeCoverageWarning = document.querySelector("#route-coverage-warning");
const routeManeuvers = document.querySelector("#route-maneuvers");
const routeDisclaimer = document.querySelector("#route-disclaimer");

const gpxFile = document.querySelector("#gpx-file");
const gpxStatus = document.querySelector("#gpx-status");
const gpxFocus = document.querySelector("#gpx-focus");
const gpxClear = document.querySelector("#gpx-clear");
const locate = document.querySelector("#locate");
const locationStatus = document.querySelector("#location-status");
const locationClear = document.querySelector("#location-clear");
const fieldCoverage = document.querySelector("#field-coverage");

let map;
let selected;
let activeBasemapItem;
let activeBasemapLayerIDs = [];
let activeBasemapToggle;
let selectionVersion = 0;

const overlays = [];
const rasterLayers = [];
const overlayColors = {
  "land-management": "#b57c1e",
  mvum: "#b44931",
};
const fallbackOverlayColors = ["#26704e", "#6252a8", "#27638d", "#8d5b27"];

let gpx;
let position;
let selectedPlace;
let activeRoute;
let routeWaypoints = { start: undefined, end: undefined };
let pickMode = "";
let archiveBounds;
let archiveRawBounds;
let fileVersion = 0;
let locationVersion = 0;
let searchVersion = 0;
let routeVersion = 0;

function showFieldStatus(element, value, error = false) {
  element.textContent = value;
  element.hidden = !value;
  element.dataset.error = error;
}

function featureCollection(features = []) {
  return { type: "FeatureCollection", features };
}

function feature(type, coordinates, properties = {}) {
  return { type: "Feature", geometry: { type, coordinates }, properties };
}

function formatAxis(value, posHemisphere, negHemisphere) {
  const hemisphere = value >= 0 ? posHemisphere : negHemisphere;
  return `${Math.abs(value).toFixed(2)}°${hemisphere}`;
}

function formatBounds(bounds) {
  if (!Array.isArray(bounds) || bounds.length !== 4) return "";
  return `${formatAxis(bounds[0], "E", "W")}–${formatAxis(bounds[2], "E", "W")} · ${formatAxis(bounds[1], "N", "S")}–${formatAxis(bounds[3], "N", "S")}`;
}

function formatBytes(bytes) {
  if (bytes < 100_000) {
    return `${Math.max(1, Math.round(bytes / 1000))} KB`;
  }
  return new Intl.NumberFormat(undefined, {
    style: "unit",
    unit: "megabyte",
    maximumFractionDigits: 2,
  }).format(bytes / 1e6);
}

function roleLabel(role, format) {
  switch (role) {
    case "basemap": return "Basemap";
    case "terrain": return "Terrain";
    case "imagery": return "Aerial imagery";
    case "land-management": return "BLM land";
    case "mvum": return "USFS MVUM";
    default: return format === "geojson" ? "Overlay" : "Map";
  }
}

function parseGPX(xml) {
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  const root = doc.documentElement;
  const parserError = ["http://www.mozilla.org/newlayout/xml/parsererror.xml", "http://www.w3.org/1999/xhtml"]
    .some(namespace => doc.getElementsByTagNameNS(namespace, "parsererror").length > 0);
  if (doc.doctype || parserError || root?.localName !== "gpx" || ![
    null, "http://www.topografix.com/GPX/1/0", "http://www.topografix.com/GPX/1/1",
  ].includes(root.namespaceURI)) {
    throw new Error("Choose a valid GPX document.");
  }

  const features = [];
  const bounds = new maplibregl.LngLatBounds();
  const children = (element, name) => Array.from(element.children).filter(
    child => child.localName === name && child.namespaceURI === root.namespaceURI,
  );
  const coordinate = (element, name, limit) => {
    const value = element.getAttribute(name)?.trim();
    if (!value || !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(value) || Math.abs(Number(value)) > limit) {
      throw new Error("The GPX contains an invalid coordinate.");
    }
    return Number(value);
  };
  const point = element => {
    const coordinates = [coordinate(element, "lon", 180), coordinate(element, "lat", 90)];
    bounds.extend(coordinates);
    return coordinates;
  };
  const addPath = points => {
    if (points.length === 0) return;
    features.push(points.length === 1 ? feature("Point", points[0]) : feature("LineString", points));
  };

  for (const track of children(root, "trk")) {
    for (const segment of children(track, "trkseg")) addPath(children(segment, "trkpt").map(point));
  }
  for (const route of children(root, "rte")) addPath(children(route, "rtept").map(point));
  for (const waypoint of children(root, "wpt")) features.push(feature("Point", point(waypoint)));
  if (!features.length) throw new Error("This GPX has no track, route or waypoint coordinates.");
  return { data: featureCollection(features), bounds };
}

const fieldSources = {
  "field-route": { type: "geojson", data: featureCollection() },
  "field-route-stops": { type: "geojson", data: featureCollection() },
  "field-gpx": { type: "geojson", data: featureCollection() },
  "field-search": { type: "geojson", data: featureCollection() },
  "field-location": { type: "geojson", data: featureCollection() },
};

const fieldLayers = [
  { id: "route-outline", source: "field-route", type: "line", paint: { "line-width": 8, "line-color": "#fffdf5" } },
  { id: "route-line", source: "field-route", type: "line", paint: { "line-width": 4.5, "line-color": "#0e6b50" } },
  { id: "route-stops", source: "field-route-stops", type: "circle", paint: {
    "circle-radius": 6.5,
    "circle-color": ["match", ["get", "stop"], "start", "#1b6e44", "#a83820"],
    "circle-stroke-width": 2.5,
    "circle-stroke-color": "#fffdf5",
  } },
  { id: "gpx-outline", source: "field-gpx", type: "line", paint: { "line-width": 7, "line-color": "#fffdf5" } },
  { id: "gpx-line", source: "field-gpx", type: "line", paint: { "line-width": 4, "line-color": "#792a70" } },
  { id: "gpx-point", source: "field-gpx", type: "circle", paint: {
    "circle-radius": 6, "circle-color": "#792a70", "circle-stroke-width": 2, "circle-stroke-color": "#fffdf5",
  } },
  { id: "search-pin", source: "field-search", type: "circle", paint: {
    "circle-radius": 8, "circle-color": "#c94a1a", "circle-stroke-width": 3, "circle-stroke-color": "#fffdf5",
  } },
  { id: "location-point", source: "field-location", type: "circle", paint: {
    "circle-radius": 8, "circle-color": "#135ea8", "circle-stroke-width": 3, "circle-stroke-color": "#fffdf5",
  } },
];

function syncFieldSources() {
  map?.getSource("field-gpx")?.setData(gpx?.data ?? featureCollection());
  map?.getSource("field-location")?.setData(position ? featureCollection([feature("Point", position)]) : featureCollection());
  map?.getSource("field-search")?.setData(
    selectedPlace ? featureCollection([feature("Point", [selectedPlace.longitude, selectedPlace.latitude], { name: selectedPlace.name })]) : featureCollection(),
  );
  map?.getSource("field-route")?.setData(
    activeRoute ? featureCollection([{ type: "Feature", geometry: activeRoute.geometry, properties: {} }]) : featureCollection(),
  );
  const stopFeatures = [];
  if (routeWaypoints.start) stopFeatures.push(feature("Point", routeWaypoints.start, { stop: "start" }));
  if (routeWaypoints.end) stopFeatures.push(feature("Point", routeWaypoints.end, { stop: "end" }));
  map?.getSource("field-route-stops")?.setData(featureCollection(stopFeatures));

  const notices = [];
  if (gpx && archiveBounds && (!archiveBounds.contains(gpx.bounds.getSouthWest()) ||
    !archiveBounds.contains(gpx.bounds.getNorthEast()))) {
    notices.push("Some GPX coordinates are outside the selected map’s bounds.");
  }
  if (position && archiveBounds && !archiveBounds.contains(position)) {
    notices.push("Your location is outside the selected map’s bounds.");
  }
  showFieldStatus(fieldCoverage, notices.join(" "));
}

function updateCoverageBanner() {
  if (!map || !archiveBounds || !archiveRawBounds) {
    coverageBanner.hidden = true;
    coverageBanner.textContent = "";
    return;
  }
  const center = map.getCenter();
  if (!archiveBounds.contains([center.lng, center.lat])) {
    coverageBanner.textContent = `Outside installed coverage (${formatBounds(archiveRawBounds)}) — local map tiles stop at the boundary.`;
    coverageBanner.hidden = false;
    return;
  }
  coverageBanner.hidden = true;
  coverageBanner.textContent = "";
}

function updateAttributionCredit() {
  const credits = [];
  if (activeBasemapItem && (!activeBasemapToggle || activeBasemapToggle.checked)) {
    credits.push(activeBasemapItem.attribution);
  }
  for (const { item, checkbox } of rasterLayers) {
    if (checkbox.checked && item.attribution && !credits.includes(item.attribution)) {
      credits.push(item.attribution);
    }
  }
  if (!credits.length && activeBasemapItem) {
    credits.push(activeBasemapItem.attribution);
  }
  if (credits.length && activeBasemapItem) {
    credit.textContent = credits.join(" · ");
    credit.href = activeBasemapItem.source;
    credit.hidden = false;
  }
}

function fieldMap(action) {
  if (!map) openEmptyMap();
  const view = map;
  if (!view) return;
  const reveal = () => {
    if (view !== map) return;
    action(view);
    view.getContainer().scrollIntoView({ block: "nearest" });
  };
  if (view.getSource("field-gpx")) reveal();
  else view.once("style.load", reveal);
}

function focusGPX() {
  if (gpx) fieldMap(view => {
    if (gpx) view.fitBounds(gpx.bounds, { padding: 36, maxZoom: 15, duration: 0 });
  });
}

gpxFile.addEventListener("change", async () => {
  const file = gpxFile.files[0];
  if (!file) return;
  const version = ++fileVersion;
  gpxFile.value = "";
  showFieldStatus(gpxStatus, "Reading GPX…");
  try {
    if (file.size > 20 * 1024 * 1024) throw new Error("Choose a GPX file up to 20 MiB.");
    const xml = await file.text();
    if (version !== fileVersion) return;
    gpx = parseGPX(xml);
    gpxFocus.hidden = false;
    gpxClear.hidden = false;
    showFieldStatus(gpxStatus, file.name);
    syncFieldSources();
    focusGPX();
  } catch (error) {
    if (version === fileVersion) {
      const retained = gpx ? " The previous GPX is still displayed." : "";
      showFieldStatus(gpxStatus, error.message + retained, true);
    }
  }
});

gpxFocus.addEventListener("click", focusGPX);
gpxClear.addEventListener("click", () => {
  fileVersion++;
  gpx = undefined;
  gpxFocus.hidden = true;
  gpxClear.hidden = true;
  showFieldStatus(gpxStatus, "");
  syncFieldSources();
});

locate.addEventListener("click", () => {
  if (!window.isSecureContext || !navigator.geolocation) {
    showFieldStatus(locationStatus, "Location requires browser support and a secure address (HTTPS or localhost).", true);
    return;
  }
  const version = ++locationVersion;
  locate.disabled = true;
  locationClear.hidden = false;
  locationClear.textContent = position ? "Clear location" : "Cancel";
  showFieldStatus(locationStatus, "Finding your location…");
  navigator.geolocation.getCurrentPosition(({ coords }) => {
    if (version !== locationVersion) return;
    locate.disabled = false;
    position = [coords.longitude, coords.latitude];
    locationClear.textContent = "Clear location";
    showFieldStatus(locationStatus, `Estimated accuracy ±${Math.ceil(coords.accuracy)} m`);
    syncFieldSources();
    fieldMap(view => {
      if (position) view.jumpTo({ center: position, zoom: Math.max(view.getZoom(), 13) });
    });
  }, error => {
    if (version !== locationVersion) return;
    locate.disabled = false;
    locationClear.hidden = !position;
    const details = {
      1: "Location permission was denied.",
      2: "The device could not determine its location.",
      3: "Finding your location timed out. Try again.",
    };
    showFieldStatus(locationStatus, details[error.code] ?? "Could not find your location.", true);
  }, { enableHighAccuracy: true, timeout: 10000 });
});

locationClear.addEventListener("click", () => {
  locationVersion++;
  locate.disabled = false;
  position = undefined;
  locationClear.hidden = true;
  showFieldStatus(locationStatus, "");
  syncFieldSources();
});

function showMessage(value) {
  message.textContent = value;
  message.hidden = !value;
}

function splitVectorLayers(metadata, visible = true) {
  const underlay = [];
  const overlay = [];
  const names = new Set((metadata.vector_layers ?? []).map(layer => layer.id));
  const palette = {
    earth: "#ebe8d5", landuse: "#dce5c9", landcover: "#d4e2bc",
    water: "#88b4c7", buildings: "#cfba9d", transportation: "#926343",
    roads: "#926343", boundaries: "#7a7e70", pois: "#416450",
  };
  const geometry = [
    ["fill", "Polygon", "#d9dfca"],
    ["line", "LineString", "#785e4a"],
    ["circle", "Point", "#416450"],
  ];
  const ordered = [...Object.keys(palette).filter(name => names.has(name)),
    ...[...names].filter(name => !Object.hasOwn(palette, name))];
  const visibility = visible ? "visible" : "none";
  for (const [kind, shape, fallback] of geometry) {
    for (const name of ordered) {
      if (typeof name !== "string") continue;
      const layer = {
        id: `${name}-${kind}`,
        type: kind,
        source: "archive",
        "source-layer": name,
        layout: { visibility },
        filter: ["==", ["geometry-type"], shape],
        paint: {
          [`${kind}-color`]: Object.hasOwn(palette, name) ? palette[name] : fallback,
          ...(kind === "circle" ? { "circle-radius": 2 } : {}),
        },
      };
      if (kind === "fill" && name !== "buildings") underlay.push(layer);
      else overlay.push(layer);
    }
  }
  return { underlay, overlay };
}

function rasterAttachmentStyle() {
  const sources = {};
  const imageryLayers = [];
  const terrainLayers = [];
  for (const { item, checkbox } of rasterLayers) {
    const sourceID = "raster-" + item.id;
    const archiveURL = new URL(`/archives/${item.id}`, location.href).href;
    sources[sourceID] = { type: "raster", url: "pmtiles://" + archiveURL };
    const isTerrain = item.role === "terrain";
    const layer = {
      id: sourceID + "-layer",
      type: "raster",
      source: sourceID,
      layout: { visibility: checkbox.checked ? "visible" : "none" },
      paint: { "raster-opacity": isTerrain ? 0.38 : 0.88 },
    };
    if (isTerrain) terrainLayers.push(layer);
    else imageryLayers.push(layer);
  }
  return { sources, imageryLayers, terrainLayers };
}

function overlayColorFor(item, fallbackIndex) {
  return overlayColors[item.role] ?? fallbackOverlayColors[fallbackIndex % fallbackOverlayColors.length];
}

function overlayStyle() {
  const sources = {};
  const layers = [];
  for (const [index, { item, checkbox, color }] of overlays.entries()) {
    const source = "overlay-" + item.id;
    const stroke = color ?? overlayColorFor(item, index);
    sources[source] = { type: "geojson", data: "/archives/" + item.id };
    const layout = { visibility: checkbox.checked ? "visible" : "none" };
    const isMVUM = item.role === "mvum";
    for (const [type, geometry, paint] of [
      ["fill", "Polygon", { "fill-color": stroke, "fill-opacity": 0.14 }],
      ["line", "LineString", {
        "line-color": stroke,
        "line-width": isMVUM ? 3 : 2,
        ...(isMVUM ? { "line-dasharray": [2.2, 1.1] } : {}),
      }],
      ["circle", "Point", { "circle-color": stroke, "circle-radius": 4 }],
    ]) {
      layers.push({
        id: source + "-" + type,
        source,
        type,
        layout,
        paint,
        filter: ["==", ["geometry-type"], geometry],
      });
    }
  }
  return { sources, layers };
}

function appendLayerDetails(container, item) {
  const badges = document.createElement("div");
  badges.className = "badge-row";
  const badge = document.createElement("span");
  badge.className = "role-badge";
  badge.dataset.role = item.role || "";
  badge.textContent = roleLabel(item.role, item.format);
  badges.append(badge);
  if (item.maxZoom > 0) {
    const zoom = document.createElement("span");
    zoom.className = "role-badge";
    zoom.textContent = `z${item.minZoom ?? 0}–${item.maxZoom}`;
    badges.append(zoom);
  }
  container.append(badges);

  const metaParts = [formatBytes(item.bytes), item.license];
  if (item.vintage) metaParts.unshift(`Source: ${item.vintage}`);
  const meta = document.createElement("p");
  meta.className = "meta-line";
  meta.textContent = metaParts.filter(Boolean).join(" · ");
  container.append(meta);

  if (Array.isArray(item.bounds)) {
    const boundsLine = document.createElement("p");
    boundsLine.className = "bounds-line";
    boundsLine.textContent = `Bounds: ${formatBounds(item.bounds)}`;
    container.append(boundsLine);
  }

  if (item.accessNote) {
    const note = document.createElement("p");
    note.className = "access-note";
    note.textContent = item.accessNote;
    container.append(note);
  }

  const prov = document.createElement("div");
  prov.className = "provenance-row";
  const link = document.createElement("a");
  link.href = item.source;
  link.textContent = item.attribution || "Data source";
  link.title = item.license;
  prov.append(link);
  container.append(prov);
}

function addRasterLayer(item) {
  const row = document.createElement("li");
  row.className = "card raster-card";
  const label = document.createElement("label");
  const checkbox = document.createElement("input");
  checkbox.type = "checkbox";
  checkbox.checked = item.role === "terrain";
  checkbox.dataset.rasterRole = item.role || "raster";
  label.append(checkbox, item.title);
  row.append(label);
  appendLayerDetails(row, item);

  document.querySelector("#raster-list").append(row);
  document.querySelector("#raster-section").hidden = false;
  rasterLayers.push({ item, checkbox });

  checkbox.addEventListener("change", () => {
    const layerID = "raster-" + item.id + "-layer";
    if (map?.getLayer(layerID)) {
      map.setLayoutProperty(layerID, "visibility", checkbox.checked ? "visible" : "none");
    } else if (!map && window.pmtiles) {
      openEmptyMap();
    }
    updateAttributionCredit();
  });
}

function addOverlay(item) {
  const row = document.createElement("li");
  row.className = "card overlay";
  const label = document.createElement("label");
  const checkbox = document.createElement("input");
  checkbox.type = "checkbox";
  checkbox.checked = true;
  checkbox.dataset.overlayRole = item.role || "overlay";
  const colorValue = overlayColorFor(item, overlays.length);
  const swatch = document.createElement("span");
  swatch.className = "swatch";
  swatch.style.backgroundColor = colorValue;
  swatch.setAttribute("aria-hidden", "true");
  label.append(checkbox, swatch, item.title);
  row.append(label);
  appendLayerDetails(row, item);

  document.querySelector("#overlay-list").append(row);
  document.querySelector("#overlays").hidden = false;
  overlays.push({ item, checkbox, color: colorValue });
  checkbox.addEventListener("change", () => {
    for (const type of ["fill", "line", "circle"]) {
      const layer = "overlay-" + item.id + "-" + type;
      if (map?.getLayer(layer)) {
        map.setLayoutProperty(layer, "visibility", checkbox.checked ? "visible" : "none");
      }
    }
  });
}

function setPickMode(nextMode) {
  pickMode = pickMode === nextMode ? "" : nextMode;
  explorerSection.dataset.picking = pickMode ? "true" : "false";
  routePickStart.dataset.picking = pickMode === "start" ? "true" : "false";
  routePickEnd.dataset.picking = pickMode === "end" ? "true" : "false";
  if (pickMode) {
    showFieldStatus(routeStatus, `Click the map to choose the route ${pickMode === "start" ? "start" : "destination"}…`);
    if (!map) openEmptyMap();
  }
}

featureClose.addEventListener("click", () => {
  featureCard.hidden = true;
});

function inspectClickedOverlay(view, point) {
  const queryableLayers = [];
  for (const { item } of overlays) {
    for (const type of ["line", "fill", "circle"]) {
      const id = `overlay-${item.id}-${type}`;
      if (view.getLayer(id)) queryableLayers.push(id);
    }
  }
  if (!queryableLayers.length) return;
  const hits = view.queryRenderedFeatures(point, { layers: queryableLayers });
  if (!hits.length) {
    featureCard.hidden = true;
    return;
  }
  const hit = hits[0];
  const props = hit.properties ?? {};
  const title = props.name || props.mvum_symbol_name || props.adm_manage || props.adm_code || "Overlay feature";
  featureTitle.textContent = title;
  featureProps.replaceChildren();
  const interesting = [
    ["Route ID", props.id || props.field_id],
    ["Designation", props.mvum_symbol_name],
    ["Season", props.highclearancevehicle_datesopen || props.passengervehicle_datesopen || props.seasonal],
    ["Maintenance", props.operationalmaintlevel],
    ["District", props.districtname || props.forestname],
    ["Manager", props.adm_manage || props.LAND_MNGR || props.adm_code],
  ];
  for (const [term, value] of interesting) {
    if (!value) continue;
    const dt = document.createElement("dt");
    dt.textContent = term;
    const dd = document.createElement("dd");
    dd.textContent = String(value);
    featureProps.append(dt, dd);
  }
  featureCard.hidden = featureProps.children.length === 0;
}

function mountMap(sources, underlayLayers, overlayVectorLayers, options = {}) {
  const overlay = overlayStyle();
  const rasters = window.pmtiles ? rasterAttachmentStyle() : { sources: {}, imageryLayers: [], terrainLayers: [] };
  map?.remove();
  map = undefined;
  const view = new maplibregl.Map({
    container: "map",
    attributionControl: false,
    ...options,
    style: {
      version: 8,
      sources: { ...sources, ...rasters.sources, ...overlay.sources, ...fieldSources },
      layers: [
        { id: "ground", type: "background", paint: { "background-color": "#ebe8d5" } },
        ...underlayLayers,
        ...rasters.imageryLayers,
        ...rasters.terrainLayers,
        ...overlayVectorLayers,
        ...overlay.layers,
        ...fieldLayers,
      ],
    },
  });
  map = view;
  view.addControl(new maplibregl.NavigationControl());
  view.once("style.load", () => {
    if (view !== map) return;
    for (const { checkbox } of overlays) checkbox.dispatchEvent(new Event("change"));
    syncFieldSources();
    updateCoverageBanner();
  });
  view.on("moveend", () => {
    if (view === map) updateCoverageBanner();
  });
  view.on("click", event => {
    if (view !== map) return;
    if (pickMode) {
      const coords = [Number(event.lngLat.lng.toFixed(5)), Number(event.lngLat.lat.toFixed(5))];
      const formatted = `${coords[0]}, ${coords[1]}`;
      if (pickMode === "start") {
        routeStart.value = formatted;
        routeWaypoints.start = coords;
      } else {
        routeEnd.value = formatted;
        routeWaypoints.end = coords;
      }
      setPickMode("");
      showFieldStatus(routeStatus, "");
      syncFieldSources();
      return;
    }
    inspectClickedOverlay(view, event.point);
  });
  view.on("error", event => {
    if (view === map) showMessage(event.error?.message ?? "Could not render the map.");
  });
  return view;
}

function openEmptyMap() {
  try {
    archiveBounds = undefined;
    archiveRawBounds = undefined;
    activeBasemapLayerIDs = [];
    mountMap({}, [], []);
    if (!selected) showMessage("");
  } catch (error) {
    showMessage(error.message);
  }
}

async function openMap(item, button, toggleCheckbox) {
  const version = ++selectionVersion;
  if (selected) selected.setAttribute("aria-pressed", "false");
  selected = button;
  activeBasemapItem = item;
  activeBasemapToggle = toggleCheckbox;
  button.setAttribute("aria-pressed", "true");
  map?.remove();
  map = undefined;
  credit.hidden = true;
  featureCard.hidden = true;
  showMessage("Reading map archive…");
  const archiveURL = new URL(`/archives/${item.id}`, location.href).href;
  try {
    const archive = new pmtiles.PMTiles(archiveURL);
    const header = await archive.getHeader();
    const vector = header.tileType === pmtiles.TileType.Mvt;
    const raster = [pmtiles.TileType.Png, pmtiles.TileType.Jpeg, pmtiles.TileType.Webp, pmtiles.TileType.Avif].includes(header.tileType);
    if (!vector && !raster) throw new Error("This tile encoding has no preview.");

    const visible = toggleCheckbox ? toggleCheckbox.checked : true;
    let underlay = [];
    let vectorTop = [];
    if (vector) {
      const split = splitVectorLayers(await archive.getMetadata(), visible);
      underlay = split.underlay;
      vectorTop = split.overlay;
      if (underlay.length + vectorTop.length === 0) throw new Error("This vector archive has no layer metadata.");
    } else {
      underlay = [{
        id: "imagery",
        type: "raster",
        source: "archive",
        layout: { visibility: visible ? "visible" : "none" },
      }];
    }
    if (selectionVersion !== version) return;

    activeBasemapLayerIDs = [...underlay, ...vectorTop].map(layer => layer.id);
    archiveRawBounds = item.bounds;
    archiveBounds = new maplibregl.LngLatBounds(item.bounds);
    const view = mountMap({
      archive: { type: vector ? "vector" : "raster", url: "pmtiles://" + archiveURL },
    }, underlay, vectorTop, {
      bounds: item.bounds,
      fitBoundsOptions: { padding: 28, maxZoom: header.maxZoom },
    });
    view.once("load", () => {
      if (map !== view) return;
      if (!view.getSource("archive")) return;
      showMessage("");
      updateAttributionCredit();
      updateCoverageBanner();
    });
  } catch (error) {
    if (selectionVersion === version) showMessage(error.message);
  }
}

function renderCapabilities(caps) {
  capabilityList.replaceChildren();
  const entries = [
    ["basemap", "Basemap", caps.basemap],
    ["terrain", "Terrain", caps.terrain],
    ["imagery", "Imagery", caps.imagery],
    ["overlays", caps.overlays?.available ? `Overlays (${caps.overlays.count})` : "Overlays", caps.overlays],
    ["search", caps.search?.available ? `Search (${caps.search.count})` : "Search", caps.search],
    ["routing", "Routing", caps.routing],
    ["kiwix", "References", caps.kiwix],
    ["martin", "Tiles", caps.martin],
    ["tripPack", "Trip pack", caps.tripPack],
  ];
  for (const [key, label, info] of entries) {
    if (!info) continue;
    const li = document.createElement("li");
    li.className = "cap-pill";
    li.dataset.capability = key;
    li.dataset.state = info.state || "unconfigured";
    if (info.detail) li.title = info.detail;

    const dot = document.createElement("span");
    dot.className = "cap-dot";
    dot.setAttribute("aria-hidden", "true");
    const stateSuffix = info.state === "ready" ? "ready" : (info.state === "unavailable" ? "offline" : "off");
    const text = `${label}: ${stateSuffix}`;
    if (key === "tripPack" && info.available && info.url) {
      const link = document.createElement("a");
      link.href = info.url;
      link.textContent = text;
      li.append(dot, link);
    } else {
      const span = document.createElement("span");
      span.textContent = text;
      li.append(dot, span);
    }
    capabilityList.append(li);
  }

  if (caps.search) {
    if (caps.search.available) {
      showFieldStatus(searchStatus, `${caps.search.count} indexed places ready offline.`);
      if (caps.search.attribution) {
        searchCredit.textContent = `${caps.search.attribution} · ${caps.search.license || ""}`.replace(/ · $/, "");
        searchCredit.hidden = false;
      }
    } else {
      showFieldStatus(searchStatus, caps.search.detail || "Local search index is not configured.");
    }
  }
  if (caps.routing) {
    if (caps.routing.disclaimer) {
      routeDisclaimer.textContent = caps.routing.disclaimer;
    }
    if (!caps.routing.available) {
      showFieldStatus(
        routeStatus,
        caps.routing.configured
          ? "Local Valhalla routing is unreachable — map, search, and GPX remain available."
          : "Local Valhalla routing is not configured — map, search, and GPX remain available.",
      );
    }
  }
}

async function readProblemDetail(response, fallback) {
  try {
    const body = await response.json();
    return body?.detail || body?.title || fallback;
  } catch {
    return fallback;
  }
}

function parseCoordinatePair(raw, label) {
  const parts = raw.split(",").map(part => part.trim()).filter(Boolean);
  if (parts.length !== 2) {
    throw new Error(`Enter ${label} as "longitude, latitude" or pick on the map.`);
  }
  const lon = Number(parts[0]);
  const lat = Number(parts[1]);
  if (!Number.isFinite(lon) || !Number.isFinite(lat) || Math.abs(lon) > 180 || Math.abs(lat) > 90) {
    throw new Error(`${label} coordinates must be valid WGS84 longitude, latitude.`);
  }
  return [lon, lat];
}

searchForm.addEventListener("submit", async event => {
  event.preventDefault();
  const query = searchInput.value.trim();
  if (!query) {
    showFieldStatus(searchStatus, "Enter a place name or category to search.", true);
    return;
  }
  const version = ++searchVersion;
  showFieldStatus(searchStatus, "Searching local pack…");
  const params = new URLSearchParams({ q: query, limit: "12" });
  if (searchInView.checked && map) {
    const b = map.getBounds();
    const west = Math.max(-180, b.getWest());
    const south = Math.max(-90, b.getSouth());
    const east = Math.min(180, b.getEast());
    const north = Math.min(90, b.getNorth());
    if (west <= east && south <= north) {
      params.set("bbox", `${west},${south},${east},${north}`);
    }
  }
  try {
    const response = await fetch(`/api/search?${params.toString()}`);
    if (version !== searchVersion) return;
    if (!response.ok) {
      const detail = await readProblemDetail(response, "Place search is unavailable.");
      searchResults.hidden = true;
      searchResults.replaceChildren();
      showFieldStatus(searchStatus, detail, true);
      return;
    }
    const body = await response.json();
    if (version !== searchVersion) return;
    searchResults.replaceChildren();
    searchClear.hidden = false;
    if (body.attribution) {
      searchCredit.textContent = `${body.attribution}${body.license ? " · " + body.license : ""}`;
      if (body.source) searchCredit.href = body.source;
      searchCredit.hidden = false;
    }
    if (!body.results?.length) {
      searchResults.hidden = true;
      showFieldStatus(searchStatus, `No offline matches for “${body.query}”.`);
      return;
    }
    showFieldStatus(searchStatus, `${body.count} match${body.count === 1 ? "" : "es"} for “${body.query}”.`);
    for (const match of body.results) {
      const li = document.createElement("li");
      li.className = "search-item";
      const hitButton = document.createElement("button");
      hitButton.type = "button";
      hitButton.className = "search-hit";
      hitButton.textContent = match.name;
      hitButton.addEventListener("click", () => {
        selectedPlace = match;
        syncFieldSources();
        fieldMap(view => {
          view.jumpTo({ center: [match.longitude, match.latitude], zoom: Math.max(view.getZoom(), 13.2) });
        });
      });

      const metaRow = document.createElement("div");
      metaRow.className = "hit-meta";
      const cat = document.createElement("span");
      cat.textContent = `${match.category || "place"} · ${match.longitude.toFixed(4)}, ${match.latitude.toFixed(4)}`;

      const actions = document.createElement("div");
      actions.className = "hit-actions";
      const setStart = document.createElement("button");
      setStart.type = "button";
      setStart.textContent = "Start";
      setStart.addEventListener("click", () => {
        routeWaypoints.start = [match.longitude, match.latitude];
        routeStart.value = `${match.longitude.toFixed(5)}, ${match.latitude.toFixed(5)}`;
        syncFieldSources();
      });
      const setEnd = document.createElement("button");
      setEnd.type = "button";
      setEnd.textContent = "End";
      setEnd.addEventListener("click", () => {
        routeWaypoints.end = [match.longitude, match.latitude];
        routeEnd.value = `${match.longitude.toFixed(5)}, ${match.latitude.toFixed(5)}`;
        syncFieldSources();
      });
      actions.append(setStart, setEnd);
      metaRow.append(cat, actions);
      li.append(hitButton, metaRow);
      searchResults.append(li);
    }
    searchResults.hidden = false;
  } catch (error) {
    if (version === searchVersion) {
      showFieldStatus(searchStatus, error.message || "Could not query local search.", true);
    }
  }
});

searchClear.addEventListener("click", () => {
  searchVersion++;
  searchInput.value = "";
  selectedPlace = undefined;
  searchResults.replaceChildren();
  searchResults.hidden = true;
  searchClear.hidden = true;
  showFieldStatus(searchStatus, "");
  syncFieldSources();
});

routePickStart.addEventListener("click", () => setPickMode("start"));
routePickEnd.addEventListener("click", () => setPickMode("end"));

routeForm.addEventListener("submit", async event => {
  event.preventDefault();
  let startCoords;
  let endCoords;
  try {
    startCoords = parseCoordinatePair(routeStart.value, "Start");
    endCoords = parseCoordinatePair(routeEnd.value, "Destination");
  } catch (error) {
    showFieldStatus(routeStatus, error.message, true);
    return;
  }
  routeWaypoints = { start: startCoords, end: endCoords };
  syncFieldSources();

  const version = ++routeVersion;
  routeSubmit.disabled = true;
  showFieldStatus(routeStatus, "Calculating local route…");
  try {
    const response = await fetch("/api/route", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        costing: routeCosting.value,
        waypoints: [
          { longitude: startCoords[0], latitude: startCoords[1], name: "Start" },
          { longitude: endCoords[0], latitude: endCoords[1], name: "Destination" },
        ],
      }),
    });
    if (version !== routeVersion) return;
    routeSubmit.disabled = false;
    if (!response.ok) {
      const detail = await readProblemDetail(response, "Local routing is unavailable.");
      showFieldStatus(routeStatus, detail, true);
      return;
    }
    const body = await response.json();
    if (version !== routeVersion) return;
    activeRoute = body;
    routeClear.hidden = false;
    showFieldStatus(routeStatus, "");

    const miles = body.distanceKm * 0.621371;
    const mins = Math.max(1, Math.round(body.durationSeconds / 60));
    routeMetrics.textContent = `${body.distanceKm.toFixed(1)} km (${miles.toFixed(1)} mi) · ~${mins} min`;
    routeProfileNote.textContent = body.profileNote || "";
    if (body.coverageWarning) {
      routeCoverageWarning.textContent = body.coverageWarning;
      routeCoverageWarning.hidden = false;
    } else {
      routeCoverageWarning.hidden = true;
    }
    if (body.disclaimer) {
      routeDisclaimer.textContent = body.disclaimer;
    }
    routeManeuvers.replaceChildren();
    for (const step of body.maneuvers ?? []) {
      const li = document.createElement("li");
      li.textContent = `${step.instruction} (${step.distanceKm.toFixed(1)} km)`;
      routeManeuvers.append(li);
    }
    routeSummary.hidden = false;
    syncFieldSources();
    fieldMap(view => {
      if (Array.isArray(body.bounds) && body.bounds.length === 4) {
        view.fitBounds(body.bounds, { padding: 44, maxZoom: 14, duration: 0 });
      }
    });
  } catch (error) {
    if (version === routeVersion) {
      routeSubmit.disabled = false;
      showFieldStatus(routeStatus, error.message || "Could not reach local routing.", true);
    }
  }
});

routeClear.addEventListener("click", () => {
  routeVersion++;
  routeSubmit.disabled = false;
  activeRoute = undefined;
  routeWaypoints = { start: undefined, end: undefined };
  routeStart.value = "";
  routeEnd.value = "";
  routeClear.hidden = true;
  routeSummary.hidden = true;
  showFieldStatus(routeStatus, "");
  syncFieldSources();
});

async function loadLibrary() {
  const [libraryResponse, capResult] = await Promise.all([
    fetch("/api/library"),
    fetch("/api/capabilities").then(r => r.ok ? r.json() : null).catch(() => null),
  ]);
  if (!libraryResponse.ok) throw new Error("Library unavailable");
  const data = await libraryResponse.json();
  if (capResult) renderCapabilities(capResult);

  const maps = data.entries.filter(item => item.format !== "geojson");
  const count = maps.length;
  libraryStatus.textContent = count === 1 ? "1 map archive" : `${count} map archives`;
  document.querySelector("#empty").hidden = count > 0;
  data.entries.filter(item => item.format === "geojson").forEach(addOverlay);

  const unavailable = document.querySelector("#unavailable");
  if (data.unavailable.length) {
    unavailable.hidden = false;
    unavailable.textContent = `${data.unavailable.length} archives unavailable. Run the library verification command.`;
  }

  const serviceLabels = {
    KIWIX: "Offline knowledge",
    MARTIN: "Tile service",
    ROUTING: "Routing",
    SEARCH: "Geographic search",
    ATLAS: "Atlas",
    PACK: "Trip pack manifest",
  };
  for (const [name, href] of Object.entries(data.services ?? {})) {
    const li = document.createElement("li");
    const link = document.createElement("a");
    link.textContent = serviceLabels[name] ?? name;
    link.href = href;
    li.append(link);
    document.querySelector("#service-list").append(li);
    document.querySelector("#services").hidden = false;
  }

  if (count === 0) return;
  if (!window.pmtiles) showMessage("Local mapping assets are missing. Run bun run assets.");
  else maplibregl.addProtocol("pmtiles", new pmtiles.Protocol().tile);

  const basemaps = maps.filter(item => item.role !== "terrain" && item.role !== "imagery");
  const rasters = maps.filter(item => item.role === "terrain" || item.role === "imagery");
  const selectableBasemaps = basemaps.length > 0 ? basemaps : rasters;
  if (basemaps.length > 0) {
    rasters.forEach(addRasterLayer);
  }

  const list = document.querySelector("#archives");
  for (const item of selectableBasemaps) {
    const li = document.createElement("li");
    li.className = "card";
    const top = document.createElement("div");
    top.className = "card-top";

    const button = document.createElement("button");
    button.type = "button";
    button.className = "archive-select";
    button.textContent = item.title;
    button.setAttribute("aria-pressed", "false");
    button.disabled = !window.pmtiles;

    const visLabel = document.createElement("label");
    visLabel.className = "checkbox-inline";
    const visCheckbox = document.createElement("input");
    visCheckbox.type = "checkbox";
    visCheckbox.checked = true;
    visCheckbox.dataset.basemapToggle = "true";
    visLabel.append(visCheckbox, "Show");

    button.addEventListener("click", () => openMap(item, button, visCheckbox));
    visCheckbox.addEventListener("change", () => {
      if (selected !== button || !map) return;
      const vis = visCheckbox.checked ? "visible" : "none";
      for (const layerID of activeBasemapLayerIDs) {
        if (map.getLayer(layerID)) map.setLayoutProperty(layerID, "visibility", vis);
      }
      updateAttributionCredit();
    });

    top.append(button, visLabel);
    li.append(top);
    appendLayerDetails(li, item);
    list.append(li);
  }
  list.querySelector("button")?.click();
}

loadLibrary().catch(error => { libraryStatus.textContent = error.message; });
