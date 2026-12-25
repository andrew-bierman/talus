import { ChevronRight, Search, Trash, X } from "lucide-react";
import { useMemo, useState } from "react";
import type { Bounds, CollectionSummary, LibraryEntry } from "@/lib/api";
import { canonicalRole, conciseLayerTitle, formatBounds, formatBytes, roleLabel } from "@/lib/geo";
import { CoverageMiniMap, groupArchivesByRegion } from "./CoverageMiniMap";
import { Badge, cx, Message, SectionHeader, Segmented } from "@/components/ui/primitives";

type RegionArchiveGroup = ReturnType<typeof groupArchivesByRegion>[number];

export type CatalogFilter = "all" | "installed" | "available";

const STORAGE_ROLE_COLORS: Record<string, string> = {
  basemap: "#007aff",
  "land-management": "#34c759",
  terrain: "#ff9500",
  "elevation-dem": "#d97706",
  imagery: "#32ade6",
  contours: "#5856d6",
  mvum: "#ff3b30",
  overlay: "#af52de",
};

export function RigStorageAndFilterBar({
  entries,
  unavailable,
  storageStatus,
  query,
  onQueryChange,
  filter,
  onFilterChange,
}: {
  entries: LibraryEntry[];
  unavailable: number;
  storageStatus: { text: string; error: boolean };
  query: string;
  onQueryChange(next: string): void;
  filter: CatalogFilter;
  onFilterChange(next: CatalogFilter): void;
}) {
  const installedBytes = useMemo(() => entries.reduce((sum, entry) => sum + entry.bytes, 0), [entries]);
  const byRole = useMemo(() => {
    const map = new Map<string, { count: number; bytes: number }>();
    for (const entry of entries) {
      const role = canonicalRole(entry.role, entry.format, entry.title);
      const bucket = map.get(role) ?? { count: 0, bytes: 0 };
      map.set(role, { count: bucket.count + 1, bytes: bucket.bytes + entry.bytes });
    }
    return map;
  }, [entries]);

  return (
    <div className="flex flex-col gap-3.5">
      <div id="storage-summary" className="inset-group px-4 py-3.5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div className="flex flex-wrap items-baseline gap-x-2 text-[13.5px]">
            <span className="font-semibold tracking-[-0.01em] text-fg">Rig Storage</span>
            <span className="num text-[12.5px] text-fg-3">
              <span id="status">{entries.length === 1 ? "1 archive" : `${entries.length} archives`}</span> · {formatBytes(installedBytes)}
              {unavailable > 0 && <span className="text-danger-fg"> · {unavailable} unavailable</span>}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-fg-2">
            {[...byRole].map(([role, bucket]) => (
              <span key={role} className="inline-flex items-center gap-1.5">
                <i className="h-2 w-2 rounded-full" style={{ background: STORAGE_ROLE_COLORS[role] || "#007aff" }} />
                <span>{roleLabel(role)}</span>
                <span className="num text-fg-3">{formatBytes(bucket.bytes)}</span>
              </span>
            ))}
          </div>
        </div>
        {entries.length > 0 && (
          <div className="mt-2.5 flex h-2 gap-[1.5px] overflow-hidden rounded-full bg-panel-2" aria-hidden="true">
            {[...byRole].map(([role, bucket]) => (
              <span
                key={role}
                style={{
                  width: `${Math.max(1.5, (bucket.bytes / Math.max(1, installedBytes)) * 100)}%`,
                  background: STORAGE_ROLE_COLORS[role] || "#007aff",
                }}
              />
            ))}
          </div>
        )}
      </div>

      <Message id="storage-delete-status" text={storageStatus.text} error={storageStatus.error} className="px-1" />

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="relative min-w-[230px] flex-1 sm:max-w-[340px]">
          <Search size={14.5} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-fg-3" />
          <input
            id="library-search"
            type="search"
            value={query}
            onChange={event => onQueryChange(event.currentTarget.value)}
            placeholder="Search regions or layers…"
            aria-label="Filter regions or layers"
            className="h-9 w-full rounded-full bg-panel-solid pl-9 pr-8 text-[13px] text-fg shadow-[var(--grouped-shadow)] outline-none placeholder:text-fg-3 focus:ring-2 focus:ring-accent [&::-webkit-search-cancel-button]:hidden"
          />
          {query && (
            <button
              type="button"
              aria-label="Clear library filter"
              onClick={() => onQueryChange("")}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-full p-0.5 text-fg-3 hover:text-fg"
            >
              <X size={13.5} />
            </button>
          )}
        </div>
        <Segmented<CatalogFilter>
          id="library-filter"
          label="Filter by availability"
          value={filter}
          onChange={onFilterChange}
          options={[
            { value: "all", label: "All" },
            { value: "installed", label: "Installed" },
            { value: "available", label: "Available" },
          ]}
        />
      </div>
    </div>
  );
}

