#if canImport(SwiftUI)
import SwiftUI
import TalusPackCore
#if canImport(MapLibre) && canImport(UIKit)
import CoreLocation
import MapLibre
import UIKit
#endif

/// Renders a verified local `map.pmtiles` archive directly from device storage using MapLibre Native
/// (`pmtiles://file://...`), overlaid with offline GPS puck, pinned waypoints, and GPX 1.1 track polylines,
/// with a zero-network SwiftUI topographic coverage canvas fallback on macOS CLI or non-MapLibre builds.
public struct OfflineMapView: View {
    public let pack: InstalledPack
    public let selectedPlace: Place?
    public let waypoints: [FieldWaypoint]
    public let selectedWaypoint: FieldWaypoint?
    public let displayedTrack: GPXTrack?
    public let gpsFix: FieldGPSFix?
    public let showsHardwareUserLocation: Bool
    /// Changes when the user asks again to see the selection, so the camera returns to it after panning away.
    public let focusRequest: Int
    /// Called after MapLibre fully renders, with feature counts per PMTiles-backed style layer.
    public let onRender: (@MainActor ([String: Int]) -> Void)?

    public init(
        pack: InstalledPack,
        selectedPlace: Place?,
        waypoints: [FieldWaypoint] = [],
        selectedWaypoint: FieldWaypoint? = nil,
        displayedTrack: GPXTrack? = nil,
        gpsFix: FieldGPSFix? = nil,
        showsHardwareUserLocation: Bool = false,
        focusRequest: Int = 0,
        onRender: (@MainActor ([String: Int]) -> Void)? = nil
    ) {
        self.pack = pack
        self.selectedPlace = selectedPlace
        self.waypoints = waypoints
        self.selectedWaypoint = selectedWaypoint
        self.displayedTrack = displayedTrack
        self.gpsFix = gpsFix
        self.showsHardwareUserLocation = showsHardwareUserLocation
        self.focusRequest = focusRequest
        self.onRender = onRender
    }

    public var body: some View {
        #if canImport(MapLibre) && canImport(UIKit)
        MapLibrePMTilesRepresentable(
            pack: pack,
            selectedPlace: selectedPlace,
            waypoints: waypoints,
            selectedWaypoint: selectedWaypoint,
            displayedTrack: displayedTrack,
            gpsFix: gpsFix,
            showsHardwareUserLocation: showsHardwareUserLocation,
            focusRequest: focusRequest,
            onRender: onRender
        )
        .clipShape(RoundedRectangle(cornerRadius: 16))
        .overlay(
            RoundedRectangle(cornerRadius: 16)
                .strokeBorder(TalusTheme.glassStroke, lineWidth: 1)
        )
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Offline map")
        .accessibilityIdentifier("map.offline")
        #else
        OfflineCoverageCanvasView(
            pack: pack,
            selectedPlace: selectedPlace,
            waypoints: waypoints,
            selectedWaypoint: selectedWaypoint,
            displayedTrack: displayedTrack,
            gpsFix: gpsFix
        )
        .clipShape(RoundedRectangle(cornerRadius: 16))
        .overlay(
            RoundedRectangle(cornerRadius: 16)
                .strokeBorder(TalusTheme.glassStroke, lineWidth: 1)
        )
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Offline map")
        .accessibilityIdentifier("map.offline")
        #endif
    }
}

#if canImport(MapLibre) && canImport(UIKit)
private struct MapLibrePMTilesRepresentable: UIViewRepresentable {
    let pack: InstalledPack
    let selectedPlace: Place?
    let waypoints: [FieldWaypoint]
    let selectedWaypoint: FieldWaypoint?
    let displayedTrack: GPXTrack?
    let gpsFix: FieldGPSFix?
    let showsHardwareUserLocation: Bool
    let focusRequest: Int
    let onRender: (@MainActor ([String: Int]) -> Void)?

