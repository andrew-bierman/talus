import { ArrowLeft, HardDrive, MapPinned } from "lucide-react";
import type { Bounds, CatalogRegion, CollectionSummary, LibraryEntry } from "../lib/api";
import { formatBounds, formatBytes, roleLabel } from "../lib/geo";
import { Badge, CopyChip, cx, SectionHeader } from "./ui";

const ROLE_ORDER = ["basemap", "terrain", "imagery", "contours", "land-management", "mvum", "overlay", ""];

export function LibraryView({ entries, unavailable, collections, activeCollection, catalog, onPreview, onClose }: {
  entries: LibraryEntry[];
  unavailable: number;
  collections: CollectionSummary[] | null;
  activeCollection: CollectionSummary | undefined;
  catalog: CatalogRegion[] | null;
  onPreview(bounds: Bounds, title: string): void;
  onClose(): void;
}) {
  const installedBytes = entries.reduce((sum, entry) => sum + entry.bytes, 0);
  const byRole = new Map<string, { count: number; bytes: number }>();
  for (const entry of entries) {
    const role = entry.role || (entry.format === "geojson" ? "overlay" : "basemap");
    const bucket = byRole.get(role) ?? { count: 0, bytes: 0 };
    byRole.set(role, { count: bucket.count + 1, bytes: bucket.bytes + entry.bytes });
  }
  const sorted = [...entries].sort((a, b) => ROLE_ORDER.indexOf(a.role ?? "") - ROLE_ORDER.indexOf(b.role ?? ""));
  const installedRegions = catalog?.filter(region => region.installed).length ?? 0;

  return (
    <section id="view-library" aria-label="Library and catalog" className="absolute inset-0 z-30 overflow-y-auto bg-bg">
      <div className="mx-auto flex max-w-[1240px] flex-col gap-8 px-5 py-6 sm:px-8 sm:py-8">
        <header className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="eyebrow m-0">Library</p>
            <h1 className="m-0 mt-1 text-[22px] font-semibold tracking-tight">Installed maps &amp; regional catalog</h1>
          </div>
          <button type="button" className="btn" onClick={onClose}><ArrowLeft size={14} /> Back to map</button>
        </header>

        <div id="storage-summary" className="rounded-xl border border-line bg-panel-solid p-4">
          <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
            <span className="flex items-center gap-2 text-[13px] font-semibold"><HardDrive size={15} className="text-fg-3" /> On this rig</span>
            <span className="num text-[13px] text-fg-2">
              <span id="status">{entries.length === 1 ? "1 archive" : `${entries.length} archives`}</span> · {formatBytes(installedBytes)}
              {unavailable > 0 && <span className="text-danger"> · {unavailable} unavailable</span>}
            </span>
          </div>
          <div className="flex h-2 overflow-hidden rounded-full bg-panel-2" aria-hidden="true">
            {[...byRole].map(([role, bucket], index) => (
              <span key={role} style={{ width: `${(bucket.bytes / Math.max(1, installedBytes)) * 100}%`, opacity: 1 - index * 0.11 }} className="bg-accent first:rounded-l-full last:rounded-r-full" />
            ))}
          </div>
          <div className="mt-2.5 flex flex-wrap gap-x-5 gap-y-1">
            {[...byRole].map(([role, bucket]) => (
              <span key={role} className="text-[12px] text-fg-2">
                {roleLabel(role)} <span className="num text-fg-3">{formatBytes(bucket.bytes)}</span>
              </span>
            ))}
          </div>
        </div>

        <div>
          <SectionHeader title="Installed archives" count={entries.length} />
          {entries.length === 0 ? (
            <p className="m-0 text-[13px] text-fg-2">Import a PMTiles archive to start exploring.</p>
          ) : (
            <ul id="archive-grid" className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(260px,1fr))] gap-3 p-0">
              {sorted.map(entry => (
                <li key={entry.id} className="flex flex-col gap-1.5 rounded-xl border border-line bg-panel-solid p-3.5">
                  <div className="flex items-start justify-between gap-2">
                    <strong className="text-[13.5px] font-semibold leading-tight">{entry.title}</strong>
                    <Badge>{roleLabel(entry.role, entry.format)}</Badge>
                  </div>
                  <p className="num m-0 text-[11.5px] text-fg-3">{formatBytes(entry.bytes)}{entry.maxZoom ? ` · z${entry.minZoom ?? 0}–${entry.maxZoom}` : ""}{entry.vintage ? ` · ${entry.vintage}` : ""}</p>
                  <p className="num m-0 text-[11.5px] text-fg-3">{formatBounds(entry.bounds)}</p>
                  <div className="mt-auto flex items-center justify-between gap-2 pt-1">
                    <span className="truncate text-[11.5px] text-fg-3">{entry.license}</span>
                    <button type="button" className="btn btn-sm btn-ghost" onClick={() => onPreview(entry.bounds, entry.title)}>
                      <MapPinned size={12} /> Coverage
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>

        {collections && collections.length > 0 && (
          <div>
            <SectionHeader title="Collections" count={collections.length} />
            <ul id="collection-list" className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(320px,1fr))] gap-3 p-0">
              {collections.map(collection => (
                <li key={collection.key} data-collection-state={collection.state} className="flex flex-col gap-1.5 rounded-xl border border-line bg-panel-solid p-3.5">
                  <div className="flex items-start justify-between gap-2">
                    <strong className="text-[13.5px] font-semibold">{collection.title || collection.id} <span className="num font-normal text-fg-3">{collection.version}</span></strong>
                    <Badge tone={collection.state === "active" ? "ok" : "neutral"}>{collection.state}</Badge>
                  </div>
                  <p className="num m-0 text-[11.5px] text-fg-3">
                    {formatBytes(collection.installedBytes || collection.totalBytes)}{collection.vintage ? ` · ${collection.vintage}` : ""}
                    {collection.key === activeCollection?.key ? " · serving" : ""}
                  </p>
                  {collection.usableLayers && collection.usableLayers.length > 0 && (
                    <p className="m-0 text-[11.5px] text-fg-2">{collection.usableLayers.map(layer => roleLabel(layer)).join(" · ")}</p>
                  )}
                  {collection.missingDependencies && collection.missingDependencies.length > 0 && (
                    <p className="m-0 text-[11.5px] text-warn">{collection.missingDependencies.map(dep => `${dep.name}: ${dep.reason}`).join(" · ")}</p>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}

        <div>
          <SectionHeader
            title="Western US backcountry catalog"
            count={catalog?.length}
            action={catalog && <span className="text-[12px] text-fg-3">{installedRegions} of {catalog.length} with full basemaps</span>}
          />
          {catalog === null ? (
            <p id="catalog-status" className="m-0 text-[13px] text-fg-2">The regional catalog is not enabled on this rig.</p>
          ) : (
            <ul id="catalog-list" className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(340px,1fr))] gap-3 p-0">
              {catalog.map(region => <RegionCard key={region.id} region={region} onPreview={onPreview} />)}
            </ul>
          )}
        </div>
      </div>
    </section>
  );
}

function RegionCard({ region, onPreview }: { region: CatalogRegion; onPreview(bounds: Bounds, title: string): void }) {
  const installedLayers = new Set(region.installedLayers ?? []);
  return (
    <li data-region-id={region.id} data-installed={String(region.installed)} className={cx("catalog-card flex min-w-0 flex-col gap-2.5 rounded-xl border bg-panel-solid p-4", region.installed ? "border-ok/50" : "border-line")}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <strong className="block text-[14.5px] font-semibold leading-tight">{region.name}</strong>
          <p className="m-0 mt-1 text-[12px] leading-snug text-fg-3">{region.subtitle}</p>
        </div>
        {region.installed ? <Badge tone="ok">Full basemap</Badge> : installedLayers.size > 0 ? <Badge tone="warn">Partial coverage</Badge> : <Badge className="num">~{formatBytes(region.estimatedBytes)}</Badge>}
      </div>
      <p className="num m-0 text-[11.5px] text-fg-3">{formatBounds(region.bounds)}{installedLayers.size > 0 ? ` · est. ${formatBytes(region.estimatedBytes)}` : ""}</p>
      {region.datasets && region.datasets.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {region.datasets.map(dataset => {
            const ready = dataset.installed;
            const partial = !ready && installedLayers.has(dataset.role);
            return (
              <span
                key={dataset.role}
                data-ready={String(ready)}
                title={`${dataset.title} · ${formatBytes(dataset.estimatedBytes)} · ${dataset.license}${partial ? " · Partial coverage" : ""}`}
                className={cx("dataset-chip rounded-md border px-1.5 py-[1px] text-[11px]", ready ? "border-ok/40 bg-ok/10 text-fg" : "border-line text-fg-3")}
              >
                {roleLabel(dataset.role)}{partial ? " (partial)" : ""}
              </span>
            );
          })}
        </div>
      )}
      {region.recipeCommand && <CopyChip text={region.recipeCommand} className="recipe-chip" label={`Copy prep command for ${region.name}`} />}
      <div className="mt-auto flex justify-end">
        <button type="button" className="catalog-preview-btn btn btn-sm" onClick={() => onPreview(region.bounds, region.name)}>
          <MapPinned size={12} /> Preview coverage
        </button>
      </div>
    </li>
  );
}
