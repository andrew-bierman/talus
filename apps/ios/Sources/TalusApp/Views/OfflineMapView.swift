#if canImport(SwiftUI)
import SwiftUI
import TalusPackCore
#if canImport(MapLibre) && canImport(UIKit)
import CoreLocation
import MapLibre
import UIKit
#endif

/// Renders a verified local `map.pmtiles` archive directly from device storage using MapLibre Native
/// (`pmtiles://file://...`), with a zero-network SwiftUI topographic coverage canvas fallback when
/// building on macOS CLI or without `MapLibre.xcframework`.
public struct OfflineMapView: View {
    public let pack: InstalledPack
    public let selectedPlace: Place?

    public init(pack: InstalledPack, selectedPlace: Place?) {
        self.pack = pack
        self.selectedPlace = selectedPlace
    }

    public var body: some View {
        #if canImport(MapLibre) && canImport(UIKit)
        MapLibrePMTilesRepresentable(pack: pack, selectedPlace: selectedPlace)
            .clipShape(RoundedRectangle(cornerRadius: 16))
            .overlay(
                RoundedRectangle(cornerRadius: 16)
                    .strokeBorder(TalusTheme.glassStroke, lineWidth: 1)
            )
            .accessibilityElement(children: .contain)
            .accessibilityLabel("Offline map")
        #else
        OfflineCoverageCanvasView(pack: pack, selectedPlace: selectedPlace)
            .clipShape(RoundedRectangle(cornerRadius: 16))
            .overlay(
                RoundedRectangle(cornerRadius: 16)
                    .strokeBorder(TalusTheme.glassStroke, lineWidth: 1)
            )
            .accessibilityElement(children: .contain)
            .accessibilityLabel("Offline map")
        #endif
    }
}

#if canImport(MapLibre) && canImport(UIKit)
private struct MapLibrePMTilesRepresentable: UIViewRepresentable {
    let pack: InstalledPack
    let selectedPlace: Place?

    func makeCoordinator() -> Coordinator {
        Coordinator()
    }

    func makeUIView(context: Context) -> MLNMapView {
        let mapView = MLNMapView(frame: .zero)
        mapView.delegate = context.coordinator
        mapView.logoView.isHidden = true
        mapView.attributionButton.isHidden = true
        context.coordinator.configure(mapView: mapView, with: pack)
        return mapView
    }

    func updateUIView(_ mapView: MLNMapView, context: Context) {
        if context.coordinator.loadedPackVersion != pack.versionID {
            context.coordinator.configure(mapView: mapView, with: pack)
        }
        context.coordinator.updateSelection(on: mapView, place: selectedPlace)
    }

    @MainActor
    final class Coordinator: NSObject, MLNMapViewDelegate {
        var loadedPackVersion: String?
        private var activeAnnotation: MLNPointAnnotation?
        private var styleTempURL: URL?

        func configure(mapView: MLNMapView, with pack: InstalledPack) {
            loadedPackVersion = pack.versionID
            let styleURL = pack.directoryURL.appendingPathComponent(".offline-style.json", isDirectory: false)
            if let data = pack.offlineMapLibreStyleJSON().data(using: .utf8) {
                try? data.write(to: styleURL, options: .atomic)
                self.styleTempURL = styleURL
                mapView.styleURL = styleURL
            }
            if let bounds = pack.manifest.map.bounds {
                let sw = CLLocationCoordinate2D(latitude: bounds.south, longitude: bounds.west)
                let ne = CLLocationCoordinate2D(latitude: bounds.north, longitude: bounds.east)
                mapView.setVisibleCoordinateBounds(
                    MLNCoordinateBounds(sw: sw, ne: ne),
                    edgePadding: UIEdgeInsets(top: 28, left: 28, bottom: 28, right: 28),
                    animated: false,
                    completionHandler: nil
                )
            }
        }

        func updateSelection(on mapView: MLNMapView, place: Place?) {
            if let existing = activeAnnotation {
                mapView.removeAnnotation(existing)
                activeAnnotation = nil
            }
            guard let place else { return }
            let coordinate = CLLocationCoordinate2D(latitude: place.latitude, longitude: place.longitude)
            let annotation = MLNPointAnnotation()
            annotation.coordinate = coordinate
            annotation.title = place.name
            annotation.subtitle = place.category
            mapView.addAnnotation(annotation)
            activeAnnotation = annotation
            mapView.setCenter(coordinate, zoomLevel: 13.5, animated: true)
        }
    }
}
#endif

private struct OfflineCoverageCanvasView: View {
    let pack: InstalledPack
    let selectedPlace: Place?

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

                if let place = selectedPlace, let bounds = pack.manifest.map.bounds {
                    let normalizedX = (place.longitude - bounds.west) / bounds.longitudeSpan
                    let normalizedY = 1.0 - ((place.latitude - bounds.south) / bounds.latitudeSpan)
                    let clampedX = min(max(normalizedX, 0.02), 0.98)
                    let clampedY = min(max(normalizedY, 0.02), 0.98)
                    let point = CGPoint(
                        x: insetRect.minX + insetRect.width * clampedX,
                        y: insetRect.minY + insetRect.height * clampedY
                    )
                    let halo = CGRect(x: point.x - 12, y: point.y - 12, width: 24, height: 24)
                    let pin = CGRect(x: point.x - 5, y: point.y - 5, width: 10, height: 10)
                    context.fill(Path(ellipseIn: halo), with: .color(TalusTheme.pine.opacity(0.22)))
                    context.fill(Path(ellipseIn: pin), with: .color(TalusTheme.pine))
                }
            }

            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 6) {
                    TalusBadge("Local PMTiles", systemImage: "internaldrive.fill", isEmphasized: true)
                    TalusBadge(
                        ByteCountFormatter.string(fromByteCount: pack.manifest.mapFile.bytes, countStyle: .file),
                        monospaced: true
                    )
                }
                if let bounds = pack.manifest.map.bounds {
                    Text(String(format: "W %.3f  S %.3f  E %.3f  N %.3f", bounds.west, bounds.south, bounds.east, bounds.north))
                        .font(.caption2.monospacedDigit())
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                        .fixedSize(horizontal: true, vertical: false)
                }
            }
            .padding(10)
            .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 12))
            .overlay(
                RoundedRectangle(cornerRadius: 12)
                    .strokeBorder(TalusTheme.glassStroke, lineWidth: 1)
            )
            .padding(14)
        }
    }
}
#endif