export function InstalledArchivesSection({
  totalEntriesCount,
  filteredCount,
  archiveGroups,
  query,
  normalizedQuery,
  confirmArchiveSHA,
  deletingArchiveSHA,
  onStartConfirmDelete,
  onCancelConfirmDelete,
  onExecuteDelete,
  onPreview,
}: {
  totalEntriesCount: number;
  filteredCount: number;
  archiveGroups: RegionArchiveGroup[];
  query: string;
  normalizedQuery: string;
  confirmArchiveSHA: string | null;
  deletingArchiveSHA: string | null;
  onStartConfirmDelete(sha: string): void;
  onCancelConfirmDelete(): void;
  onExecuteDelete(sha: string): void;
  onPreview(bounds: Bounds, title: string): void;
}) {
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const multiRegion = archiveGroups.length > 1;

  return (
    <div>
      <SectionHeader
        title="Installed on Rig"
        count={filteredCount}
        action={multiRegion ? (
          <span className="num text-[12px] text-fg-3">{archiveGroups.length} regions</span>
        ) : undefined}
      />
      {totalEntriesCount === 0 ? (
        <p className="m-0 px-1 text-[13.5px] text-fg-2">Import a PMTiles archive or acquire a catalog region below to start exploring.</p>
      ) : archiveGroups.length === 0 ? (
        <p className="m-0 px-1 text-[13px] text-fg-3">No installed archives match “{query}”.</p>
      ) : (
        <div id="archive-grid" className="flex flex-col gap-3">
          {archiveGroups.map((group, groupIndex) => {
            const defaultOpen = groupIndex === 0 || Boolean(normalizedQuery);
            const isOpen = collapsedGroups[group.id] !== undefined ? !collapsedGroups[group.id] : defaultOpen;
            return (
              <ArchiveGroupCard
                key={group.id}
                group={group}
                isOpen={isOpen}
                confirmArchiveSHA={confirmArchiveSHA}
                deletingArchiveSHA={deletingArchiveSHA}
                onToggle={() => setCollapsedGroups(cur => ({ ...cur, [group.id]: isOpen }))}
                onPreview={onPreview}
                onStartConfirmDelete={onStartConfirmDelete}
                onCancelConfirmDelete={onCancelConfirmDelete}
                onExecuteDelete={onExecuteDelete}
              />
            );
          })}
        </div>
      )}
    </div>
  );
}

