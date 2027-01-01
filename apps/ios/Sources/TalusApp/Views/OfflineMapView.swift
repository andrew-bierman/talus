#if canImport(SwiftUI)
import SwiftUI
import TalusPackCore
#if canImport(MapLibre)
import CoreLocation
import MapLibre
#if canImport(UIKit)
import UIKit
private typealias MapColor = UIColor
private typealias MapEdgeInsets = UIEdgeInsets
private typealias MapViewRepresentable = UIViewRepresentable
#else
import AppKit
private typealias MapColor = NSColor
private typealias MapEdgeInsets = NSEdgeInsets
private typealias MapViewRepresentable = NSViewRepresentable
#endif
#endif

/// Cross-platform representation of a Duo/foldable `.division` reserved region for testable layout math.
public struct TalusFoldDivision: Equatable, Sendable {
    public let minX: Double
    public let maxX: Double
    public let width: Double
    public let height: Double
    public let isActive: Bool

    public init(minX: Double, maxX: Double, width: Double, height: Double, isActive: Bool) {
        self.minX = minX
        self.maxX = maxX
        self.width = width
        self.height = height
        self.isActive = isActive
    }

    /// Only vertical divisions (`height > width`) split side-by-side columns; horizontal folds do not.
    public var isVertical: Bool {
        height > width && height > 0
    }

    /// Selects the primary vertical division, preferring an active fold over an inactive one.
    public static func verticalDivision(from candidates: [TalusFoldDivision]) -> TalusFoldDivision? {
        let vertical = candidates.filter(\.isVertical)
        return vertical.first(where: \.isActive) ?? vertical.first
    }

    /// Widens the inter-column gutter only while the vertical fold is active.
    public func gutterWidth(baseSpacing: Double) -> Double {
        guard isActive, width > 0 else { return baseSpacing }
        return max(baseSpacing, width)
    }

    /// Computes leading, gutter, and trailing widths around an active vertical fold, falling back to an even split.
    public func columnWidths(totalWidth: Double, baseSpacing: Double) -> (leading: Double, gutter: Double, trailing: Double) {
        let available = max(0, totalWidth)
        guard isActive, width > 0, minX > 0, maxX < available else {
            let gutter = baseSpacing
            let col = max(0, (available - gutter) / 2)
            return (col, gutter, col)
        }
        let gutter = max(baseSpacing, maxX - minX)
        let leading = max(0, minX)
        let trailing = max(0, available - maxX)
        return (leading, gutter, trailing)
    }
}

/// Cross-platform representation of an `.occlusion` reserved region (such as an active FaceTime camera).
public struct TalusOcclusionRegion: Equatable, Sendable {
    public let minX: Double
    public let minY: Double
    public let maxX: Double
    public let maxY: Double
    public let isActive: Bool

    public init(minX: Double, minY: Double, maxX: Double, maxY: Double, isActive: Bool) {
        self.minX = minX
        self.minY = minY
        self.maxX = maxX
        self.maxY = maxY
        self.isActive = isActive
    }
}

/// Computes safe HUD placement on the offline map canvas around active occlusions and fold divisions.
public enum TalusMapHUDPlacement {
    public static func topLeadingOffset(
        hudWidth: Double,
        hudHeight: Double,
        containerWidth: Double,
        containerHeight: Double,
        occlusions: [TalusOcclusionRegion],
        divisions: [TalusFoldDivision],
        baseMargin: Double = 14
    ) -> (leading: Double, top: Double) {
        var leading = baseMargin
        var top = baseMargin

        for occlusion in occlusions where occlusion.isActive {
            let hudRight = leading + hudWidth
            let hudBottom = top + hudHeight
            let overlapsX = leading < occlusion.maxX && hudRight > occlusion.minX
            let overlapsY = top < occlusion.maxY && hudBottom > occlusion.minY
            if overlapsX && overlapsY {
                let shiftedTop = occlusion.maxY + 8
                let shiftedLeading = occlusion.maxX + 8
                if shiftedTop + hudHeight + baseMargin <= containerHeight {
                    top = shiftedTop
                } else if shiftedLeading + hudWidth + baseMargin <= containerWidth {
                    leading = shiftedLeading
                }
            }
        }

        if let activeFold = divisions.first(where: { $0.isActive && $0.isVertical }) {
            let hudRight = leading + hudWidth
            if leading < activeFold.maxX && hudRight > activeFold.minX {
                let trailingSpace = containerWidth - activeFold.maxX - baseMargin
                if trailingSpace >= hudWidth && activeFold.minX - baseMargin < hudWidth {
                    leading = activeFold.maxX + 8
                }
            }
        }

        return (leading, top)
    }
}

