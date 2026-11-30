import * as maplibregl from "/vendor/maplibre-gl.mjs";

const libraryStatus = document.querySelector("#status");
const message = document.querySelector("#map-message");
const credit = document.querySelector("#credit");
let map;
let selected;
let selectionVersion = 0;
const overlays = [];
const overlayColors = ["#26704e", "#b44931", "#6252a8", "#27638d"];
const gpxFile = document.querySelector("#gpx-file");
const gpxStatus = document.querySelector("#gpx-status");
const gpxFocus = document.querySelector("#gpx-focus");
const gpxClear = document.querySelector("#gpx-clear");
const locate = document.querySelector("#locate");
const locationStatus = document.querySelector("#location-status");
const locationClear = document.querySelector("#location-clear");
const fieldCoverage = document.querySelector("#field-coverage");
let gpx;
let position;
let archiveBounds;
let fileVersion = 0;
let locationVersion = 0;

function showFieldStatus(element, value, error = false) {
  element.textContent = value;
  element.hidden = !value;
  element.dataset.error = error;
}

function featureCollection(features = []) {
  return { type: "FeatureCollection", features };
}

function feature(type, coordinates) {
  return { type: "Feature", geometry: { type, coordinates }, properties: {} };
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
  "field-gpx": { type: "geojson", data: featureCollection() },
  "field-location": { type: "geojson", data: featureCollection() },
};
const fieldLayers = [
  { id: "gpx-outline", source: "field-gpx", type: "line", paint: { "line-width": 7, "line-color": "#fffdf5" } },
  { id: "gpx-line", source: "field-gpx", type: "line", paint: { "line-width": 4, "line-color": "#792a70" } },
  { id: "gpx-point", source: "field-gpx", type: "circle", paint: {
    "circle-radius": 6, "circle-color": "#792a70", "circle-stroke-width": 2, "circle-stroke-color": "#fffdf5",
  } },
  { id: "location-point", source: "field-location", type: "circle", paint: {
    "circle-radius": 8, "circle-color": "#135ea8", "circle-stroke-width": 3, "circle-stroke-color": "#fffdf5",
  } },
];

