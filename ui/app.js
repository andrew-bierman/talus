const libraryStatus = document.querySelector("#status");
const message = document.querySelector("#map-message");
const credit = document.querySelector("#credit");
let map;
let selected;
let selectionVersion = 0;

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

    const view = new maplibregl.Map({
      container: "map",
      bounds: item.bounds,
      fitBoundsOptions: { padding: 28, maxZoom: header.maxZoom },
      attributionControl: false,
      style: {
        version: 8,
        sources: { archive: { type: vector ? "vector" : "raster", url: "pmtiles://" + archiveURL } },
        layers: [{ id: "ground", type: "background", paint: { "background-color": "#ebe8d5" } }, ...layers],
      },
    });
    map = view;
    map.addControl(new maplibregl.NavigationControl());
    map.once("load", () => {
      if (map !== view) return;
      showMessage("");
      credit.textContent = item.attribution;
      credit.href = item.source;
      credit.hidden = false;
    });
    map.on("error", event => {
      if (map === view) showMessage(event.error?.message ?? "Could not render the map.");
    });
  } catch (error) {
    if (selectionVersion === version) showMessage(error.message);
  }
}

async function loadLibrary() {
  const response = await fetch("/api/library");
  if (!response.ok) throw new Error("Library unavailable");
  const data = await response.json();
  const count = data.entries.length;
  libraryStatus.textContent = count === 1 ? "1 map archive" : `${count} map archives`;
  document.querySelector("#empty").hidden = data.entries.length > 0;
  const unavailable = document.querySelector("#unavailable");
  if (data.unavailable.length) {
    unavailable.hidden = false;
    unavailable.textContent = `${data.unavailable.length} archives unavailable. Run the library verification command.`;
  }
  for (const [name, href] of Object.entries(data.services ?? {})) {
    const li = document.createElement("li");
    const link = document.createElement("a");
    link.textContent = { KIWIX: "Offline knowledge", MARTIN: "Tile service", ROUTING: "Routing", SEARCH: "Geographic search", ATLAS: "Atlas" }[name];
    link.href = href;
    li.append(link);
    document.querySelector("#service-list").append(li);
    document.querySelector("#services").hidden = false;
  }
  if (data.entries.length === 0) return;
  if (!window.maplibregl || !window.pmtiles) showMessage("Local mapping assets are missing. Run npm run assets.");
  else maplibregl.addProtocol("pmtiles", new pmtiles.Protocol().tile);
  const list = document.querySelector("#archives");
  for (const item of data.entries) {
    const li = document.createElement("li");
    li.className = "card";
    const button = document.createElement("button");
    button.textContent = item.title;
    button.setAttribute("aria-pressed", "false");
    button.disabled = !window.maplibregl || !window.pmtiles;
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