/// Size-class and Dynamic Type policy for Talus's map and modal sheet layouts.
public struct TalusSheetLayoutPolicy: Sendable, Equatable {
    public let horizontalSizeClass: TalusLayoutSizeClass
    public let dynamicTypeIsAccessibility: Bool
    public let hasSavedNavigationItems: Bool

    public init(
        horizontalSizeClass: TalusLayoutSizeClass,
        dynamicTypeIsAccessibility: Bool = false,
        hasSavedNavigationItems: Bool = false
    ) {
        self.horizontalSizeClass = horizontalSizeClass
        self.dynamicTypeIsAccessibility = dynamicTypeIsAccessibility
        self.hasSavedNavigationItems = hasSavedNavigationItems
    }

    /// Two-column card grids are active on regular horizontal width unless accessibility Dynamic Type is enabled.
    public var usesTwoColumnReflow: Bool {
        horizontalSizeClass == .regular && !dynamicTypeIsAccessibility
    }

    /// Two-pane `ArrangementView` split is active on regular horizontal width unless accessibility Dynamic Type is enabled.
    public var usesTwoPaneArrangement: Bool {
        usesTwoColumnReflow
    }

    /// Field Navigation splits controls and saved logs into two panes when saved items exist.
    public var usesTwoPaneNavigationArrangement: Bool {
        usesTwoPaneArrangement && hasSavedNavigationItems
    }

    public var mapEdgePadding: Double {
        horizontalSizeClass == .regular ? 40 : 28
    }

    public var trackEdgePadding: Double {
        horizontalSizeClass == .regular ? 64 : 48
    }

    public var readableSheetMaxWidth: Double? {
        usesTwoColumnReflow ? 1040 : nil
    }
}

