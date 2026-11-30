# Implementation backlog

The first product milestone is the [offline Leadville trip](product.md#field-acceptance-test). Complete the trip workflow across two devices before increasing geographic coverage.

| Priority | Item | Exit evidence |
| --- | --- | --- |
| P0 | FL-01 Colorado sources | Record one OSM extract, clipped BLM/PAD-US, MVUM, terrain and imagery versions, terms and coverage. Check routes and seasonal fields against published MVUM. |
| P0 | FL-02 Repeatable preparation | Run a bounded Planetiler and GDAL workflow. Capture input/output bytes, peak work space, RAM and elapsed time alongside its recipe. |
| P0 | FL-03 Service interoperability | Leadville hosts Martin, Kiwix and a Valhalla option. Add regional search and exercise the whole set from a second device with WAN disconnected. |
| P0 | FL-04 Field hardware baseline | Measure cold and warm workloads on owned hardware and exercise storage exhaustion, power loss and drive disconnect. |
| P1 | FL-05 Provider and catalog | Start with one audited download provider. Show provenance, freshness, coverage and disk cost. Demonstrate a resumed download. |
| P0 | FL-06 Collection updates | Publish a versioned collection manifest with the prior version retained through a failed update. Surface missing dependencies. |
| P0 | FL-07 Field explorer | Toggle contours, imagery, ownership, and MVUM with source dates and access semantics. Locate the user or a recorded position and inspect a saved GPX while offline. |
| P0 | FL-08 Selective deployment | Transfer one collection into staging with rsync, verify it, and safely promote it. Prove a bad transfer leaves the active set usable. |
| P1 | FL-09 Operator web controls | Offer managed and external service setup. Add authenticated, narrowly scoped controls for configuration, health and persistent job status without granting the browser-facing process host container access. |
| P2 | FL-10 Vehicle and native | Test local Wi-Fi, approved native clients, and browser projection scenarios in the actual vehicle. |
| P2 | FL-11 Extensions | Evaluate GPX, documents, service health, backup and signed manifests after collections stabilize. |
