#if canImport(SwiftUI)
import Foundation
import TalusPackCore

extension TalusAppModel {
    /// Reads a GPX file and shows what it holds. Nothing is saved until `saveImport`.
    public func openGPXFile(_ url: URL) async {
        await onLaunch()
        // iCloud can take long over a file. By then another may have been opened, and the newest wins.
        openedFiles += 1
        let request = openedFiles
        await waitForImportSave()
        guard request == openedFiles else { return }
        errorMessage = nil
        let takenNames = Set(savedTracks.map(\.name))
        do {
            let opened = try await Task.detached(priority: .userInitiated) {
                defer { Self.removeInboxCopy(at: url) }
                return try Self.readGPXFile(at: url, takenNames: takenNames)
            }.value
            await waitForImportSave()
            guard request == openedFiles else { return }
            activeSheet = .gpxImport
            pendingImport = opened
        } catch {
            guard request == openedFiles else { return }
            errorMessage = error.localizedDescription
        }
    }

    /// Saving closes the import sheet, which would take a newer file with it.
    private func waitForImportSave() async {
        while isSavingImport { try? await Task.sleep(for: .milliseconds(50)) }
    }

    /// Another app owns the file, and iCloud may have to download it first.
    nonisolated private static func readGPXFile(at url: URL, takenNames: Set<String>) throws -> GPXImport {
        let hasAccess = url.startAccessingSecurityScopedResource()
        defer { if hasAccess { url.stopAccessingSecurityScopedResource() } }
        var result: Result<GPXImport, any Error> = .failure(GPXImportError.unreadable)
        NSFileCoordinator().coordinate(readingItemAt: url, error: nil) { readable in
            result = Result { try GPXImport(contentsOf: readable, takenNames: takenNames) }
        }
        return try result.get()
    }

    /// iOS puts a copy here when the other app does not share its own file, and leaves it to Talus to delete.
    nonisolated private static func removeInboxCopy(at url: URL) {
        #if os(iOS)
        let folder = url.deletingLastPathComponent().standardizedFileURL
        let inbox = URL.documentsDirectory.appendingPathComponent("Inbox", isDirectory: true).standardizedFileURL
        if folder.path == inbox.path { try? FileManager.default.removeItem(at: url) }
        #endif
    }

    public func saveImport() async {
        guard let opened = pendingImport, !isSavingImport else { return }
        isSavingImport = true
        defer { isSavingImport = false }
        errorMessage = nil
        do {
            try await opened.save(tracks: trackStore, waypoints: waypointStore)
        } catch {
            errorMessage = "Nothing was imported. \(error.localizedDescription)"
            return
        }
        await reloadNavigationState()
        activeSheet = nil
        if let track = opened.tracks.first {
            if canShowOnMap(track) { focusTrack(track) }
        } else if let waypoint = opened.waypoints.first {
            focusWaypoint(waypoint)
        }
        statusBanner = "Imported \(opened.summary)."
    }
}
#endif