/// Renders a verified local `map.pmtiles` archive directly from device storage using MapLibre Native
/// (`pmtiles://file://...`), overlaid with offline GPS puck, pinned waypoints, and GPX 1.1 track polylines,
/// with a zero-network SwiftUI topographic coverage canvas fallback on macOS CLI or non-MapLibre builds.
public struct OfflineMapView: View {
    public let pack: InstalledPack
    public let selectedPlace: Place?
    public let waypoints: [FieldWaypoint]
    public let selectedWaypoint: FieldWaypoint?
    public let tracks: [GPXTrack]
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
        tracks: [GPXTrack] = [],
        gpsFix: FieldGPSFix? = nil,
        showsHardwareUserLocation: Bool = false,
        focusRequest: Int = 0,
        onRender: (@MainActor ([String: Int]) -> Void)? = nil
    ) {
        self.pack = pack
        self.selectedPlace = selectedPlace
        self.waypoints = waypoints
        self.selectedWaypoint = selectedWaypoint
        self.tracks = tracks
        self.gpsFix = gpsFix
        self.showsHardwareUserLocation = showsHardwareUserLocation
        self.focusRequest = focusRequest
        self.onRender = onRender
    }

    public var body: some View {
        #if canImport(MapLibre)
        MapLibrePMTilesRepresentable(
            pack: pack,
            selectedPlace: selectedPlace,
            waypoints: waypoints,
            selectedWaypoint: selectedWaypoint,
            tracks: tracks,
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
            tracks: tracks,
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

#if canImport(MapLibre)
private struct MapLibrePMTilesRepresentable: MapViewRepresentable {
    let pack: InstalledPack
    let selectedPlace: Place?
    let waypoints: [FieldWaypoint]
    let selectedWaypoint: FieldWaypoint?
    let tracks: [GPXTrack]
    let gpsFix: FieldGPSFix?
    let showsHardwareUserLocation: Bool
    let focusRequest: Int
    let onRender: (@MainActor ([String: Int]) -> Void)?

    func makeCoordinator() -> Coordinator {
        Coordinator()
    }

    #if canImport(UIKit)
    func makeUIView(context: Context) -> MLNMapView { makeMapView(context: context) }
    func updateUIView(_ mapView: MLNMapView, context: Context) { updateMapView(mapView, context: context) }
    #else
    func makeNSView(context: Context) -> MLNMapView { makeMapView(context: context) }
    func updateNSView(_ mapView: MLNMapView, context: Context) { updateMapView(mapView, context: context) }
    #endif

    private func makeMapView(context: Context) -> MLNMapView {
        let mapView = MLNMapView(frame: .zero)
        mapView.delegate = context.coordinator
        mapView.logoView.isHidden = true
        #if canImport(UIKit)
        mapView.attributionButton.isHidden = true
        #endif
        context.coordinator.onRender = onRender
        #if os(iOS)
        context.coordinator.layoutPolicy = TalusSheetLayoutPolicy(
            horizontalSizeClass: TalusLayoutSizeClass(context.environment.horizontalSizeClass)
        )
        #else
        context.coordinator.layoutPolicy = TalusSheetLayoutPolicy(horizontalSizeClass: .regular)
        #endif
        context.coordinator.configure(mapView: mapView, with: pack)
        context.coordinator.syncOverlays(
            on: mapView,
            place: selectedPlace,
            waypoints: waypoints,
            selectedWaypoint: selectedWaypoint,
            tracks: tracks,
            gpsFix: gpsFix,
            showsHardwareUserLocation: showsHardwareUserLocation,
            focusRequest: focusRequest
        )
        return mapView
    }

    private func updateMapView(_ mapView: MLNMapView, context: Context) {
        context.coordinator.onRender = onRender
        #if os(iOS)
        context.coordinator.layoutPolicy = TalusSheetLayoutPolicy(
            horizontalSizeClass: TalusLayoutSizeClass(context.environment.horizontalSizeClass)
        )
        #else
        context.coordinator.layoutPolicy = TalusSheetLayoutPolicy(horizontalSizeClass: .regular)
        #endif
        if context.coordinator.loadedPackVersion != pack.versionID {
            context.coordinator.configure(mapView: mapView, with: pack)
        }
        context.coordinator.fitPackBoundsIfNeeded(on: mapView)
        context.coordinator.syncOverlays(
            on: mapView,
            place: selectedPlace,
            waypoints: waypoints,
            selectedWaypoint: selectedWaypoint,
            tracks: tracks,
            gpsFix: gpsFix,
            showsHardwareUserLocation: showsHardwareUserLocation,
            focusRequest: focusRequest
        )
    }

    @MainActor
    final class Coordinator: NSObject, MLNMapViewDelegate {
        var loadedPackVersion: String?
        var onRender: (@MainActor ([String: Int]) -> Void)?
        var layoutPolicy = TalusSheetLayoutPolicy(horizontalSizeClass: .compact)
        private var styleTempURL: URL?
        private var pendingPackBounds: BoundingBox?

        private var activePlaceAnnotation: MLNPointAnnotation?
        private var activePlaceID: String?

        private var waypointAnnotations: [MLNPointAnnotation] = []
        private var lastWaypointsFingerprint: String = ""
        private var lastFocusedWaypointID: String?

        /// By track id and point count.
        private var trackPolylines: [String: [MLNPolyline]] = [:]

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
            let pad = layoutPolicy.mapEdgePadding
            mapView.setVisibleCoordinateBounds(
                MLNCoordinateBounds(sw: sw, ne: ne),
                edgePadding: MapEdgeInsets(top: pad, left: pad, bottom: pad, right: pad),
                animated: false,
                completionHandler: nil
            )
        }

        /// Counts rendered features per style layer drawn from the local PMTiles source.
        func reportRenderedFeatures(on mapView: MLNMapView) {
            guard let onRender else { return }
            var counts: [String: Int] = [:]
            for layerID in InstalledPack.offlineStyleVectorLayerIDs {
                #if canImport(UIKit)
                let features = mapView.visibleFeatures(in: mapView.bounds, styleLayerIdentifiers: [layerID])
                #else
                let features = mapView.visibleFeatures(in: mapView.bounds, styleLayerIdentifiers: [layerID], predicate: nil)
                #endif
                counts[layerID] = features.count
            }
            onRender(counts)
        }

        func syncOverlays(
            on mapView: MLNMapView,
            place: Place?,
            waypoints: [FieldWaypoint],
            selectedWaypoint: FieldWaypoint?,
            tracks: [GPXTrack],
            gpsFix: FieldGPSFix?,
            showsHardwareUserLocation: Bool,
            focusRequest: Int
        ) {
            let shouldRefocus = focusRequest != lastFocusRequest
            lastFocusRequest = focusRequest

            #if !canImport(UIKit)
            // MapLibre for macOS draws no user location, so the puck below always stands in.
            let showsHardwareUserLocation = false
            #endif

            #if canImport(UIKit)
            if mapView.showsUserLocation != showsHardwareUserLocation {
                mapView.showsUserLocation = showsHardwareUserLocation
            }
            #endif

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

            // 3. GPX 1.1 track polylines, one for each segment so that no line crosses a gap
            let trackKey: (GPXTrack) -> String = { "\($0.id):\($0.points.count)" }
            let shownKeys = Set(tracks.map(trackKey))
            for (key, lines) in trackPolylines where !shownKeys.contains(key) {
                mapView.removeAnnotations(lines)
                trackPolylines[key] = nil
            }
            for track in tracks where trackPolylines[trackKey(track)] == nil {
                let lines = track.segments.filter { $0.count >= 2 }.map { segment in
                    var coords = segment.map {
                        CLLocationCoordinate2D(latitude: $0.latitude, longitude: $0.longitude)
                    }
                    let polyline = MLNPolyline(coordinates: &coords, count: UInt(coords.count))
                    polyline.title = track.name
                    return polyline
                }
                mapView.addAnnotations(lines)
                trackPolylines[trackKey(track)] = lines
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
                    focus(mapView, on: coordinate)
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
                    focus(mapView, on: coord)
                }
            }

            // 5. "Show on Map" for a recorded track, which may lie outside the current view
            if shouldRefocus, place == nil, selectedWaypoint == nil,
               let track = tracks.first, track.points.count >= 2, let bounds = track.bounds
            {
                pendingPackBounds = nil
                let trackPad = layoutPolicy.trackEdgePadding
                mapView.setVisibleCoordinateBounds(
                    MLNCoordinateBounds(
                        sw: CLLocationCoordinate2D(latitude: bounds.south, longitude: bounds.west),
                        ne: CLLocationCoordinate2D(latitude: bounds.north, longitude: bounds.east)
                    ),
                    edgePadding: MapEdgeInsets(top: trackPad, left: trackPad, bottom: trackPad, right: trackPad),
                    animated: true,
                    completionHandler: nil
                )
            }
        }

        private func focus(_ mapView: MLNMapView, on coordinate: CLLocationCoordinate2D) {
            #if canImport(UIKit)
            mapView.setCenter(coordinate, zoomLevel: 13.5, animated: true)
            #else
            // MapLibre for macOS sets the center and the zoom level apart.
            mapView.setCenter(coordinate, animated: false)
            mapView.zoomLevel = 13.5
            #endif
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

        nonisolated func mapView(_ mapView: MLNMapView, strokeColorForShapeAnnotation annotation: MLNShape) -> MapColor {
            MapColor(red: 0x31 / 255.0, green: 0x56 / 255.0, blue: 0x44 / 255.0, alpha: 0.92)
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
    let tracks: [GPXTrack]
    let gpsFix: FieldGPSFix?

    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @State private var hudOffset: (leading: Double, top: Double) = (14, 14)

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
                for segment in tracks.flatMap(\.segments) where segment.count >= 2 {
                    var trackPath = Path()
                    trackPath.addLines(segment.map {
                        Self.project(latitude: $0.latitude, longitude: $0.longitude, bounds: bounds, into: insetRect)
                    })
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
                        TalusFormatting.fileBytes(pack.manifest.mapFile.bytes),
                        monospaced: true
                    )
                    if let track = tracks.first, !track.points.isEmpty {
                        TalusBadge("GPX \(track.points.count) pts", systemImage: "point.topleft.down.curvedto.point.bottomright.up", monospaced: true)
                    }
                }
                if let bounds = pack.manifest.map.bounds {
                    Text(
                        "W \(GeoMath.formatFixed(bounds.west, decimals: 3))  S \(GeoMath.formatFixed(bounds.south, decimals: 3))  E \(GeoMath.formatFixed(bounds.east, decimals: 3))  N \(GeoMath.formatFixed(bounds.north, decimals: 3))"
                    )
                        .font(.caption2.monospacedDigit())
                        .foregroundStyle(.secondary)
                        .lineLimit(dynamicTypeSize.isAccessibilitySize ? 2 : 1)
                        .minimumScaleFactor(0.8)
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
            .padding(.leading, hudOffset.leading)
            .padding(.top, hudOffset.top)
        }
        #if os(iOS) && compiler(>=6.4)
        .modifier(DuoMapReservedRegionModifier { offset in
            hudOffset = offset
        })
        #endif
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

#if os(iOS) && compiler(>=6.4)
private struct MapHUDOffsetPair: Equatable, Sendable {
    let leading: Double
    let top: Double
}

private struct DuoMapReservedRegionModifier: ViewModifier {
    let onChangeOffset: @MainActor ((leading: Double, top: Double)) -> Void

    func body(content: Content) -> some View {
        if #available(iOS 27.1, *) {
            content.onGeometryChange(for: MapHUDOffsetPair.self) { proxy in
                let occlusions = proxy.reservedRegions(kind: .occlusion).map { region in
                    TalusOcclusionRegion(
                        minX: region.frame.minX,
                        minY: region.frame.minY,
                        maxX: region.frame.maxX,
                        maxY: region.frame.maxY,
                        isActive: region.isActive
                    )
                }
                let divisions = proxy.reservedRegions(kind: .division, options: .includeInactive).map { region in
                    TalusFoldDivision(
                        minX: region.frame.minX,
                        maxX: region.frame.maxX,
                        width: region.frame.width,
                        height: region.frame.height,
                        isActive: region.isActive
                    )
                }
                let computed = TalusMapHUDPlacement.topLeadingOffset(
                    hudWidth: 340,
                    hudHeight: 110,
                    containerWidth: proxy.size.width,
                    containerHeight: proxy.size.height,
                    occlusions: occlusions,
                    divisions: divisions
                )
                return MapHUDOffsetPair(leading: computed.leading, top: computed.top)
            } action: { newValue in
                onChangeOffset((newValue.leading, newValue.top))
            }
        } else {
            content
        }
    }
}
#endif
#endif
