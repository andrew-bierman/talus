# Implementation backlog

| Priority | Item | Exit evidence |
| --- | --- | --- |
| P0 | FL-01 Colorado sources | Record one OSM extract, clipped BLM/PAD-US, MVUM, terrain and imagery versions, terms and coverage. Check routes and seasonal fields against published MVUM. |
| P0 | FL-02 Repeatable preparation | Run a bounded Planetiler and GDAL workflow. Capture input/output bytes, peak work space, RAM and elapsed time alongside its recipe. |
| P0 | FL-03 Service interoperability | Run Martin, Kiwix and Atlas or independent routing/search. With WAN disconnected, render tiles and use knowledge, routing and search from another device. |
| P0 | FL-04 Field hardware baseline | Measure cold and warm workloads on owned hardware and exercise storage exhaustion, power loss and drive disconnect. |
| P1 | FL-05 Provider and catalog | Start with one audited download provider. Show provenance, freshness, coverage and disk cost. Demonstrate a resumed download. |
| P1 | FL-06 Collection updates | Publish a versioned collection manifest with the prior version retained through a failed update. Surface missing dependencies. |
| P1 | FL-07 Outdoor layers | Toggle contours, imagery, ownership, and MVUM separately with source dates and plain-language access semantics. |
| P1 | FL-08 Selective deployment | Transfer one collection into staging with rsync, verify it, and safely promote it. Prove a bad transfer leaves the active set usable. |
| P1 | FL-09 Operator web controls | Evaluate CLI pain, then implement narrow authenticated operator actions and persistent job status if needed. |
| P2 | FL-10 Vehicle and native | Test local Wi-Fi, approved native clients, and browser projection scenarios in the actual vehicle. |
| P2 | FL-11 Extensions | Evaluate GPX, documents, service health, backup and signed manifests after collections stabilize. |