function ArchiveGroupCard({
  group,
  isOpen,
  confirmArchiveSHA,
  deletingArchiveSHA,
  onToggle,
  onPreview,
  onStartConfirmDelete,
  onCancelConfirmDelete,
  onExecuteDelete,
}: {
  group: RegionArchiveGroup;
  isOpen: boolean;
  confirmArchiveSHA: string | null;
  deletingArchiveSHA: string | null;
  onToggle(): void;
  onPreview(bounds: Bounds, title: string): void;
  onStartConfirmDelete(sha: string): void;
  onCancelConfirmDelete(): void;
  onExecuteDelete(sha: string): void;
}) {
  const countLabel = group.entries.length === 1 ? "1 layer" : `${group.entries.length} layers`;
  return (
    <div data-region-group={group.id} className="inset-group">
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
        <button
          type="button"
          aria-expanded={isOpen}
          onClick={onToggle}
          className="group flex min-w-0 flex-1 items-center gap-3 text-left"
        >
          <ChevronRight
            size={15}
            className={cx("shrink-0 text-fg-3 transition-transform duration-150 ease-out group-hover:text-fg", isOpen && "rotate-90")}
          />
          <CoverageMiniMap bounds={group.bounds} installed compact label={group.title} className="hidden sm:block" />
          <div className="min-w-0">
            <div className="flex flex-wrap items-baseline gap-x-2">
              <strong className="truncate text-[14.5px] font-semibold tracking-[-0.015em] text-fg">{group.title}</strong>
              <span className="num text-[12px] text-fg-3">
                {countLabel} · {formatBytes(group.totalBytes)}
              </span>
            </div>
            <p className="num m-0 mt-0.5 truncate text-[11.5px] text-fg-3">{formatBounds(group.bounds)}</p>
          </div>
        </button>
        <button
          type="button"
          className="btn btn-sm shrink-0 text-accent"
          onClick={() => onPreview(group.bounds, group.title)}
        >
          Show on Map
        </button>
      </div>

      {isOpen && (
        <ul className="m-0 list-none divide-y divide-line border-t border-line p-0">
          {group.entries.map(entry => (
            <InstalledArchiveRow
              key={entry.id}
              entry={entry}
              groupTitle={group.title}
              confirming={confirmArchiveSHA === (entry.sha256 || entry.id)}
              deleting={deletingArchiveSHA === (entry.sha256 || entry.id)}
              onPreview={() => onPreview(entry.bounds, entry.title)}
              onStartConfirm={() => onStartConfirmDelete(entry.sha256 || entry.id)}
              onCancelConfirm={onCancelConfirmDelete}
              onConfirmDelete={() => onExecuteDelete(entry.sha256 || entry.id)}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

function InstalledArchiveRow({
  entry,
  groupTitle,
  confirming,
  deleting,
  onPreview,
  onStartConfirm,
  onCancelConfirm,
  onConfirmDelete,
}: {
  entry: LibraryEntry;
  groupTitle: string;
  confirming: boolean;
  deleting: boolean;
  onPreview(): void;
  onStartConfirm(): void;
  onCancelConfirm(): void;
  onConfirmDelete(): void;
}) {
  const layerTitle = conciseLayerTitle(entry, groupTitle);
  const rLabel = roleLabel(entry.role, entry.format, entry.title);
  const showRole = !layerTitle.toLowerCase().includes(rLabel.toLowerCase());
  const sha = entry.sha256 || entry.id;
  const metaParts = [
    formatBytes(entry.bytes),
    entry.maxZoom ? `z${entry.minZoom ?? 0}–${entry.maxZoom}` : "",
    entry.vintage || "",
    formatBounds(entry.bounds),
    entry.license || "",
  ].filter(Boolean);

  return (
    <li data-archive-sha={sha} className="flex flex-wrap items-center justify-between gap-3 py-2.5 pl-11 pr-4 max-sm:pl-4">
      <div className="min-w-0 flex-1" title={entry.title}>
        <div className="flex flex-wrap items-baseline gap-x-2">
          <strong className="truncate text-[13.5px] font-medium tracking-[-0.01em] text-fg">{layerTitle}</strong>
          {showRole && <span className="text-[12px] text-fg-2">{rLabel}</span>}
        </div>
        <p className="num m-0 mt-0.5 truncate text-[11.5px] text-fg-3">{metaParts.join(" · ")}</p>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        <button type="button" className="btn btn-sm btn-ghost shrink-0" onClick={onPreview}>
          Show Bounds
        </button>
        {confirming ? (
          <>
            <button
              type="button"
              data-confirm-delete-archive={sha}
              disabled={deleting}
              onClick={onConfirmDelete}
              className="archive-delete-confirm btn btn-sm bg-danger-badge px-2.5 text-[11.5px] font-semibold text-white hover:brightness-105"
            >
              {deleting ? "Deleting…" : "Confirm"}
            </button>
            <button
              type="button"
              disabled={deleting}
              onClick={onCancelConfirm}
              className="btn btn-sm btn-subtle px-2 text-[11.5px]"
            >
              Cancel
            </button>
          </>
        ) : (
          <button
            type="button"
            data-delete-archive={sha}
            aria-label={`Delete ${entry.title}`}
            title="Delete archive from rig storage"
            onClick={onStartConfirm}
            className="archive-delete-btn btn btn-sm btn-subtle btn-icon h-7 w-7 text-fg-3 hover:text-danger-fg"
          >
            <Trash size={13} />
          </button>
        )}
      </div>
    </li>
  );
}

export function CollectionsSection({
  collections,
  activeCollection,
}: {
  collections: CollectionSummary[];
  activeCollection: CollectionSummary | undefined;
}) {
  return (
    <div>
      <SectionHeader title="Collections" count={collections.length} />
      <ul
        id="collection-list"
        className={cx(
          "m-0 list-none p-0",
          collections.length > 1 ? "grid gap-3 md:grid-cols-2" : "inset-group divide-y divide-line",
        )}
      >
        {collections.map(collection => {
          const metaParts = [
            formatBytes(collection.installedBytes || collection.totalBytes),
            collection.vintage || "",
            collection.key === activeCollection?.key ? "serving" : "",
            ...(collection.usableLayers ?? []).map(layer => roleLabel(layer)),
          ].filter(Boolean);
          return (
            <li
              key={collection.key}
              data-collection-state={collection.state}
              className={cx(
                "flex flex-wrap items-center justify-between gap-3 px-4 py-3.5",
                collections.length > 1 && "inset-group",
              )}
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <strong className="truncate text-[14px] font-semibold tracking-[-0.012em] text-fg">
                    {collection.title || collection.id}{" "}
                    <span className="num font-normal text-fg-3">{collection.version}</span>
                  </strong>
                  <Badge tone={collection.state === "active" ? "ok" : "neutral"}>{collection.state}</Badge>
                </div>
                <p className="num m-0 mt-0.5 text-[11.5px] text-fg-3">{metaParts.join(" · ")}</p>
                {collection.missingDependencies && collection.missingDependencies.length > 0 && (
                  <p className="m-0 mt-0.5 text-[11.5px] text-warn-fg">
                    {collection.missingDependencies.map(dep => `${dep.name}: ${dep.reason}`).join(" · ")}
                  </p>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
