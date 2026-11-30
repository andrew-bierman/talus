import * as maplibregl from "/vendor/maplibre-gl.mjs";

const libraryStatus = document.querySelector("#status");
const capabilityList = document.querySelector("#capability-list");
const capabilityMatrix = document.querySelector("#capability-matrix");
const message = document.querySelector("#map-message");
const coverageBanner = document.querySelector("#coverage-banner");
const credit = document.querySelector("#credit");
const explorerSection = document.querySelector(".explorer");

const drawerToggle = document.querySelector("#drawer-toggle");
const drawerToggleLabel = document.querySelector("#drawer-toggle-label");
const drawerReopen = document.querySelector("#drawer-reopen");
const themeToggle = document.querySelector("#theme-toggle");
const themeLabel = document.querySelector("#theme-label");
const tabButtons = Array.from(document.querySelectorAll('[role="tab"]'));
const tabPanels = Array.from(document.querySelectorAll('[role="tabpanel"]'));
const notesBadge = document.querySelector("#notes-badge");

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
const routeSwap = document.querySelector("#route-swap");
const routeClear = document.querySelector("#route-clear");
const routeStatus = document.querySelector("#route-status");
const routeSummary = document.querySelector("#route-summary");
const routeMetrics = document.querySelector("#route-metrics");
const routeProfileNote = document.querySelector("#route-profile-note");
const routeCoverageWarning = document.querySelector("#route-coverage-warning");
const routeManeuvers = document.querySelector("#route-maneuvers");
const routeDisclaimer = document.querySelector("#route-disclaimer");

const advisoriesStatus = document.querySelector("#advisories-status");
const advisoriesCount = document.querySelector("#advisories-count");
const advisoryList = document.querySelector("#advisory-list");

const waypointForm = document.querySelector("#waypoint-form");
const waypointName = document.querySelector("#waypoint-name");
const waypointCoords = document.querySelector("#waypoint-coords");
const waypointNotes = document.querySelector("#waypoint-notes");
const waypointPickMap = document.querySelector("#waypoint-pick-map");
const waypointStatus = document.querySelector("#waypoint-status");
const waypointsCount = document.querySelector("#waypoints-count");
const waypointList = document.querySelector("#waypoint-list");

const gpxFile = document.querySelector("#gpx-file");
const gpxStatus = document.querySelector("#gpx-status");
const gpxFocus = document.querySelector("#gpx-focus");
const gpxClear = document.querySelector("#gpx-clear");
const trackSaveBox = document.querySelector("#track-save-box");
const trackSaveName = document.querySelector("#track-save-name");
const trackSaveBtn = document.querySelector("#track-save-btn");
const trackStoreStatus = document.querySelector("#track-store-status");
const savedTrackList = document.querySelector("#saved-track-list");

const documentsStatus = document.querySelector("#documents-status");
const documentsCount = document.querySelector("#documents-count");
const documentList = document.querySelector("#document-list");

const locate = document.querySelector("#locate");
const locationStatus = document.querySelector("#location-status");
const locationClear = document.querySelector("#location-clear");
const fieldCoverage = document.querySelector("#field-coverage");

const discoveryHostname = document.querySelector("#discovery-hostname");
const discoveryMdnsBadge = document.querySelector("#discovery-mdns-badge");
const discoveryNote = document.querySelector("#discovery-note");
const discoveryPrimaryUrl = document.querySelector("#discovery-primary-url");
const copyRigUrl = document.querySelector("#copy-rig-url");
const discoveryLanList = document.querySelector("#discovery-lan-list");
const discoveryFallback = document.querySelector("#discovery-fallback");
const packDownloadBanner = document.querySelector("#pack-download-banner");
const packDownloadLink = document.querySelector("#pack-download-link");
const collectionsStatus = document.querySelector("#collections-status");
const collectionList = document.querySelector("#collection-list");

const MAP_PALETTES = {
  day: {
    ground: "#ebe8d5",
    earth: "#ebe8d5",
    landuse: "#dce5c9",
    landcover: "#d4e2bc",
    water: "#88b4c7",
    buildings: "#cfba9d",
    transportation: "#926343",
    roads: "#926343",
    boundaries: "#7a7e70",
    pois: "#416450",
    fallbackFill: "#d9dfca",
    fallbackLine: "#785e4a",
    fallbackCircle: "#416450",
  },
  night: {
    ground: "#121a17",
    earth: "#151f1b",
    landuse: "#192620",
    landcover: "#1b2922",
    water: "#183340",
    buildings: "#25342d",
    transportation: "#a5804c",
    roads: "#a5804c",
    boundaries: "#52685b",
    pois: "#73af8f",
    fallbackFill: "#1a2621",
    fallbackLine: "#8d7149",
    fallbackCircle: "#73af8f",
  },
};

let currentTheme = "day";
let activeTab = "layers";
let drawerCollapsed = false;

let map;
let selected;
let activeBasemapItem;
let activeBasemapLayers = [];
let activeBasemapToggle;
let activeBasemapOpacity = 1;
let selectionVersion = 0;

const overlays = [];
const rasterLayers = [];
const overlayColors = {
  "land-management": "#b57c1e",
  mvum: "#b44931",
};
const fallbackOverlayColors = ["#26704e", "#6252a8", "#27638d", "#8d5b27"];