    func makeCoordinator() -> Coordinator {
        Coordinator()
    }

    func makeUIView(context: Context) -> MLNMapView {
        let mapView = MLNMapView(frame: .zero)
        mapView.delegate = context.coordinator
        mapView.logoView.isHidden = true
        mapView.attributionButton.isHidden = true
        context.coordinator.onRender = onRender
        context.coordinator.configure(mapView: mapView, with: pack)
        context.coordinator.syncOverlays(
            on: mapView,
            place: selectedPlace,
            waypoints: waypoints,
            selectedWaypoint: selectedWaypoint,
            track: displayedTrack,
            gpsFix: gpsFix,
            showsHardwareUserLocation: showsHardwareUserLocation,
            focusRequest: focusRequest
        )
        return mapView
    }

    func updateUIView(_ mapView: MLNMapView, context: Context) {
        context.coordinator.onRender = onRender
        if context.coordinator.loadedPackVersion != pack.versionID {
            context.coordinator.configure(mapView: mapView, with: pack)
        }
        context.coordinator.fitPackBoundsIfNeeded(on: mapView)
        context.coordinator.syncOverlays(
            on: mapView,
            place: selectedPlace,
            waypoints: waypoints,
            selectedWaypoint: selectedWaypoint,
            track: displayedTrack,
            gpsFix: gpsFix,
            showsHardwareUserLocation: showsHardwareUserLocation,
            focusRequest: focusRequest
        )
    }

    @MainActor
    final class Coordinator: NSObject, MLNMapViewDelegate {
        var loadedPackVersion: String?
        var onRender: (@MainActor ([String: Int]) -> Void)?
        private var styleTempURL: URL?
        private var pendingPackBounds: BoundingBox?

        private var activePlaceAnnotation: MLNPointAnnotation?
        private var activePlaceID: String?

        private var waypointAnnotations: [MLNPointAnnotation] = []
        private var lastWaypointsFingerprint: String = ""
        private var lastFocusedWaypointID: String?

        private var trackPolyline: MLNPolyline?
        private var lastTrackFingerprint: String = ""

        private var simulatedGPSAnnotation: MLNPointAnnotation?
        private var lastGPSCoordinate: GeoCoordinate?
        private var lastFocusRequest = 0

        func configure(mapView: MLNMapView, with pack: InstalledPack) {
            loadedPackVersion = pack.versionID
            let styleURL = pack.directoryURL.appendingPathComponent(".offline-style.json", isDirectory: false)
            if let data = pack.offlineMapLibreStyleJSON().data(using: .utf8) {
                try? data.write(to: styleURL, options: .atomic)
                self.styleTempURL = styleURL
                mapView.styleURL = styleURL
            }
            pendingPackBounds = pack.manifest.map.bounds
            fitPackBoundsIfNeeded(on: mapView)
        }

        /// Fits the camera to the pack bounds once the map view has a real size.
        ///
        /// `makeUIView` runs with a zero frame, where MapLibre cannot compute a zoom for the bounds and the
        /// camera stays on a continental view, so the fit waits until layout or the first loaded style.
        func fitPackBoundsIfNeeded(on mapView: MLNMapView) {
            guard let bounds = pendingPackBounds,
                  mapView.bounds.width > 0,
                  mapView.bounds.height > 0
            else { return }
            pendingPackBounds = nil
            let sw = CLLocationCoordinate2D(latitude: bounds.south, longitude: bounds.west)
            let ne = CLLocationCoordinate2D(latitude: bounds.north, longitude: bounds.east)
            mapView.setVisibleCoordinateBounds(
                MLNCoordinateBounds(sw: sw, ne: ne),
                edgePadding: UIEdgeInsets(top: 28, left: 28, bottom: 28, right: 28),
                animated: false,
                completionHandler: nil
            )
        }

