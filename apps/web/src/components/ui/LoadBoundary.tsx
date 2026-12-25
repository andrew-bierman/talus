import { Component, type ReactNode } from "react";
import { Button } from "./button";
import { Message } from "./primitives";

// Keeps a view whose code could not be downloaded from taking down the map and
// everything unsaved with it.
export class LoadBoundary extends Component<{ onRetry(): void; onBack(): void; children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div id="view-load-error" className="absolute inset-0 z-30 grid place-content-center justify-items-center gap-3 bg-bg p-6 text-center">
        <Message error text="This view could not be loaded. Check that this device is on the rig’s network, then try again." />
        <div className="flex gap-2">
          <Button onClick={this.props.onRetry}>Try again</Button>
          <Button variant="secondary" onClick={this.props.onBack}>Back to map</Button>
        </div>
      </div>
    );
  }
}