let gpx;
let rawGPXXml = "";
let position;
let selectedPlace;
let activeRoute;
let routeWaypoints = { start: undefined, end: undefined };
let savedWaypoints = [];
let savedTracks = [];
let savedDocuments = [];
let savedAdvisories = [];
let sessionWaypointsFallback = false;

let pickMode = "";
let archiveBounds;
let archiveRawBounds;
let fileVersion = 0;
let locationVersion = 0;
let searchVersion = 0;
let routeVersion = 0;

/* Theme & Drawer Controls */
function readStoredTheme() {
  try {
    return localStorage.getItem("talus-theme") === "night" ? "night" : "day";
  } catch {
    return "day";
  }
}

function writeStoredTheme(mode) {
  try {
    localStorage.setItem("talus-theme", mode);
  } catch {}
}

function colorForVectorLayer(name, kind, themeMode = currentTheme) {
  const palette = MAP_PALETTES[themeMode] ?? MAP_PALETTES.day;
  if (Object.hasOwn(palette, name) && !["ground", "fallbackFill", "fallbackLine", "fallbackCircle"].includes(name)) {
    return palette[name];
  }
  if (kind === "fill") return palette.fallbackFill;
  if (kind === "line") return palette.fallbackLine;
  return palette.fallbackCircle;
}

function applyThemeToMap() {
  if (!map || !map.getStyle()) return;
  const palette = MAP_PALETTES[currentTheme] ?? MAP_PALETTES.day;
  if (map.getLayer("ground")) {
    map.setPaintProperty("ground", "background-color", palette.ground);
  }
  for (const { id, name, kind } of activeBasemapLayers) {
    if (!map.getLayer(id)) continue;
    if (kind === "raster") continue;
    map.setPaintProperty(id, `${kind}-color`, colorForVectorLayer(name, kind, currentTheme));
  }
}

function setTheme(mode) {
  currentTheme = mode === "night" ? "night" : "day";
  document.documentElement.dataset.theme = currentTheme;
  const isNight = currentTheme === "night";
  themeToggle.setAttribute("aria-pressed", String(isNight));
  themeLabel.textContent = isNight ? "Night cabin" : "Daylight";
  writeStoredTheme(currentTheme);
  applyThemeToMap();
}

setTheme(readStoredTheme());

themeToggle.addEventListener("click", () => {
  setTheme(currentTheme === "night" ? "day" : "night");
});

function setDrawerCollapsed(collapsed) {
  drawerCollapsed = Boolean(collapsed);
  document.body.dataset.drawerCollapsed = String(drawerCollapsed);
  drawerToggle.setAttribute("aria-expanded", String(!drawerCollapsed));
  drawerToggleLabel.textContent = drawerCollapsed ? "Show panel" : "Hide panel";
  drawerReopen.hidden = !drawerCollapsed;
  requestAnimationFrame(() => map?.resize());
}

drawerToggle.addEventListener("click", () => setDrawerCollapsed(!drawerCollapsed));
drawerReopen.addEventListener("click", () => setDrawerCollapsed(false));

function selectTab(nextTab, { focus = false } = {}) {
  activeTab = nextTab;
  for (const btn of tabButtons) {
    const selectedTab = btn.dataset.tab === nextTab;
    btn.setAttribute("aria-selected", String(selectedTab));
    btn.tabIndex = selectedTab ? 0 : -1;
    if (selectedTab && focus) btn.focus();
  }
  for (const panel of tabPanels) {
    panel.hidden = panel.dataset.tabPanel !== nextTab;
  }
  if (drawerCollapsed) setDrawerCollapsed(false);
  if (nextTab === "notes") {
    loadUserStore();
  } else if (nextTab === "rig") {
    loadRigStatus();
  }
}

for (const btn of tabButtons) {
  btn.addEventListener("click", () => selectTab(btn.dataset.tab));
  btn.addEventListener("keydown", event => {
    const idx = tabButtons.indexOf(btn);
    if (idx < 0) return;
    let targetIdx = -1;
    if (event.key === "ArrowRight") targetIdx = (idx + 1) % tabButtons.length;
    else if (event.key === "ArrowLeft") targetIdx = (idx - 1 + tabButtons.length) % tabButtons.length;
    else if (event.key === "Home") targetIdx = 0;
    else if (event.key === "End") targetIdx = tabButtons.length - 1;
    if (targetIdx >= 0) {
      event.preventDefault();
      selectTab(tabButtons[targetIdx].dataset.tab, { focus: true });
    }
  });
}

document.addEventListener("keydown", event => {
  if (event.key === "[" && !event.metaKey && !event.ctrlKey && !event.altKey) {
    const tag = document.activeElement?.tagName;
    if (tag !== "INPUT" && tag !== "TEXTAREA" && tag !== "SELECT") {
      event.preventDefault();
      setDrawerCollapsed(!drawerCollapsed);
    }
  }
});

/* Utility Formatters */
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
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 KB";
  if (bytes < 100_000) return `${Math.max(1, Math.round(bytes / 1000))} KB`;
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

/* GPX Parsing */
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