        /// Counts rendered features per style layer drawn from the local PMTiles source.
        func reportRenderedFeatures(on mapView: MLNMapView) {
            guard let onRender else { return }
            var counts: [String: Int] = [:]
            for layerID in InstalledPack.offlineStyleVectorLayerIDs {
                counts[layerID] = mapView.visibleFeatures(
                    in: mapView.bounds,
                    styleLayerIdentifiers: [layerID]
                ).count
            }
            onRender(counts)
        }

        func syncOverlays(
            on mapView: MLNMapView,
            place: Place?,
            waypoints: [FieldWaypoint],
            selectedWaypoint: FieldWaypoint?,
            track: GPXTrack?,
            gpsFix: FieldGPSFix?,
            showsHardwareUserLocation: Bool,
            focusRequest: Int
        ) {
            let shouldRefocus = focusRequest != lastFocusRequest
            lastFocusRequest = focusRequest

            if mapView.showsUserLocation != showsHardwareUserLocation {
                mapView.showsUserLocation = showsHardwareUserLocation
            }

            // 1. Simulated / explicit GPS puck fallback when hardware CoreLocation stream is inactive
            if !showsHardwareUserLocation, let fix = gpsFix {
                if lastGPSCoordinate != fix.coordinate {
                    if let existing = simulatedGPSAnnotation {
                        mapView.removeAnnotation(existing)
                    }
                    let puck = MLNPointAnnotation()
                    puck.coordinate = CLLocationCoordinate2D(
                        latitude: fix.coordinate.latitude,
                        longitude: fix.coordinate.longitude
                    )
                    puck.title = "Current Position"
                    puck.subtitle = String(format: "±%.0f m", fix.horizontalAccuracyMeters)
                    mapView.addAnnotation(puck)
                    simulatedGPSAnnotation = puck
                    lastGPSCoordinate = fix.coordinate
                }
            } else if let existing = simulatedGPSAnnotation {
                mapView.removeAnnotation(existing)
                simulatedGPSAnnotation = nil
                lastGPSCoordinate = nil
            }

            // 2. Saved offline waypoints
            let wptFingerprint = waypoints.map { "\($0.id):\($0.name):\($0.category.rawValue)" }.joined(separator: "|")
            if wptFingerprint != lastWaypointsFingerprint {
                if !waypointAnnotations.isEmpty {
                    mapView.removeAnnotations(waypointAnnotations)
                    waypointAnnotations.removeAll()
                }
                for wpt in waypoints {
                    let pin = MLNPointAnnotation()
                    pin.coordinate = CLLocationCoordinate2D(latitude: wpt.latitude, longitude: wpt.longitude)
                    pin.title = wpt.name
                    pin.subtitle = wpt.category.displayTitle
                    waypointAnnotations.append(pin)
                }
                if !waypointAnnotations.isEmpty {
                    mapView.addAnnotations(waypointAnnotations)
                }
                lastWaypointsFingerprint = wptFingerprint
            }

            // 3. GPX 1.1 track polyline
            let trkFingerprint = track.map { "\($0.id):\($0.points.count)" } ?? ""
            if trkFingerprint != lastTrackFingerprint {
                if let existingLine = trackPolyline {
                    mapView.removeAnnotation(existingLine)
                    trackPolyline = nil
                }
                if let track, track.points.count >= 2 {
                    var coords = track.points.map {
                        CLLocationCoordinate2D(latitude: $0.latitude, longitude: $0.longitude)
                    }
                    let polyline = MLNPolyline(coordinates: &coords, count: UInt(coords.count))
                    polyline.title = track.name
                    mapView.addAnnotation(polyline)
                    trackPolyline = polyline
                }
                lastTrackFingerprint = trkFingerprint
            }

            // 4. Selected search place & camera focus
            if place?.id != activePlaceID || (shouldRefocus && place != nil) {
                if let existing = activePlaceAnnotation {
                    mapView.removeAnnotation(existing)
                    activePlaceAnnotation = nil
                }
                activePlaceID = place?.id
                if let place {
                    let coordinate = CLLocationCoordinate2D(latitude: place.latitude, longitude: place.longitude)
                    let annotation = MLNPointAnnotation()
                    annotation.coordinate = coordinate
                    annotation.title = place.name
                    annotation.subtitle = place.category
                    mapView.addAnnotation(annotation)
                    activePlaceAnnotation = annotation
                    pendingPackBounds = nil
                    mapView.setCenter(coordinate, zoomLevel: 13.5, animated: true)
                }
            }

            if selectedWaypoint?.id != lastFocusedWaypointID || shouldRefocus {
                lastFocusedWaypointID = selectedWaypoint?.id
                if let selectedWaypoint {
                    let coord = CLLocationCoordinate2D(
                        latitude: selectedWaypoint.latitude,
                        longitude: selectedWaypoint.longitude
                    )
                    pendingPackBounds = nil
                    mapView.setCenter(coord, zoomLevel: 13.5, animated: true)
                }
            }

            // 5. "Show on Map" for a recorded track, which may lie outside the current view
            if shouldRefocus, place == nil, selectedWaypoint == nil,
               let track, track.points.count >= 2, let bounds = track.bounds
            {
                pendingPackBounds = nil
                mapView.setVisibleCoordinateBounds(
                    MLNCoordinateBounds(
                        sw: CLLocationCoordinate2D(latitude: bounds.south, longitude: bounds.west),
                        ne: CLLocationCoordinate2D(latitude: bounds.north, longitude: bounds.east)
                    ),
                    edgePadding: UIEdgeInsets(top: 48, left: 48, bottom: 48, right: 48),
                    animated: true,
                    completionHandler: nil
                )
            }
        }

