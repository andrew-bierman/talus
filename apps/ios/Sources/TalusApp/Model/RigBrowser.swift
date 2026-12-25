#if canImport(SwiftUI)
import Foundation
import Observation
#if canImport(Network)
import Network
#endif

/// Discovered local Talus appliance advertised over Bonjour (`_http._tcp` / `talus.local`).
public struct DiscoveredRig: Sendable, Equatable, Identifiable {
    public let id: String
    public let name: String
    public let suggestedURL: String

    public init(id: String, name: String, suggestedURL: String) {
        self.id = id
        self.name = name
        self.suggestedURL = suggestedURL
    }
}

/// Network reachability summary for field orientation (airplane mode vs local Wi-Fi).
public enum FieldLinkState: String, Sendable, Equatable {
    case offline = "Offline"
    case localWiFi = "Wi-Fi"
    case wiredOrLoopback = "LAN"
    case cellular = "Cellular"
    case unknown = "Checking"
}

/// Monitors local network state and discovers `talus.local` Bonjour advertisements via `Network.framework`.
@MainActor
@Observable
public final class RigBrowser {
    public private(set) var discoveredRigs: [DiscoveredRig] = []
    public private(set) var linkState: FieldLinkState = .unknown
    public private(set) var isBrowsing = false
    public private(set) var browseNote: String?

    #if canImport(Network)
    private var browser: NWBrowser?
    private var pathMonitor: NWPathMonitor?
    #endif

    public init() {}

    public func startMonitoring() {
        #if canImport(Network)
        if pathMonitor == nil {
            let monitor = NWPathMonitor()
            monitor.pathUpdateHandler = { [weak self] path in
                let mapped = Self.mapLinkState(path)
                Task { @MainActor [weak self] in
                    self?.linkState = mapped
                }
            }
            monitor.start(queue: DispatchQueue.global(qos: .utility))
            self.pathMonitor = monitor
        }
        #endif
    }

    public func startBonjourDiscovery() {
        #if canImport(Network)
        guard browser == nil else { return }
        let parameters = NWParameters.tcp
        parameters.includePeerToPeer = true
        let nwBrowser = NWBrowser(
            for: .bonjour(type: "_http._tcp", domain: "local."),
            using: parameters
        )
        nwBrowser.stateUpdateHandler = { [weak self] state in
            let update: (browsing: Bool, note: String?)? = switch state {
            case .ready:
                (true, nil)
            case .waiting(let error):
                (false, "Local discovery waiting (\(error.localizedDescription)). Allow Local Network access for Talus in Settings, or enter the rig URL directly.")
            case .failed(let error):
                (false, "Bonjour unavailable (\(error.localizedDescription)). Enter the rig IP or URL directly.")
            case .cancelled:
                (false, nil)
            default:
                nil
            }
            guard let update else { return }
            Task { @MainActor [weak self] in
                self?.isBrowsing = update.browsing
                if let note = update.note {
                    self?.browseNote = note
                } else if update.browsing {
                    self?.browseNote = nil
                }
            }
        }
        nwBrowser.browseResultsChangedHandler = { [weak self] results, _ in
            let rigs = Self.extractTalusRigs(from: results)
            Task { @MainActor [weak self] in
                self?.discoveredRigs = rigs
            }
        }
        nwBrowser.start(queue: DispatchQueue.global(qos: .userInitiated))
        self.browser = nwBrowser
        self.isBrowsing = true
        #endif
    }

    public func stopBonjourDiscovery() {
        #if canImport(Network)
        browser?.cancel()
        browser = nil
        isBrowsing = false
        #endif
    }

    public func stopAll() {
        stopBonjourDiscovery()
        #if canImport(Network)
        pathMonitor?.cancel()
        pathMonitor = nil
        #endif
    }

    #if canImport(Network)
    nonisolated private static func mapLinkState(_ path: NWPath) -> FieldLinkState {
        guard path.status == .satisfied else {
            return .offline
        }
        if path.usesInterfaceType(.wifi) {
            return .localWiFi
        }
        if path.usesInterfaceType(.wiredEthernet) || path.usesInterfaceType(.loopback) {
            return .wiredOrLoopback
        }
        if path.usesInterfaceType(.cellular) {
            return .cellular
        }
        return .localWiFi
    }

    nonisolated private static func extractTalusRigs(from results: Set<NWBrowser.Result>) -> [DiscoveredRig] {
        var found: [DiscoveredRig] = []
        for result in results {
            if case let .service(name, type, domain, _) = result.endpoint {
                let lower = name.lowercased()
                guard lower.contains("talus") || lower.contains("field") else {
                    continue
                }
                let hostSlug = name
                    .lowercased()
                    .replacingOccurrences(of: " ", with: "-")
                let cleanDomain = domain.trimmingCharacters(in: CharacterSet(charactersIn: "."))
                let suggested = lower == "talus"
                    ? TalusAppBuildInfo.defaultRigAddress
                    : "http://\(hostSlug).\(cleanDomain):8090"
                found.append(
                    DiscoveredRig(
                        id: "\(name).\(type).\(domain)",
                        name: name,
                        suggestedURL: suggested
                    )
                )
            }
        }
        return found.sorted { $0.name < $1.name }
    }
    #endif
}
#endif
