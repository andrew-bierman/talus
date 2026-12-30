import { Check, Compass, Droplets, Fuel, MapPin, Mountain, Pencil, Search, Tent, TriangleAlert, X } from "lucide-react";
import { memo, useMemo, useRef, useState, type FormEvent } from "react";
import type { Waypoint, WaypointCategory, WaypointPatch } from "@/lib/api";
import { categoryColor, categoryLabel, normalizeWaypointCategory, WAYPOINT_CATEGORIES } from "@/lib/waypointMeta";
import { handleRadioGroupKeyDown } from "@/lib/a11y";
import { ConfirmDelete, HIDE_WHILE_CONFIRMING, type DeleteOutcome } from "@/components/ui/ConfirmDelete";
import { cx } from "@/components/ui/primitives";
import {
  filterWaypoints,
  waypointCategoryCounts,
  waypointCategoryFilterLabel,
  waypointFilterActive,
  waypointFilterSummary,
  type WaypointCategoryFilter,
} from "./waypointFilter";

export function WaypointCategoryIcon({ category, size = 12.5 }: { category: WaypointCategory | ""; size?: number }) {
  switch (category) {
    case "camp":
      return <Tent size={size} />;
    case "trailhead":
      return <Compass size={size} />;
    case "water":
      return <Droplets size={size} />;
    case "hazard":
      return <TriangleAlert size={size} />;
    case "fuel":
      return <Fuel size={size} />;
    case "pass":
      return <Mountain size={size} />;
    default:
      return <MapPin size={size} />;
  }
}

export const WaypointCategoryPicker = memo(function WaypointCategoryPicker({
  value,
  onChange,
  idPrefix = "waypoint-cat",
}: {
  value: WaypointCategory | "";
  onChange(next: WaypointCategory | ""): void;
  idPrefix?: string;
}) {
  return (
    <div role="radiogroup" aria-label="Waypoint category" onKeyDown={handleRadioGroupKeyDown} className="flex flex-wrap items-center gap-1">
      <button
        type="button"
        role="radio"
        aria-checked={value === ""}
        tabIndex={value === "" ? 0 : -1}
        data-waypoint-category=""
        onClick={() => onChange("")}
        className={cx(
          "inline-flex h-6 items-center gap-1 rounded-full px-2 text-[11px] font-medium transition-colors",
          value === "" ? "bg-seg-active font-semibold text-fg shadow-2xs" : "bg-panel-2 text-fg-3 hover:text-fg",
        )}
      >
        Pin
      </button>
      {WAYPOINT_CATEGORIES.map(item => {
        const active = value === item.id;
        return (
          <button
            key={item.id}
            id={`${idPrefix}-${item.id}`}
            type="button"
            role="radio"
            aria-checked={active}
            tabIndex={active ? 0 : -1}
            data-waypoint-category={item.id}
            onClick={() => onChange(item.id)}
            className={cx(
              "inline-flex h-6 items-center gap-1 rounded-full px-2 text-[11px] font-medium transition-colors",
              active ? "bg-seg-active font-semibold text-fg shadow-2xs" : "bg-panel-2 text-fg-2 hover:text-fg",
            )}
          >
            <span style={{ color: item.color }} className="inline-flex shrink-0">
              <WaypointCategoryIcon category={item.id} size={11.5} />
            </span>
            <span>{item.label}</span>
          </button>
        );
      })}
    </div>
  );
});