        nonisolated func mapView(_ mapView: MLNMapView, didFinishLoading style: MLNStyle) {
            MainActor.assumeIsolated {
                fitPackBoundsIfNeeded(on: mapView)
            }
        }

        nonisolated func mapViewDidFinishRenderingMap(_ mapView: MLNMapView, fullyRendered: Bool) {
            guard fullyRendered else { return }
            MainActor.assumeIsolated {
                fitPackBoundsIfNeeded(on: mapView)
                reportRenderedFeatures(on: mapView)
            }
        }

        nonisolated func mapView(_ mapView: MLNMapView, strokeColorForShapeAnnotation annotation: MLNShape) -> UIColor {
            UIColor(red: 0x31 / 255.0, green: 0x56 / 255.0, blue: 0x44 / 255.0, alpha: 0.92)
        }

        nonisolated func mapView(_ mapView: MLNMapView, lineWidthForPolylineAnnotation annotation: MLNPolyline) -> CGFloat {
            3.2
        }
    }
}
#endif

private struct OfflineCoverageCanvasView: View {
    let pack: InstalledPack
    let selectedPlace: Place?
    let waypoints: [FieldWaypoint]
    let selectedWaypoint: FieldWaypoint?
    let displayedTrack: GPXTrack?
    let gpsFix: FieldGPSFix?

    private static let gpsBlue = Color(red: 0x1e / 255.0, green: 0x6f / 255.0, blue: 0xd9 / 255.0)