function syncFieldSources() {
  map?.getSource("field-gpx")?.setData(gpx?.data ?? featureCollection());
  map?.getSource("field-location")?.setData(position ? featureCollection([feature("Point", position)]) : featureCollection());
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

function vectorLayers(metadata) {
  const layers = [];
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
  for (const type of geometry) {
    const [kind, shape, fallback] = type;
    for (const name of ordered) {
      if (typeof name !== "string") continue;
      layers.push({
        id: `${name}-${kind}`,
        type: kind,
        source: "archive",
        "source-layer": name,
        filter: ["==", ["geometry-type"], shape],
        paint: { [`${kind}-color`]: Object.hasOwn(palette, name) ? palette[name] : fallback,
          ...(kind === "circle" ? { "circle-radius": 2 } : {}) },
      });
    }
  }
  return layers;
}


function overlayStyle() {
  const sources = {};
  const layers = [];
  for (const [index, { item, checkbox }] of overlays.entries()) {
    const source = "overlay-" + item.id;
    const color = overlayColors[index % overlayColors.length];
    sources[source] = { type: "geojson", data: "/archives/" + item.id };
    const layout = { visibility: checkbox.checked ? "visible" : "none" };
    for (const [type, geometry, paint] of [
      ["fill", "Polygon", { "fill-color": color, "fill-opacity": 0.12 }],
      ["line", "LineString", { "line-color": color, "line-width": 2.5 }],
      ["circle", "Point", { "circle-color": color, "circle-radius": 4 }],
    ]) {
      layers.push({ id: source + "-" + type, source, type, layout, paint,
        filter: ["==", ["geometry-type"], geometry] });
    }
  }
  return { sources, layers };
}

function addOverlay(item) {
  const row = document.createElement("li");
  row.className = "card overlay";
  const label = document.createElement("label");
  const checkbox = document.createElement("input");
  checkbox.type = "checkbox";
  checkbox.checked = true;
  const color = document.createElement("span");
  color.className = "swatch";
  color.style.backgroundColor = overlayColors[overlays.length % overlayColors.length];
  color.setAttribute("aria-hidden", "true");
  label.append(checkbox, color, item.title);
  const credit = document.createElement("a");
  credit.href = item.source;
  credit.textContent = item.attribution;
  credit.title = item.license;
  row.append(label, credit);
  document.querySelector("#overlay-list").append(row);
  document.querySelector("#overlays").hidden = false;
  overlays.push({ item, checkbox });
  checkbox.addEventListener("change", () => {
    for (const type of ["fill", "line", "circle"]) {
      const layer = "overlay-" + item.id + "-" + type;
      if (map?.getLayer(layer)) map.setLayoutProperty(layer, "visibility", checkbox.checked ? "visible" : "none");
    }
  });
}

function mountMap(sources, layers, options = {}) {
  const overlay = overlayStyle();
  map?.remove();
  map = undefined;
  const view = new maplibregl.Map({
    container: "map",
    attributionControl: false,
    ...options,
    style: {
      version: 8,
      sources: { ...sources, ...overlay.sources, ...fieldSources },
      layers: [
        { id: "ground", type: "background", paint: { "background-color": "#ebe8d5" } },
        ...layers, ...overlay.layers, ...fieldLayers,
      ],
    },
  });
  map = view;
  view.addControl(new maplibregl.NavigationControl());
  view.once("style.load", () => {
    if (view !== map) return;
    for (const { checkbox } of overlays) checkbox.dispatchEvent(new Event("change"));
    syncFieldSources();
  });
  view.on("error", event => {
    if (view === map) showMessage(event.error?.message ?? "Could not render the map.");
  });
  return view;
}

function openEmptyMap() {
  try {
    archiveBounds = undefined;
    mountMap({}, []);
    if (!selected) showMessage("");
  } catch (error) {
    showMessage(error.message);
  }
}

async function openMap(item, button) {
  const version = ++selectionVersion;
  if (selected) selected.setAttribute("aria-pressed", "false");
  selected = button;
  button.setAttribute("aria-pressed", "true");
  map?.remove();
  map = undefined;
  credit.hidden = true;
  showMessage("Reading map archive…");
  const archiveURL = new URL(`/archives/${item.id}`, location.href).href;
  try {
    const archive = new pmtiles.PMTiles(archiveURL);
    const header = await archive.getHeader();
    const vector = header.tileType === pmtiles.TileType.Mvt;
    const raster = [pmtiles.TileType.Png, pmtiles.TileType.Jpeg, pmtiles.TileType.Webp, pmtiles.TileType.Avif].includes(header.tileType);
    if (!vector && !raster) throw new Error("This tile encoding has no preview.");
    const layers = vector ? vectorLayers(await archive.getMetadata()) :
      [{ id: "imagery", type: "raster", source: "archive" }];
    if (layers.length === 0) throw new Error("This vector archive has no layer metadata.");
    if (selectionVersion !== version) return;

    archiveBounds = new maplibregl.LngLatBounds(item.bounds);
    const view = mountMap({
      archive: { type: vector ? "vector" : "raster", url: "pmtiles://" + archiveURL },
    }, layers, {
      bounds: item.bounds,
      fitBoundsOptions: { padding: 28, maxZoom: header.maxZoom },
    });
    view.once("load", () => {
      if (map !== view) return;
      if (!view.getSource("archive")) return;
      showMessage("");
      credit.textContent = item.attribution;
      credit.href = item.source;
      credit.hidden = false;
    });
  } catch (error) {
    if (selectionVersion === version) showMessage(error.message);
  }
}

async function loadLibrary() {
  const response = await fetch("/api/library");
  if (!response.ok) throw new Error("Library unavailable");
  const data = await response.json();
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
  for (const [name, href] of Object.entries(data.services ?? {})) {
    const li = document.createElement("li");
    const link = document.createElement("a");
    link.textContent = { KIWIX: "Offline knowledge", MARTIN: "Tile service", ROUTING: "Routing", SEARCH: "Geographic search", ATLAS: "Atlas", PACK: "Trip pack manifest" }[name];
    link.href = href;
    li.append(link);
    document.querySelector("#service-list").append(li);
    document.querySelector("#services").hidden = false;
  }
  if (count === 0) return;
  if (!window.pmtiles) showMessage("Local mapping assets are missing. Run bun run assets.");
  else maplibregl.addProtocol("pmtiles", new pmtiles.Protocol().tile);
  const list = document.querySelector("#archives");
  for (const item of maps) {
    const li = document.createElement("li");
    li.className = "card";
    const button = document.createElement("button");
    button.textContent = item.title;
    button.setAttribute("aria-pressed", "false");
    button.disabled = !window.pmtiles;
    button.addEventListener("click", () => openMap(item, button));
    const details = document.createElement("p");
    details.textContent = `${new Intl.NumberFormat(undefined, { style: "unit", unit: "megabyte", maximumFractionDigits: 2 }).format(item.bytes / 1e6)} · ${item.license}`;
    const provenance = document.createElement("a");
    provenance.href = item.source;
    provenance.textContent = "Data source";
    li.append(button, details, provenance);
    list.append(li);
  }
  list.querySelector("button").click();
}

loadLibrary().catch(error => { libraryStatus.textContent = error.message; });