/* MapLibre Field Sources & Layers */
const fieldSources = {
  "field-route": { type: "geojson", data: featureCollection() },
  "field-route-stops": { type: "geojson", data: featureCollection() },
  "field-gpx": { type: "geojson", data: featureCollection() },
  "field-waypoints": { type: "geojson", data: featureCollection() },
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
  { id: "waypoint-point", source: "field-waypoints", type: "circle", paint: {
    "circle-radius": 7, "circle-color": "#d68d18", "circle-stroke-width": 2.5, "circle-stroke-color": "#fffdf5",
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

  const wpFeatures = savedWaypoints
    .filter(wp => Number.isFinite(wp.lon) && Number.isFinite(wp.lat))
    .map(wp => feature("Point", [wp.lon, wp.lat], {
      id: wp.id,
      name: wp.name,
      notes: wp.notes || "",
      coords: `${wp.lon.toFixed(4)}, ${wp.lat.toFixed(4)}`,
    }));
  map?.getSource("field-waypoints")?.setData(featureCollection(wpFeatures));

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

function applyLoadedGPX(xml, displayName) {
  gpx = parseGPX(xml);
  rawGPXXml = xml;
  gpxFocus.hidden = false;
  gpxClear.hidden = false;
  trackSaveBox.hidden = false;
  trackSaveName.value = displayName.replace(/\.gpx$/i, "");
  showFieldStatus(gpxStatus, displayName);
  syncFieldSources();
  focusGPX();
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
    applyLoadedGPX(xml, file.name);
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
  rawGPXXml = "";
  gpxFocus.hidden = true;
  gpxClear.hidden = true;
  trackSaveBox.hidden = true;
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

/* Vector, Raster & Overlay Map Styles */
function splitVectorLayers(metadata, visible = true, opacity = 1) {
  const underlay = [];
  const overlay = [];
  const metaList = [];
  const names = new Set((metadata.vector_layers ?? []).map(layer => layer.id));
  const paletteOrder = ["earth", "landuse", "landcover", "water", "buildings", "transportation", "roads", "boundaries", "pois"];
  const geometry = [
    ["fill", "Polygon"],
    ["line", "LineString"],
    ["circle", "Point"],
  ];
  const ordered = [...paletteOrder.filter(name => names.has(name)),
    ...[...names].filter(name => !paletteOrder.includes(name))];
  const visibility = visible ? "visible" : "none";
  for (const [kind, shape] of geometry) {
    for (const name of ordered) {
      if (typeof name !== "string") continue;
      const id = `${name}-${kind}`;
      const layer = {
        id,
        type: kind,
        source: "archive",
        "source-layer": name,
        layout: { visibility },
        filter: ["==", ["geometry-type"], shape],
        paint: {
          [`${kind}-color`]: colorForVectorLayer(name, kind, currentTheme),
          [`${kind}-opacity`]: opacity,
          ...(kind === "circle" ? { "circle-radius": 2 } : {}),
        },
      };
      metaList.push({ id, name, kind });
      if (kind === "fill" && name !== "buildings") underlay.push(layer);
      else overlay.push(layer);
    }
  }
  return { underlay, overlay, metaList };
}

function rasterAttachmentStyle() {
  const sources = {};
  const imageryLayers = [];
  const terrainLayers = [];
  for (const entryObj of rasterLayers) {
    const { item, checkbox } = entryObj;
    const sourceID = "raster-" + item.id;
    const archiveURL = new URL(`/archives/${item.id}`, location.href).href;
    sources[sourceID] = { type: "raster", url: "pmtiles://" + archiveURL };
    const isTerrain = item.role === "terrain";
    const layer = {
      id: sourceID + "-layer",
      type: "raster",
      source: sourceID,
      layout: { visibility: checkbox.checked ? "visible" : "none" },
      paint: { "raster-opacity": entryObj.opacity },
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
  for (const [index, entryObj] of overlays.entries()) {
    const { item, checkbox, color, opacity } = entryObj;
    const source = "overlay-" + item.id;
    const stroke = color ?? overlayColorFor(item, index);
    sources[source] = { type: "geojson", data: "/archives/" + item.id };
    const layout = { visibility: checkbox.checked ? "visible" : "none" };
    const isMVUM = item.role === "mvum";
    const scale = opacity ?? 1;
    for (const [type, geometry, paint] of [
      ["fill", "Polygon", { "fill-color": stroke, "fill-opacity": 0.16 * scale }],
      ["line", "LineString", {
        "line-color": stroke,
        "line-opacity": scale,
        "line-width": isMVUM ? 3 : 2,
        ...(isMVUM ? { "line-dasharray": [2.2, 1.1] } : {}),
      }],
      ["circle", "Point", { "circle-color": stroke, "circle-opacity": scale, "circle-radius": 4 }],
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

function createOpacityControl(initialPercent, roleAttr, onChange) {
  const row = document.createElement("div");
  row.className = "opacity-row";
  const label = document.createElement("span");
  label.textContent = "Opacity";
  const slider = document.createElement("input");
  slider.type = "range";
  slider.min = "0";
  slider.max = "100";
  slider.step = "5";
  slider.value = String(initialPercent);
  slider.ariaLabel = "Layer opacity";
  if (roleAttr) slider.dataset.opacityRole = roleAttr;
  const readout = document.createElement("span");
  readout.className = "opacity-value";
  readout.textContent = `${initialPercent}%`;
  slider.addEventListener("input", () => {
    const pct = Number(slider.value);
    readout.textContent = `${pct}%`;
    onChange(pct / 100);
  });
  row.append(label, slider, readout);
  return row;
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

  const defaultPct = item.role === "terrain" ? 42 : 88;
  const entryObj = { item, checkbox, opacity: defaultPct / 100 };
  row.append(createOpacityControl(defaultPct, item.role || "raster", nextOpacity => {
    entryObj.opacity = nextOpacity;
    const layerID = "raster-" + item.id + "-layer";
    if (map?.getLayer(layerID)) {
      map.setPaintProperty(layerID, "raster-opacity", nextOpacity);
    }
  }));
  appendLayerDetails(row, item);

  document.querySelector("#raster-list").append(row);
  document.querySelector("#raster-section").hidden = false;
  rasterLayers.push(entryObj);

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

  const entryObj = { item, checkbox, color: colorValue, opacity: 1 };
  row.append(createOpacityControl(100, item.role || "overlay", nextOpacity => {
    entryObj.opacity = nextOpacity;
    const fillLayer = `overlay-${item.id}-fill`;
    const lineLayer = `overlay-${item.id}-line`;
    const circleLayer = `overlay-${item.id}-circle`;
    if (map?.getLayer(fillLayer)) map.setPaintProperty(fillLayer, "fill-opacity", 0.16 * nextOpacity);
    if (map?.getLayer(lineLayer)) map.setPaintProperty(lineLayer, "line-opacity", nextOpacity);
    if (map?.getLayer(circleLayer)) map.setPaintProperty(circleLayer, "circle-opacity", nextOpacity);
  }));
  appendLayerDetails(row, item);

  document.querySelector("#overlay-list").append(row);
  document.querySelector("#overlays").hidden = false;
  overlays.push(entryObj);
  checkbox.addEventListener("change", () => {
    for (const type of ["fill", "line", "circle"]) {
      const layer = "overlay-" + item.id + "-" + type;
      if (map?.getLayer(layer)) {
        map.setLayoutProperty(layer, "visibility", checkbox.checked ? "visible" : "none");
      }
    }
  });
}

/* Map Picking & Feature Inspection */
function setPickMode(nextMode) {
  pickMode = pickMode === nextMode ? "" : nextMode;
  explorerSection.dataset.picking = pickMode ? "true" : "false";
  routePickStart.dataset.picking = pickMode === "start" ? "true" : "false";
  routePickEnd.dataset.picking = pickMode === "end" ? "true" : "false";
  waypointPickMap.dataset.picking = pickMode === "waypoint" ? "true" : "false";
  if (pickMode === "start" || pickMode === "end") {
    showFieldStatus(routeStatus, `Click the map to choose the route ${pickMode === "start" ? "start" : "destination"}…`);
    if (!map) openEmptyMap();
  } else if (pickMode === "waypoint") {
    showFieldStatus(waypointStatus, "Click the map to set waypoint coordinates…");
    if (!map) openEmptyMap();
  }
}

featureClose.addEventListener("click", () => {
  featureCard.hidden = true;
});

function showFeatureDetails(title, entries) {
  featureTitle.textContent = title;
  featureProps.replaceChildren();
  for (const [term, value] of entries) {
    if (!value) continue;
    const dt = document.createElement("dt");
    dt.textContent = term;
    const dd = document.createElement("dd");
    dd.textContent = String(value);
    featureProps.append(dt, dd);
  }
  featureCard.hidden = featureProps.children.length === 0;
}

function inspectClickedFeature(view, point) {
  if (view.getLayer("waypoint-point")) {
    const wpHits = view.queryRenderedFeatures(point, { layers: ["waypoint-point"] });
    if (wpHits.length) {
      const p = wpHits[0].properties ?? {};
      showFeatureDetails(p.name || "Waypoint", [
        ["Coordinates", p.coords],
        ["Notes", p.notes || "Saved waypoint"],
      ]);
      return;
    }
  }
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
  const props = hits[0].properties ?? {};
  const title = props.name || props.mvum_symbol_name || props.ADMIN_UNIT_NAME || props.adm_manage || props.adm_code || "Overlay feature";
  showFeatureDetails(title, [
    ["Route ID", props.id || props.ID || props.field_id],
    ["Designation", props.mvum_symbol_name],
    ["Season", props.highclearancevehicle_datesopen || props.passengervehicle_datesopen || props.seasonal || props.SEASONAL],
    ["Maintenance", props.operationalmaintlevel],
    ["District", props.districtname || props.forestname],
    ["Manager", props.adm_manage || props.ADMIN_UNIT_NAME || props.LAND_MNGR || props.adm_code],
  ]);
}

function mountMap(sources, underlayLayers, overlayVectorLayers, options = {}) {
  const overlay = overlayStyle();
  const rasters = window.pmtiles ? rasterAttachmentStyle() : { sources: {}, imageryLayers: [], terrainLayers: [] };
  const palette = MAP_PALETTES[currentTheme] ?? MAP_PALETTES.day;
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
        { id: "ground", type: "background", paint: { "background-color": palette.ground } },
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
        showFieldStatus(routeStatus, "");
      } else if (pickMode === "end") {
        routeEnd.value = formatted;
        routeWaypoints.end = coords;
        showFieldStatus(routeStatus, "");
      } else if (pickMode === "waypoint") {
        waypointCoords.value = formatted;
        showFieldStatus(waypointStatus, "");
      }
      setPickMode("");
      syncFieldSources();
      return;
    }
    inspectClickedFeature(view, event.point);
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
    activeBasemapLayers = [];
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
    let metaList = [];
    if (vector) {
      const split = splitVectorLayers(await archive.getMetadata(), visible, activeBasemapOpacity);
      underlay = split.underlay;
      vectorTop = split.overlay;
      metaList = split.metaList;
      if (underlay.length + vectorTop.length === 0) throw new Error("This vector archive has no layer metadata.");
    } else {
      underlay = [{
        id: "imagery",
        type: "raster",
        source: "archive",
        layout: { visibility: visible ? "visible" : "none" },
        paint: { "raster-opacity": activeBasemapOpacity },
      }];
      metaList = [{ id: "imagery", name: "imagery", kind: "raster" }];
    }
    if (selectionVersion !== version) return;

    activeBasemapLayers = metaList;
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

/* Capabilities & Rig Panel */
function renderCapabilities(caps) {
  capabilityList.replaceChildren();
  capabilityMatrix.replaceChildren();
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
    const state = info.state || "unconfigured";
    const stateSuffix = state === "ready" ? "ready" : (state === "unavailable" ? "offline" : "off");

    // Top instrument bar pill
    const pill = document.createElement("li");
    pill.className = "cap-pill";
    pill.dataset.capability = key;
    pill.dataset.state = state;
    if (info.detail) pill.title = info.detail;

    const dot = document.createElement("span");
    dot.className = "cap-dot";
    dot.setAttribute("aria-hidden", "true");
    const text = `${label}: ${stateSuffix}`;
    if (key === "tripPack" && info.available && info.url) {
      const link = document.createElement("a");
      link.href = info.url;
      link.textContent = text;
      pill.append(dot, link);
    } else {
      const span = document.createElement("span");
      span.textContent = text;
      pill.append(dot, span);
      pill.addEventListener("click", () => selectTab("rig"));
    }
    capabilityList.append(pill);

    // Rig tab health matrix cell
    const cell = document.createElement("li");
    cell.className = "matrix-cell";
    cell.dataset.capabilityCell = key;
    cell.dataset.state = state;
    const cellTop = document.createElement("div");
    cellTop.className = "matrix-cell-top";
    const cellName = document.createElement("span");
    cellName.textContent = label;
    const cellBadge = document.createElement("span");
    cellBadge.className = "role-badge";
    cellBadge.textContent = stateSuffix;
    cellTop.append(cellName, cellBadge);
    const cellDetail = document.createElement("span");
    cellDetail.className = "matrix-detail";
    cellDetail.textContent = info.detail || stateSuffix;
    cell.append(cellTop, cellDetail);
    capabilityMatrix.append(cell);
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

function renderDiscovery(info) {
  if (!info) return;
  discoveryHostname.textContent = info.hostname || "talus.local";
  const statusMap = {
    advertising: "mDNS active",
    degraded: "mDNS degraded",
    disabled: info.loopbackOnly ? "Loopback only" : "mDNS disabled",
  };
  discoveryMdnsBadge.textContent = statusMap[info.mdnsStatus] ?? (info.mdnsStatus || "Local");
  discoveryNote.textContent = info.mdnsNote || `Listening on ${info.listenAddress || location.host}`;
  const primary = info.manualConnection?.primaryUrl || location.origin;
  discoveryPrimaryUrl.textContent = primary;

  discoveryLanList.replaceChildren();
  for (const lanUrl of info.lanUrls ?? []) {
    if (lanUrl === primary) continue;
    const li = document.createElement("li");
    li.textContent = `LAN: ${lanUrl}`;
    discoveryLanList.append(li);
  }

  if (info.manualConnection?.hotspotFallbackHint) {
    discoveryFallback.textContent = info.manualConnection.hotspotFallbackHint;
    discoveryFallback.hidden = false;
  } else {
    discoveryFallback.hidden = true;
  }

  if (info.manualConnection?.packManifestUrl) {
    packDownloadLink.href = info.manualConnection.packManifestUrl;
    packDownloadBanner.hidden = false;
  } else {
    packDownloadBanner.hidden = true;
  }
}

copyRigUrl.addEventListener("click", async () => {
  const urlText = discoveryPrimaryUrl.textContent?.trim();
  if (!urlText || urlText === "—") return;
  try {
    await navigator.clipboard?.writeText(urlText);
    copyRigUrl.textContent = "Copied";
    setTimeout(() => { copyRigUrl.textContent = "Copy URL"; }, 1600);
  } catch {
    copyRigUrl.textContent = "Select URL";
  }
});

function renderCollections(payload) {
  collectionList.replaceChildren();
  const items = payload?.collections ?? [];
  if (!items.length) {
    collectionsStatus.textContent = "Individual library archives active — no staged collection bundles found.";
    return;
  }
  collectionsStatus.textContent = payload.active
    ? `Active collection: ${payload.active.title} (${payload.active.version})`
    : `${items.length} staged/installed collection(s)`;

  for (const col of items) {
    const li = document.createElement("li");
    li.className = "record-card";
    li.dataset.collectionState = col.state;
    const top = document.createElement("div");
    top.className = "card-top";
    const title = document.createElement("strong");
    title.textContent = `${col.title || col.id} · ${col.version}`;
    const stateBadge = document.createElement("span");
    stateBadge.className = "role-badge";
    stateBadge.textContent = col.state;
    top.append(title, stateBadge);

    const meta = document.createElement("p");
    meta.className = "meta-line";
    meta.textContent = [
      col.vintage ? `Vintage: ${col.vintage}` : "",
      formatBytes(col.installedBytes || col.totalBytes),
      col.usableLayers?.length ? `Layers: ${col.usableLayers.join(", ")}` : "",
    ].filter(Boolean).join(" · ");
    li.append(top, meta);

    if (col.missingDependencies?.length) {
      const warn = document.createElement("p");
      warn.className = "warning-banner";
      warn.textContent = col.missingDependencies.map(dep => `${dep.name}: ${dep.reason}`).join(" · ");
      li.append(warn);
    }
    collectionList.append(li);
  }
}

async function loadRigStatus() {
  const [capRes, discRes, colRes] = await Promise.all([
    fetch("/api/capabilities").then(r => r.ok ? r.json() : null).catch(() => null),
    fetch("/api/discovery").then(r => r.ok ? r.json() : null).catch(() => null),
    fetch("/api/collections").then(r => r.ok ? r.json() : null).catch(() => null),
  ]);
  if (capRes) renderCapabilities(capRes);
  if (discRes) renderDiscovery(discRes);
  if (colRes) renderCollections(colRes);
}

/* Field Notes: Advisories, Waypoints, Saved Tracks & Manuals */
function updateNotesTabBadge() {
  const expiredCount = savedAdvisories.filter(isAdvisoryExpired).length;
  const totalNotes = savedAdvisories.length + savedWaypoints.length + savedTracks.length + savedDocuments.length;
  if (totalNotes === 0) {
    notesBadge.hidden = true;
    notesBadge.dataset.alert = "false";
    return;
  }
  notesBadge.textContent = String(totalNotes);
  notesBadge.dataset.alert = expiredCount > 0 ? "true" : "false";
  notesBadge.hidden = false;
}

function isAdvisoryExpired(adv) {
  if (adv?.expired === true) return true;
  if (adv?.expiresAt) {
    const ts = Date.parse(adv.expiresAt);
    if (Number.isFinite(ts) && ts < Date.now()) return true;
  }
  return false;
}

function renderAdvisories(items, available = true) {
  savedAdvisories = Array.isArray(items) ? items : [];
  advisoryList.replaceChildren();
  if (!available) {
    advisoriesCount.hidden = true;
    advisoriesStatus.textContent = "Appliance advisory store is not enabled on this server.";
    updateNotesTabBadge();
    return;
  }
  advisoriesCount.textContent = String(savedAdvisories.length);
  advisoriesCount.hidden = savedAdvisories.length === 0;
  advisoriesStatus.textContent = savedAdvisories.length
    ? `${savedAdvisories.length} recorded field advisor${savedAdvisories.length === 1 ? "y" : "ies"}.`
    : "No field advisories recorded on this rig.";

  for (const adv of savedAdvisories) {
    const expired = isAdvisoryExpired(adv);
    const li = document.createElement("li");
    li.className = "record-card advisory-item";
    li.dataset.expired = String(expired);

    const top = document.createElement("div");
    top.className = "card-top";
    const title = document.createElement("strong");
    title.textContent = adv.title || "Field advisory";
    const badge = document.createElement("span");
    badge.className = "advisory-badge";
    badge.dataset.expired = String(expired);
    badge.textContent = expired ? "EXPIRED" : "ACTIVE";
    top.append(title, badge);

    const body = document.createElement("p");
    body.className = "advisory-body";
    body.textContent = adv.body || "";

    const meta = document.createElement("div");
    meta.className = "record-meta";
    const metaParts = [adv.source];
    if (adv.expiresAt) metaParts.push(`${expired ? "Expired" : "Expires"}: ${adv.expiresAt.slice(0, 10)}`);
    meta.textContent = metaParts.filter(Boolean).join(" · ");

    li.append(top, body, meta);
    if (expired) {
      const staleNote = document.createElement("p");
      staleNote.className = "access-note";
      staleNote.textContent = "Stale advisory — expiration date has passed. Verify current road and weather conditions in the field.";
      li.append(staleNote);
    }
    advisoryList.append(li);
  }
  updateNotesTabBadge();
}

function renderWaypoints() {
  waypointList.replaceChildren();
  waypointsCount.textContent = String(savedWaypoints.length);
  waypointsCount.hidden = savedWaypoints.length === 0;
  for (const wp of savedWaypoints) {
    const li = document.createElement("li");
    li.className = "record-card waypoint-item";
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "record-primary-btn waypoint-fly";
    btn.textContent = wp.name;
    btn.addEventListener("click", () => {
      fieldMap(view => {
        view.jumpTo({ center: [wp.lon, wp.lat], zoom: Math.max(view.getZoom(), 13.4) });
      });
    });

    if (wp.notes) {
      const note = document.createElement("p");
      note.className = "meta-line";
      note.textContent = wp.notes;
      li.append(btn, note);
    } else {
      li.append(btn);
    }

    const metaRow = document.createElement("div");
    metaRow.className = "record-meta";
    const coordSpan = document.createElement("span");
    coordSpan.textContent = `${wp.lon.toFixed(4)}, ${wp.lat.toFixed(4)}`;

    const actions = document.createElement("div");
    actions.className = "hit-actions";
    const routeBtn = document.createElement("button");
    routeBtn.type = "button";
    routeBtn.textContent = "Route to";
    routeBtn.addEventListener("click", () => {
      routeWaypoints.end = [wp.lon, wp.lat];
      routeEnd.value = `${wp.lon.toFixed(5)}, ${wp.lat.toFixed(5)}`;
      syncFieldSources();
      selectTab("navigate");
    });

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "waypoint-delete";
    delBtn.textContent = "Delete";
    delBtn.addEventListener("click", () => deleteWaypoint(wp.id));

    actions.append(routeBtn, delBtn);
    metaRow.append(coordSpan, actions);
    li.append(metaRow);
    waypointList.append(li);
  }
  syncFieldSources();
  updateNotesTabBadge();
}

function renderSavedTracks() {
  savedTrackList.replaceChildren();
  for (const trk of savedTracks) {
    const li = document.createElement("li");
    li.className = "record-card track-item";
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "record-primary-btn track-load-btn";
    btn.textContent = trk.name;
    btn.addEventListener("click", () => {
      try {
        applyLoadedGPX(trk.gpx, trk.name);
      } catch (err) {
        showFieldStatus(trackStoreStatus, err.message, true);
      }
    });

    const metaRow = document.createElement("div");
    metaRow.className = "record-meta";
    const info = document.createElement("span");
    info.textContent = `${trk.points ?? 0} pts${Array.isArray(trk.bounds) ? " · " + formatBounds(trk.bounds) : ""}`;

    const actions = document.createElement("div");
    actions.className = "hit-actions";
    const loadBtn = document.createElement("button");
    loadBtn.type = "button";
    loadBtn.textContent = "Display";
    loadBtn.addEventListener("click", () => btn.click());

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "track-delete-btn";
    delBtn.textContent = "Delete";
    delBtn.addEventListener("click", () => deleteSavedTrack(trk.id));

    actions.append(loadBtn, delBtn);
    metaRow.append(info, actions);
    li.append(btn, metaRow);
    savedTrackList.append(li);
  }
  updateNotesTabBadge();
}

function renderDocuments(docs, available = true) {
  savedDocuments = Array.isArray(docs) ? docs : [];
  documentList.replaceChildren();
  if (!available) {
    documentsCount.hidden = true;
    documentsStatus.textContent = "Appliance document library is not enabled on this server.";
    updateNotesTabBadge();
    return;
  }
  documentsCount.textContent = String(savedDocuments.length);
  documentsCount.hidden = savedDocuments.length === 0;
  documentsStatus.textContent = savedDocuments.length
    ? `${savedDocuments.length} offline manual${savedDocuments.length === 1 ? "" : "s"} available.`
    : "No offline manuals or PDFs uploaded yet.";

  for (const doc of savedDocuments) {
    const li = document.createElement("li");
    li.className = "record-card document-item";
    const top = document.createElement("div");
    top.className = "card-top";
    const title = document.createElement("strong");
    title.textContent = doc.title || doc.filename || "Manual";
    const extBadge = document.createElement("span");
    extBadge.className = "role-badge";
    const ext = (doc.filename?.split(".").pop() || doc.contentType?.split("/").pop() || "DOC").toUpperCase();
    extBadge.textContent = ext.slice(0, 6);
    top.append(title, extBadge);

    const metaRow = document.createElement("div");
    metaRow.className = "record-meta";
    const sizeSpan = document.createElement("span");
    sizeSpan.textContent = [doc.filename, formatBytes(doc.bytes)].filter(Boolean).join(" · ");
    const dlLink = document.createElement("a");
    dlLink.className = "manual-download";
    dlLink.href = `/api/user/documents/${encodeURIComponent(doc.id)}/download`;
    dlLink.textContent = "Open / download";
    metaRow.append(sizeSpan, dlLink);

    li.append(top, metaRow);
    documentList.append(li);
  }
  updateNotesTabBadge();
}

async function loadUserStore() {
  const fetchJSONOrStatus = async url => {
    try {
      const res = await fetch(url);
      if (!res.ok) return { ok: false, status: res.status };
      return { ok: true, status: res.status, data: await res.json() };
    } catch {
      return { ok: false, status: 0 };
    }
  };

  const [wpRes, trkRes, docRes, advRes] = await Promise.all([
    fetchJSONOrStatus("/api/user/waypoints"),
    fetchJSONOrStatus("/api/user/tracks"),
    fetchJSONOrStatus("/api/user/documents"),
    fetchJSONOrStatus("/api/user/advisories"),
  ]);

  if (wpRes.ok) {
    sessionWaypointsFallback = false;
    savedWaypoints = wpRes.data?.waypoints ?? [];
    renderWaypoints();
  } else {
    sessionWaypointsFallback = true;
    renderWaypoints();
  }

  if (trkRes.ok) {
    savedTracks = trkRes.data?.tracks ?? [];
    renderSavedTracks();
  }

  renderDocuments(docRes.data?.documents ?? [], docRes.ok);
  renderAdvisories(advRes.data?.advisories ?? [], advRes.ok);
}

window.refreshFieldNotes = loadUserStore;

waypointPickMap.addEventListener("click", () => setPickMode("waypoint"));

async function createWaypointRecord({ name, lon, lat, notes }) {
  try {
    const res = await fetch("/api/user/waypoints", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, lat, lon, notes }),
    });
    if (res.ok) {
      showFieldStatus(waypointStatus, `Saved “${name}” to rig.`);
      await loadUserStore();
      return true;
    }
    if (res.status === 404 || res.status === 503) {
      sessionWaypointsFallback = true;
      savedWaypoints.unshift({
        id: `session-${Date.now()}`,
        name,
        lat,
        lon,
        notes,
        createdAt: new Date().toISOString(),
      });
      renderWaypoints();
      showFieldStatus(waypointStatus, `Saved “${name}” in browser session (appliance store offline).`);
      return true;
    }
    const detail = await readProblemDetail(res, "Could not save waypoint.");
    showFieldStatus(waypointStatus, detail, true);
    return false;
  } catch (err) {
    showFieldStatus(waypointStatus, err.message || "Could not save waypoint.", true);
    return false;
  }
}

async function deleteWaypoint(id) {
  if (sessionWaypointsFallback || String(id).startsWith("session-")) {
    savedWaypoints = savedWaypoints.filter(wp => wp.id !== id);
    renderWaypoints();
    return;
  }
  const res = await fetch(`/api/user/waypoints/${encodeURIComponent(id)}`, { method: "DELETE" });
  if (res.ok) await loadUserStore();
}

waypointForm.addEventListener("submit", async event => {
  event.preventDefault();
  const name = waypointName.value.trim();
  if (!name) {
    showFieldStatus(waypointStatus, "Enter a waypoint name.", true);
    return;
  }
  let coords;
  try {
    coords = parseCoordinatePair(waypointCoords.value, "Waypoint");
  } catch (error) {
    showFieldStatus(waypointStatus, error.message, true);
    return;
  }
  const ok = await createWaypointRecord({
    name,
    lon: coords[0],
    lat: coords[1],
    notes: waypointNotes.value.trim(),
  });
  if (ok) {
    waypointName.value = "";
    waypointCoords.value = "";
    waypointNotes.value = "";
  }
});

trackSaveBtn.addEventListener("click", async () => {
  if (!rawGPXXml) return;
  const name = trackSaveName.value.trim() || "Saved GPX track";
  trackSaveBtn.disabled = true;
  try {
    const res = await fetch("/api/user/tracks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, gpx: rawGPXXml }),
    });
    if (res.ok) {
      showFieldStatus(trackStoreStatus, `Saved “${name}” to rig.`);
      await loadUserStore();
    } else {
      const detail = await readProblemDetail(res, "Appliance track store is unavailable.");
      showFieldStatus(trackStoreStatus, detail, true);
    }
  } catch (err) {
    showFieldStatus(trackStoreStatus, err.message || "Could not save GPX track.", true);
  } finally {
    trackSaveBtn.disabled = false;
  }
});

async function deleteSavedTrack(id) {
  const res = await fetch(`/api/user/tracks/${encodeURIComponent(id)}`, { method: "DELETE" });
  if (res.ok) await loadUserStore();
}

/* Search & Routing */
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
      const pinBtn = document.createElement("button");
      pinBtn.type = "button";
      pinBtn.textContent = "+ Pin";
      pinBtn.addEventListener("click", () => {
        createWaypointRecord({
          name: match.name,
          lon: match.longitude,
          lat: match.latitude,
          notes: match.category || "Search pin",
        });
      });
      actions.append(setStart, setEnd, pinBtn);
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

routeSwap.addEventListener("click", () => {
  const prevStart = routeStart.value;
  routeStart.value = routeEnd.value;
  routeEnd.value = prevStart;
  routeWaypoints = { start: routeWaypoints.end, end: routeWaypoints.start };
  syncFieldSources();
});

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

/* Initial Appliance Boot */
async function loadLibrary() {
  const [libraryResponse, capResult, discResult, colResult] = await Promise.all([
    fetch("/api/library"),
    fetch("/api/capabilities").then(r => r.ok ? r.json() : null).catch(() => null),
    fetch("/api/discovery").then(r => r.ok ? r.json() : null).catch(() => null),
    fetch("/api/collections").then(r => r.ok ? r.json() : null).catch(() => null),
  ]);
  if (!libraryResponse.ok) throw new Error("Library unavailable");
  const data = await libraryResponse.json();
  if (capResult) renderCapabilities(capResult);
  if (discResult) renderDiscovery(discResult);
  if (colResult) renderCollections(colResult);

  // Load persistent user notes in background without blocking map boot.
  loadUserStore();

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
      for (const { id } of activeBasemapLayers) {
        if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", vis);
      }
      updateAttributionCredit();
    });

    top.append(button, visLabel);
    li.append(top);
    li.append(createOpacityControl(100, "basemap", nextOpacity => {
      activeBasemapOpacity = nextOpacity;
      if (selected !== button || !map) return;
      for (const { id, kind } of activeBasemapLayers) {
        if (!map.getLayer(id)) continue;
        map.setPaintProperty(id, `${kind}-opacity`, nextOpacity);
      }
    }));
    appendLayerDetails(li, item);
    list.append(li);
  }
  list.querySelector("button")?.click();
}

loadLibrary().catch(error => { libraryStatus.textContent = error.message; });