export const WaypointForm = memo(function WaypointForm({
  hidden,
  pickedCoordsText,
  picking,
  category,
  onCategoryChange,
  onPick,
  onSubmit,
  onCancel,
}: {
  hidden: boolean;
  pickedCoordsText: string;
  picking: boolean;
  category: WaypointCategory | "";
  onCategoryChange(next: WaypointCategory | ""): void;
  onPick(): void;
  onSubmit(event: FormEvent<HTMLFormElement>): void;
  onCancel(): void;
}) {
  return (
    <form
      id="waypoint-form"
      hidden={hidden}
      onSubmit={onSubmit}
      noValidate
      className="inset-group mb-2.5 flex flex-col gap-2 p-3"
    >
      <input
        id="waypoint-name"
        name="name"
        className="field-input"
        placeholder="Name, e.g. Camp or trailhead"
        maxLength={120}
        autoComplete="off"
        aria-label="Waypoint name"
      />
      <WaypointCategoryPicker value={category} onChange={onCategoryChange} />
      <div className="flex gap-1.5">
        <input
          id="waypoint-coords"
          key={pickedCoordsText}
          name="coords"
          defaultValue={pickedCoordsText}
          className="field-input num"
          placeholder="lon, lat"
          autoComplete="off"
          aria-label="Waypoint longitude, latitude"
        />
        <button
          id="waypoint-pick-map"
          type="button"
          data-picking={String(picking)}
          aria-pressed={picking}
          className={cx("btn btn-icon shrink-0", picking && "btn-primary")}
          onClick={onPick}
          aria-label="Pick waypoint on map"
          title="Pick on map"
        >
          <MapPin size={14} />
        </button>
      </div>
      <input
        id="waypoint-notes"
        name="notes"
        className="field-input"
        placeholder="Note: clearance, water, signal…"
        maxLength={280}
        autoComplete="off"
        aria-label="Waypoint note"
      />
      <div className="flex items-center justify-end gap-1.5">
        <button type="button" className="btn btn-sm btn-subtle" onClick={onCancel}>Cancel</button>
        <button id="waypoint-submit" type="submit" className="btn btn-sm btn-primary">Save Pin</button>
      </div>
    </form>
  );
});

