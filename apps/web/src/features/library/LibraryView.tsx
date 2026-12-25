import { ChevronRight } from "lucide-react";
import { useMemo, useRef, useState, type FormEvent, type RefObject } from "react";
import type { Bounds, CatalogRegion, CollectionSummary, LibraryEntry } from "@/lib/api";
import { roleLabel } from "@/lib/geo";
import { groupArchivesByRegion } from "./CoverageMiniMap";
import { OfflineRegionCatalogSection } from "./LibraryCatalogSections";
import {
  CollectionsSection,
  InstalledArchivesSection,
  RigStorageAndFilterBar,
  type CatalogFilter,
} from "./LibraryInstalledSections";
import { useLibraryOperator } from "./useLibraryOperator";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cx, Message, StatusDot } from "@/components/ui/primitives";
import { useReturnFocus } from "@/lib/a11y";

function filterLibraryEntries(entries: LibraryEntry[], filter: CatalogFilter, normalizedQuery: string): LibraryEntry[] {
  if (filter === "available") return [];
  if (!normalizedQuery) return entries;
  return entries.filter(entry =>
    `${entry.title} ${entry.id} ${roleLabel(entry.role, entry.format)} ${entry.license}`.toLowerCase().includes(normalizedQuery),
  );
}

function filterCatalogRegions(catalog: CatalogRegion[] | null, filter: CatalogFilter, normalizedQuery: string): CatalogRegion[] | null {
  if (!catalog) return null;
  return catalog.filter(region => {
    if (filter === "installed" && !region.installed) return false;
    if (filter === "available" && region.installed) return false;
    if (!normalizedQuery) return true;
    const dsText = (region.datasets ?? []).map(ds => `${ds.role} ${roleLabel(ds.role)} ${ds.title}`).join(" ");
    return `${region.name} ${region.subtitle} ${region.id} ${dsText}`.toLowerCase().includes(normalizedQuery);
  });
}

// Inset grouped Library & Offline Region Catalog with responsive 2-column tablet/desktop grid.
export function LibraryView({
  connectionError = "",
  entries,
  unavailable,
  collections,
  activeCollection,
  catalog,
  drawnBounds,
  onStartBBoxDraw,
  onPreview,
  onAcquired,
  onClose,
}: {
  connectionError?: string;
  entries: LibraryEntry[];
  unavailable: number;
  collections: CollectionSummary[] | null;
  activeCollection: CollectionSummary | undefined;
  catalog: CatalogRegion[] | null;
  drawnBounds?: Bounds | null;
  onStartBBoxDraw?(): void;
  onPreview(bounds: Bounds, title: string): void;
  onAcquired(): void;
  onClose(): void;
}) {
  const op = useLibraryOperator(onAcquired);
  const viewRef = useRef<HTMLElement>(null);
  useReturnFocus(viewRef);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<CatalogFilter>("all");
  const normalizedQuery = query.trim().toLowerCase();

  const filteredEntries = useMemo(
    () => filterLibraryEntries(entries, filter, normalizedQuery),
    [entries, filter, normalizedQuery],
  );
  const archiveGroups = useMemo(() => groupArchivesByRegion(filteredEntries, catalog), [filteredEntries, catalog]);
  const filteredCatalog = useMemo(
    () => filterCatalogRegions(catalog, filter, normalizedQuery),
    [catalog, filter, normalizedQuery],
  );

  const showInstalled = filter !== "available";
  const showCollections = Boolean(showInstalled && collections && collections.length > 0);

  return (
    <section ref={viewRef} id="view-library" aria-label="Library and catalog" className="absolute inset-0 z-30 overflow-y-auto bg-bg">
      <div className="mx-auto flex max-w-[1080px] flex-col gap-6 px-4 pb-24 pt-6 sm:px-8 lg:gap-7 lg:pb-14 lg:pt-[76px]">
        <LibraryHeader
          token={op.token}
          tokenOpen={op.tokenOpen}
          onTokenOpenChange={op.changeTokenOpen}
          tokenDraft={op.tokenDraft}
          onTokenDraftChange={op.setTokenDraft}
          tokenHint={op.tokenHint}
          tokenInputRef={op.tokenInputRef}
          onSaveToken={op.saveToken}
          onClearToken={op.clearToken}
          onClose={onClose}
        />

        <Message id="library-connection-status" text={connectionError || op.jobsError} error />

        <RigStorageAndFilterBar
          entries={entries}
          unavailable={unavailable}
          storageStatus={op.storageStatus}
          query={query}
          onQueryChange={setQuery}
          filter={filter}
          onFilterChange={setFilter}
        />

        {showInstalled && (
          <InstalledArchivesSection
            totalEntriesCount={entries.length}
            filteredCount={filteredEntries.length}
            archiveGroups={archiveGroups}
            query={query}
            normalizedQuery={normalizedQuery}
            confirmArchiveSHA={op.confirmArchiveSHA}
            deletingArchiveSHA={op.deletingArchiveSHA}
            onStartConfirmDelete={sha => {
              op.setConfirmArchiveSHA(sha);
              op.setStorageStatus({ text: "", error: false });
            }}
            onCancelConfirmDelete={() => op.setConfirmArchiveSHA(null)}
            onExecuteDelete={sha => void op.executeDeleteArchive(sha)}
            onPreview={onPreview}
          />
        )}

        {showCollections && collections && (
          <CollectionsSection collections={collections} activeCollection={activeCollection} />
        )}

        <OfflineRegionCatalogSection
          catalog={catalog}
          filteredCatalog={filteredCatalog}
          drawnBounds={drawnBounds}
          op={op}
          onStartBBoxDraw={onStartBBoxDraw}
          onPreview={onPreview}
        />
      </div>
    </section>
  );
}