    var body: some View {
        ZStack(alignment: .topLeading) {
            Canvas { context, size in
                let rect = CGRect(origin: .zero, size: size)
                context.fill(Path(rect), with: .color(TalusTheme.mapGround))

                var grid = Path()
                let cols = 6
                let rows = 6
                for col in 1..<cols {
                    let x = size.width * CGFloat(col) / CGFloat(cols)
                    grid.move(to: CGPoint(x: x, y: 0))
                    grid.addLine(to: CGPoint(x: x, y: size.height))
                }
                for row in 1..<rows {
                    let y = size.height * CGFloat(row) / CGFloat(rows)
                    grid.move(to: CGPoint(x: 0, y: y))
                    grid.addLine(to: CGPoint(x: size.width, y: y))
                }
                context.stroke(grid, with: .color(TalusTheme.pine.opacity(0.12)), lineWidth: 1)

                let insetRect = rect.insetBy(dx: 28, dy: 28)
                context.stroke(
                    Path(roundedRect: insetRect, cornerRadius: 10),
                    with: .color(TalusTheme.pine.opacity(0.40)),
                    style: StrokeStyle(lineWidth: 1.5, dash: [6, 4])
                )

                guard let bounds = pack.manifest.map.bounds else { return }
                // Anything outside the pack is cut off rather than drawn at a false position on the edge.
                context.clip(to: Path(roundedRect: insetRect, cornerRadius: 10))

                // 1. GPX 1.1 Track Polyline
                if let track = displayedTrack, track.points.count >= 2 {
                    var trackPath = Path()
                    for (idx, pt) in track.points.enumerated() {
                        let projected = Self.project(
                            latitude: pt.latitude,
                            longitude: pt.longitude,
                            bounds: bounds,
                            into: insetRect
                        )
                        if idx == 0 {
                            trackPath.move(to: projected)
                        } else {
                            trackPath.addLine(to: projected)
                        }
                    }
                    context.stroke(
                        trackPath,
                        with: .color(TalusTheme.pine.opacity(0.88)),
                        style: StrokeStyle(lineWidth: 3.0, lineCap: .round, lineJoin: .round)
                    )
                }

                // 2. Saved Offline Waypoints
                for wpt in waypoints {
                    let point = Self.project(
                        latitude: wpt.latitude,
                        longitude: wpt.longitude,
                        bounds: bounds,
                        into: insetRect
                    )
                    let isSelected = selectedWaypoint?.id == wpt.id
                    if isSelected {
                        let halo = CGRect(x: point.x - 13, y: point.y - 13, width: 26, height: 26)
                        context.fill(Path(ellipseIn: halo), with: .color(TalusTheme.trailEarth.opacity(0.22)))
                    }
                    let ring = CGRect(x: point.x - 6, y: point.y - 6, width: 12, height: 12)
                    let dot = CGRect(x: point.x - 4, y: point.y - 4, width: 8, height: 8)
                    context.fill(Path(ellipseIn: ring), with: .color(.white))
                    context.fill(Path(ellipseIn: dot), with: .color(TalusTheme.trailEarth))
                }

                // 3. Selected Search Place
                if let place = selectedPlace {
                    let point = Self.project(
                        latitude: place.latitude,
                        longitude: place.longitude,
                        bounds: bounds,
                        into: insetRect
                    )
                    let halo = CGRect(x: point.x - 12, y: point.y - 12, width: 24, height: 24)
                    let pin = CGRect(x: point.x - 5, y: point.y - 5, width: 10, height: 10)
                    context.fill(Path(ellipseIn: halo), with: .color(TalusTheme.pine.opacity(0.22)))
                    context.fill(Path(ellipseIn: pin), with: .color(TalusTheme.pine))
                }

                // 4. Live Offline GPS Puck
                if let fix = gpsFix {
                    let puck = Self.project(
                        latitude: fix.coordinate.latitude,
                        longitude: fix.coordinate.longitude,
                        bounds: bounds,
                        into: insetRect
                    )
                    let accuracyHalo = CGRect(x: puck.x - 16, y: puck.y - 16, width: 32, height: 32)
                    context.fill(Path(ellipseIn: accuracyHalo), with: .color(Self.gpsBlue.opacity(0.18)))

                    if let course = fix.courseDegrees, course.isFinite {
                        let rad = (course - 90.0) * .pi / 180.0
                        let tip = CGPoint(x: puck.x + cos(rad) * 14.0, y: puck.y + sin(rad) * 14.0)
                        let left = CGPoint(x: puck.x + cos(rad - 0.5) * 6.0, y: puck.y + sin(rad - 0.5) * 6.0)
                        let right = CGPoint(x: puck.x + cos(rad + 0.5) * 6.0, y: puck.y + sin(rad + 0.5) * 6.0)
                        var cone = Path()
                        cone.move(to: tip)
                        cone.addLine(to: left)
                        cone.addLine(to: right)
                        cone.closeSubpath()
                        context.fill(cone, with: .color(Self.gpsBlue.opacity(0.85)))
                    }

                    let outer = CGRect(x: puck.x - 7, y: puck.y - 7, width: 14, height: 14)
                    let inner = CGRect(x: puck.x - 5, y: puck.y - 5, width: 10, height: 10)
                    context.fill(Path(ellipseIn: outer), with: .color(.white))
                    context.fill(Path(ellipseIn: inner), with: .color(Self.gpsBlue))
                }
            }
            .accessibilityLabel(canvasDescription)

            VStack(alignment: .leading, spacing: 6) {
                TalusBadgeRow {
                    TalusBadge("Local PMTiles", systemImage: "internaldrive.fill", isEmphasized: true)
                    TalusBadge(
                        ByteCountFormatter.string(fromByteCount: pack.manifest.mapFile.bytes, countStyle: .file),
                        monospaced: true
                    )
                    if let track = displayedTrack, !track.points.isEmpty {
                        TalusBadge("GPX \(track.points.count) pts", systemImage: "point.topleft.down.curvedto.point.bottomright.up", monospaced: true)
                    }
                }
                if let bounds = pack.manifest.map.bounds {
                    Text(String(format: "W %.3f  S %.3f  E %.3f  N %.3f", bounds.west, bounds.south, bounds.east, bounds.north))
                        .font(.caption2.monospacedDigit())
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                        .fixedSize(horizontal: true, vertical: false)
                }
                Text("Coverage sketch: this build plots waypoints, tracks, and GPS without basemap tiles.")
                    .font(.caption2)
                    .foregroundStyle(.secondary)
                if let offCoverageNote {
                    Text(offCoverageNote)
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                }
            }
            .frame(maxWidth: 340, alignment: .leading)
            .padding(10)
            .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 12))
            .overlay(
                RoundedRectangle(cornerRadius: 12)
                    .strokeBorder(TalusTheme.glassStroke, lineWidth: 1)
            )
            .padding(14)
        }
    }

    private var canvasDescription: String {
        "Coverage sketch of \(pack.manifest.map.title) with \(waypoints.count) waypoint\(waypoints.count == 1 ? "" : "s")"
    }

    /// Names what the sketch cannot show because it lies outside the pack.
    private var offCoverageNote: String? {
        guard let bounds = pack.manifest.map.bounds else { return nil }
        let hiddenWaypoints = waypoints.filter {
            !bounds.contains(longitude: $0.longitude, latitude: $0.latitude)
        }.count
        var hidden: [String] = []
        if let fix = gpsFix,
           !bounds.contains(longitude: fix.coordinate.longitude, latitude: fix.coordinate.latitude)
        {
            hidden.append("your GPS position")
        }
        if hiddenWaypoints > 0 {
            hidden.append("\(hiddenWaypoints) waypoint\(hiddenWaypoints == 1 ? "" : "s")")
        }
        return hidden.isEmpty ? nil : "Outside this pack's coverage: \(hidden.joined(separator: ", "))."
    }

    private static func project(
        latitude: Double,
        longitude: Double,
        bounds: BoundingBox,
        into rect: CGRect
    ) -> CGPoint {
        let normalizedX = (longitude - bounds.west) / bounds.longitudeSpan
        let normalizedY = 1.0 - ((latitude - bounds.south) / bounds.latitudeSpan)
        return CGPoint(
            x: rect.minX + rect.width * normalizedX,
            y: rect.minY + rect.height * normalizedY
        )
    }
}
#endif