export const WaypointListBody = memo(function WaypointListBody({
  waypoints,
  filterQuery,
  filterCategory,
  onFilterQuery,
  onFilterCategory,
  onClearFilter,
  onFly,
  onRouteTo,
  onUpdate,
  onDelete,
}: {
  waypoints: Waypoint[] | null;
  filterQuery: string;
  filterCategory: WaypointCategoryFilter;
  onFilterQuery(next: string): void;
  onFilterCategory(next: WaypointCategoryFilter): void;
  onClearFilter(): void;
  onFly(waypoint: Waypoint): void;
  onRouteTo(waypoint: Waypoint): void;
  onUpdate?(waypoint: Waypoint, patch: WaypointPatch): Promise<boolean>;
  onDelete(waypoint: Waypoint): Promise<DeleteOutcome>;
}) {
  const visibleWaypoints = useMemo(
    () => (waypoints ? filterWaypoints(waypoints, filterQuery, filterCategory) : null),
    [waypoints, filterQuery, filterCategory],
  );
  const categoryCounts = useMemo(() => waypointCategoryCounts(waypoints ?? []), [waypoints]);

  const categoryOptions = useMemo<{ value: WaypointCategoryFilter; count: number }[]>(
    () => [
      { value: "all", count: categoryCounts.all },
      ...WAYPOINT_CATEGORIES.map(item => ({ value: item.id, count: categoryCounts[item.id] })),
      { value: "uncategorized", count: categoryCounts.uncategorized },
    ],
    [categoryCounts],
  );

  if (waypoints === null) {
    return <p className="m-0 px-1 text-[12.5px] text-fg-3">The waypoint store is not enabled on this rig.</p>;
  }
  if (waypoints.length === 0) {
    return <p className="m-0 px-1 text-[12.5px] text-fg-3">No saved pins yet. Tap + New to record a location.</p>;
  }

  const showControls = waypoints.length > 1;
  const filterActive = waypointFilterActive(filterQuery, filterCategory);
  const shown = visibleWaypoints?.length ?? 0;

  return (
    <>
      {showControls && (
        <div className="mb-2 flex flex-col gap-2">
          {waypoints.length > 3 && (
            <div className="relative">
              <Search size={13.5} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-fg-3" />
              <input
                id="waypoint-filter"
                type="search"
                value={filterQuery}
                onChange={event => onFilterQuery(event.currentTarget.value)}
                placeholder="Filter waypoints…"
                aria-label="Filter waypoints"
                className="field-input rounded-full pl-8 pr-7 text-[12.5px]"
              />
              {filterQuery && (
                <button
                  type="button"
                  aria-label="Clear waypoint search"
                  onClick={() => onFilterQuery("")}
                  className="absolute right-1 top-1/2 -translate-y-1/2 rounded-full p-1.5 text-fg-3 hover:text-fg"
                >
                  <X size={12.5} />
                </button>
              )}
            </div>
          )}
          <div id="waypoint-category-filter" role="group" aria-label="Filter waypoints by category" className="flex flex-wrap items-center gap-1">
            {categoryOptions.map(option => {
              const active = filterCategory === option.value;
              return (
                <button
                  key={option.value}
                  id={`waypoint-filter-${option.value}`}
                  type="button"
                  aria-pressed={active}
                  data-waypoint-filter-category={option.value}
                  onClick={() => onFilterCategory(active && option.value !== "all" ? "all" : option.value)}
                  className={cx(
                    "inline-flex h-6 items-center gap-1 rounded-full px-2 text-[11px] font-medium transition-colors",
                    active ? "bg-seg-active font-semibold text-fg shadow-2xs" : "bg-panel-2 text-fg-3 hover:text-fg",
                  )}
                >
                  {option.value !== "all" && (
                    <span style={{ color: categoryColor(option.value === "uncategorized" ? "" : option.value) }} className="inline-flex shrink-0">
                      <WaypointCategoryIcon category={option.value === "uncategorized" ? "" : option.value} size={11} />
                    </span>
                  )}
                  <span>{waypointCategoryFilterLabel(option.value)}</span>
                  <span className="num text-[10px] opacity-70">{option.count}</span>
                </button>
              );
            })}
          </div>
          <div className="flex items-center justify-between gap-2 px-1">
            <p id="waypoint-filter-summary" role="status" className="num m-0 text-[11px] text-fg-3">
              {waypointFilterSummary(waypoints.length, shown)} · {filterActive ? "map filtered" : "map synced"}
            </p>
            {filterActive && (
              <button id="waypoint-clear-filter" type="button" className="btn btn-sm btn-ghost h-6 px-2 text-[10.5px]" onClick={onClearFilter}>
                Clear filter
              </button>
            )}
          </div>
        </div>
      )}

      {visibleWaypoints && visibleWaypoints.length === 0 ? (
        <div className="flex items-center justify-between gap-2 px-1">
          <p className="m-0 text-[12.5px] text-fg-3">No waypoints match the current filter.</p>
          <button type="button" className="btn btn-sm btn-ghost h-6 shrink-0 px-2 text-[11px]" onClick={onClearFilter}>
            Clear filter
          </button>
        </div>
      ) : (
        <ul id="waypoint-list" className="inset-group m-0 flex list-none flex-col divide-y divide-line p-0">
          {(visibleWaypoints ?? []).map(waypoint => (
            <WaypointRow
              key={waypoint.id}
              waypoint={waypoint}
              onFly={onFly}
              onRouteTo={onRouteTo}
              onUpdate={onUpdate}
              onDelete={onDelete}
            />
          ))}
        </ul>
      )}
    </>
  );
});

