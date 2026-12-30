import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ConfirmDelete } from "./ConfirmDelete";
import { LoadBoundary } from "./LoadBoundary";
import {
  Badge,
  CloseButton,
  CopyChip,
  IconButton,
  InfoToggle,
  Message,
  SectionHeader,
  Segmented,
  StatusDot,
} from "./primitives";

describe("UI primitives and accessibility semantics", () => {
  test("renders Segmented radiogroup with roving tabIndex, aria-checked, and disabled state", () => {
    const html = renderToStaticMarkup(
      <Segmented
        id="units-seg"
        label="Measurement units"
        value="metric"
        onChange={() => {}}
        options={[
          { value: "imperial", label: "Miles" },
          { value: "metric", label: "Kilometers" },
        ]}
      />,
    );
    expect(html).toContain('id="units-seg"');
    expect(html).toContain('role="radiogroup"');
    expect(html).toContain('aria-label="Measurement units"');
    expect(html).toContain('role="radio" aria-checked="false" tabindex="-1" data-value="imperial"');
    expect(html).toContain('role="radio" aria-checked="true" tabindex="0" data-value="metric"');

    // When value matches no option, the first option keeps tabindex="0" for keyboard entry.
    const fallbackHtml = renderToStaticMarkup(
      <Segmented
        label="Mode"
        value={"unknown" as "a" | "b"}
        disabled
        onChange={() => {}}
        options={[
          { value: "a", label: "Alpha" },
          { value: "b", label: "Beta" },
        ]}
      />,
    );
    expect(fallbackHtml).toContain('aria-disabled="true"');
    expect(fallbackHtml).toContain('tabindex="0" disabled="" data-value="a"');
    expect(fallbackHtml).toContain('tabindex="-1" disabled="" data-value="b"');
  });

  test("renders Message live-region roles, quiet suppression, error alert precedence, and hidden empty state", () => {
    const emptyHtml = renderToStaticMarkup(<Message id="status-msg" text="" />);
    expect(emptyHtml).toContain('id="status-msg"');
    expect(emptyHtml).toContain('role="status"');
    expect(emptyHtml).toContain('hidden=""');
    expect(emptyHtml).toContain('data-error="false"');

    const quietStatusHtml = renderToStaticMarkup(<Message text="GPS 39.2500, -106.2900" quiet />);
    expect(quietStatusHtml).toContain('role="status"');
    expect(quietStatusHtml).toContain('aria-live="off"');
    expect(quietStatusHtml).not.toContain('hidden=""');

    // Errors must always be announced via role="alert" even if quiet is true.
    const quietErrorHtml = renderToStaticMarkup(<Message text="Signal lost" error quiet />);
    expect(quietErrorHtml).toContain('role="alert"');
    expect(quietErrorHtml).toContain('data-error="true"');
    expect(quietErrorHtml).not.toContain('aria-live="off"');
  });

  test("renders SectionHeader headings, collapsible disclosure buttons, and count visibility rules", () => {
    const headingWithZeroHidden = renderToStaticMarkup(
      <SectionHeader title="Waypoints" count={0} />,
    );
    expect(headingWithZeroHidden).toContain("<h3");
    expect(headingWithZeroHidden).toContain('data-section-heading=""');
    expect(headingWithZeroHidden).toContain('tabindex="-1"');
    expect(headingWithZeroHidden).not.toContain(">0<");

    const headingWithZeroShown = renderToStaticMarkup(
      <SectionHeader title="Waypoints" count={0} showZeroCount action={<button type="button">Add</button>} />,
    );
    expect(headingWithZeroShown).toContain(">0<");
    expect(headingWithZeroShown).toContain(">Add<");

    const toggleHtml = renderToStaticMarkup(
      <SectionHeader title="Overlays" count={3} open={true} onToggle={() => {}} />,
    );
    expect(toggleHtml).toContain("<button");
    expect(toggleHtml).toContain('data-section-heading=""');
    expect(toggleHtml).toContain('aria-expanded="true"');
    expect(toggleHtml).toContain(">3<");
  });

  test("renders CopyChip, InfoToggle, CloseButton, IconButton, Badge, StatusDot, and ConfirmDelete with ARIA attributes", () => {
    const chipHtml = renderToStaticMarkup(<CopyChip text="http://talus.local:8080" label="Copy rig URL" />);
    expect(chipHtml).toContain('aria-label="Copy rig URL"');
    expect(chipHtml).toContain('title="http://talus.local:8080"');
    expect(chipHtml).toContain("<code>".replace("<code>", "<code "));
    expect(chipHtml).toContain('role="status"');

    const shortChipHtml = renderToStaticMarkup(<CopyChip text="39.25, -106.29" label="Copy coordinates" shortLabel="Copy" />);
    expect(shortChipHtml).toContain('aria-label="Copy coordinates"');
    expect(shortChipHtml).toContain(">Copy<");
    expect(shortChipHtml).not.toContain("<code ");

    const controlsHtml = renderToStaticMarkup(
      <div>
        <InfoToggle open={true} onToggle={() => {}} label="Layer details" />
        <CloseButton onClick={() => {}} label="Close inspector" />
        <IconButton label="Locate me" data-action="locate">L</IconButton>
        <Badge tone="warn" data-status="stale">Stale</Badge>
        <StatusDot state="error" />
        <ConfirmDelete kind="waypoint" id="wp-42" name="Hagerman Pass" onDelete={async () => "deleted"} />
      </div>,
    );
    expect(controlsHtml).toContain('aria-expanded="true"');
    expect(controlsHtml).toContain('aria-label="Layer details"');
    expect(controlsHtml).toContain('aria-label="Close inspector"');
    expect(controlsHtml).toContain('aria-label="Locate me"');
    expect(controlsHtml).toContain('data-action="locate"');
    expect(controlsHtml).toContain('data-status="stale"');
    expect(controlsHtml).toContain('aria-hidden="true"');
    expect(controlsHtml).toContain('data-delete-control=""');
    expect(controlsHtml).toContain('data-delete-waypoint="wp-42"');
    expect(controlsHtml).toContain('aria-label="Delete Hagerman Pass"');
  });

  test("renders LoadBoundary children normally and shows alert + recovery buttons in error state", () => {
    const okHtml = renderToStaticMarkup(
      <LoadBoundary onRetry={() => {}} onBack={() => {}}>
        <div id="loaded-child">Map workspace</div>
      </LoadBoundary>,
    );
    expect(okHtml).toContain('id="loaded-child"');
    expect(okHtml).not.toContain('id="view-load-error"');

    expect(LoadBoundary.getDerivedStateFromError()).toEqual({ failed: true });

    const boundary = new LoadBoundary({
      onRetry: () => {},
      onBack: () => {},
      children: <div>Hidden child</div>,
    });
    boundary.state = { failed: true };
    const fallbackHtml = renderToStaticMarkup(boundary.render() as React.ReactElement);
    expect(fallbackHtml).toContain('id="view-load-error"');
    expect(fallbackHtml).toContain('role="alert"');
    expect(fallbackHtml).toContain("This view could not be loaded.");
    expect(fallbackHtml).toContain("Try again");
    expect(fallbackHtml).toContain("Back to map");
  });
});