function LibraryHeader({
  token,
  tokenOpen,
  onTokenOpenChange,
  tokenDraft,
  onTokenDraftChange,
  tokenHint,
  tokenInputRef,
  onSaveToken,
  onClearToken,
  onClose,
}: {
  token: string;
  tokenOpen: boolean;
  onTokenOpenChange(open: boolean): void;
  tokenDraft: string;
  onTokenDraftChange(next: string): void;
  tokenHint: { text: string; error: boolean };
  tokenInputRef: RefObject<HTMLInputElement | null>;
  onSaveToken(event: FormEvent<HTMLFormElement>): void;
  onClearToken(): void;
  onClose(): void;
}) {
  return (
    <header className="relative flex items-start justify-between gap-3">
      <div className="min-w-0 flex-1">
        <h1 className="display-title">Library</h1>
        <p className="m-0 mt-1 text-[13.5px] text-fg-3">Regional vector maps, terrain rasters, and public-land overlays installed on this rig.</p>
      </div>
      <div className="flex shrink-0 items-center gap-2 pt-0.5">
        <Popover open={tokenOpen} onOpenChange={onTokenOpenChange}>
          <PopoverTrigger asChild>
            <Button
              id="operator-token-toggle"
              variant="secondary"
              size="sm"
              className={cx(tokenOpen && "bg-accent-soft text-accent")}
            >
              <StatusDot state={token ? "ok" : "off"} />
              {token ? "Token Active" : "Operator Token"}
            </Button>
          </PopoverTrigger>
          <PopoverContent
            align="end"
            sideOffset={10}
            className="w-[min(344px,calc(100vw-32px))] p-4"
            onOpenAutoFocus={event => {
              event.preventDefault();
              tokenInputRef.current?.focus();
            }}
          >
            <form
              id="operator-token-panel"
              onSubmit={onSaveToken}
              noValidate
              className="flex flex-col gap-2.5"
            >
              <span className="text-[14px] font-semibold tracking-[-0.012em] text-fg">Operator Authorization</span>
              <p className="m-0 text-[12px] leading-snug text-fg-3">
                Matches <code className="num">TALUS_OPERATOR_TOKEN</code> on this rig. Kept in memory for this tab only.
              </p>
              <input
                id="operator-token-input"
                ref={tokenInputRef}
                name="token"
                type="password"
                value={tokenDraft}
                onChange={event => onTokenDraftChange(event.currentTarget.value)}
                placeholder="Bearer token"
                autoComplete="off"
                aria-label="Operator bearer token"
                className="field-input num"
              />
              <div className="flex items-center justify-end gap-1.5">
                {token && (
                  <Button
                    id="operator-token-clear"
                    variant="subtle"
                    size="sm"
                    className="mr-auto text-danger-fg"
                    onClick={onClearToken}
                  >
                    Clear
                  </Button>
                )}
                <Button variant="subtle" size="sm" onClick={() => onTokenOpenChange(false)}>Cancel</Button>
                <Button id="operator-token-save" type="submit" variant="primary" size="sm">Save</Button>
              </div>
              <Message id="operator-token-status" text={tokenHint.text} error={tokenHint.error} />
            </form>
          </PopoverContent>
        </Popover>
        <Button variant="secondary" size="sm" onClick={onClose} aria-label="Back to Map">
          <ChevronRight size={14} className="rotate-180" />
          <span>Map</span>
        </Button>
      </div>
    </header>
  );
}