const WaypointRow = memo(function WaypointRow({
  waypoint,
  onFly,
  onRouteTo,
  onUpdate,
  onDelete,
}: {
  waypoint: Waypoint;
  onFly(waypoint: Waypoint): void;
  onRouteTo(waypoint: Waypoint): void;
  onUpdate?(waypoint: Waypoint, patch: WaypointPatch): Promise<boolean>;
  onDelete(waypoint: Waypoint): Promise<DeleteOutcome>;
}) {
  const [editing, setEditing] = useState(false);
  const cat = normalizeWaypointCategory(waypoint.category);
  const color = categoryColor(cat);
  const catText = categoryLabel(cat);

  return (
    <li data-waypoint-category={cat} className="waypoint-item group/row flex flex-col gap-2 px-3.5 py-2.5">
      <div className="flex items-center gap-2.5">
        <span
          className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-white"
          style={{ background: color }}
          aria-hidden="true"
        >
          <WaypointCategoryIcon category={cat} size={12.5} />
        </span>
        <button type="button" className="waypoint-fly min-w-0 flex-1 text-left" onClick={() => onFly(waypoint)}>
          <span className="flex items-center gap-1.5">
            <span className="truncate text-[13.5px] font-medium tracking-[-0.01em] text-fg">{waypoint.name}</span>
            {catText && (
              <span className="shrink-0 rounded-full bg-panel-2 px-1.5 py-0.5 text-[10.5px] font-semibold text-fg-2">
                {catText}
              </span>
            )}
          </span>
          <span className="block truncate text-[11.5px] text-fg-3">
            <span className="num">{waypoint.lat.toFixed(4)}, {waypoint.lon.toFixed(4)}</span>
            {waypoint.notes && ` · ${waypoint.notes}`}
          </span>
        </button>
        {onUpdate && (
          <button
            type="button"
            className={cx("waypoint-edit btn btn-sm btn-subtle btn-icon text-fg-3 hover:text-fg", HIDE_WHILE_CONFIRMING)}
            aria-label={`Edit ${waypoint.name}`}
            aria-expanded={editing}
            onClick={() => setEditing(v => !v)}
          >
            <Pencil size={12.5} />
          </button>
        )}
        <button type="button" className={cx("btn btn-sm btn-ghost px-2.5", HIDE_WHILE_CONFIRMING)} onClick={() => onRouteTo(waypoint)}>Go</button>
        <ConfirmDelete kind="waypoint" id={waypoint.id} name={waypoint.name} onDelete={() => onDelete(waypoint)} />
      </div>

      {editing && onUpdate && (
        <WaypointInlineEditor
          waypoint={waypoint}
          onSave={async patch => {
            const ok = await onUpdate(waypoint, patch);
            if (ok) setEditing(false);
          }}
          onCancel={() => setEditing(false)}
        />
      )}
    </li>
  );
});

function WaypointInlineEditor({
  waypoint,
  onSave,
  onCancel,
}: {
  waypoint: Waypoint;
  onSave(patch: WaypointPatch): Promise<void>;
  onCancel(): void;
}) {
  // What the fields showed when editing began. Only a field changed since then is
  // saved, and a refresh of the list does not discard what has been typed.
  const [initial] = useState(() => ({ notes: waypoint.notes ?? "", category: normalizeWaypointCategory(waypoint.category) }));
  const [notes, setNotes] = useState(initial.notes);
  const [category, setCategory] = useState<WaypointCategory | "">(initial.category);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    try {
      const typed = notes.trim();
      await onSave({ ...(typed !== initial.notes ? { notes: typed } : {}), ...(category !== initial.category ? { category } : {}) });
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="waypoint-inline-editor flex flex-col gap-2 rounded-[10px] bg-panel-2 p-2.5">
      <WaypointCategoryPicker value={category} onChange={setCategory} idPrefix={`wp-edit-${waypoint.id}`} />
      <div className="flex items-center gap-1.5">
        <input
          value={notes}
          onChange={event => setNotes(event.currentTarget.value)}
          placeholder="Field note…"
          maxLength={280}
          aria-label={`Edit note for ${waypoint.name}`}
          className="field-input h-7 min-h-0 flex-1 py-0 text-[12px]"
        />
        <button type="submit" disabled={saving} className="waypoint-edit-save btn btn-sm btn-primary px-2.5" aria-label={`Save ${waypoint.name}`}>
          <Check size={12.5} /> Save
        </button>
        <button type="button" disabled={saving} onClick={onCancel} className="btn btn-sm btn-subtle px-2">
          Cancel
        </button>
      </div>
    </form>
  );
}
