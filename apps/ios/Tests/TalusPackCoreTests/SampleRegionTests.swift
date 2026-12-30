import Foundation
import Testing
@testable import TalusPackCore

@Suite("Installing a trip pack that ships inside the app")
struct SampleRegionTests {
    private let directory = FileManager.default.temporaryDirectory
        .appendingPathComponent("talus-sample-\(UUID().uuidString)", isDirectory: true)

    private var source: URL { directory.appendingPathComponent("SampleRegion", isDirectory: true) }
    private var packs: URL { directory.appendingPathComponent("Packs", isDirectory: true) }

    private func writeSample() throws {
        try FileManager.default.createDirectory(at: source, withIntermediateDirectories: true)
        let map = Data("sample map".utf8)
        let search = Data("sample index".utf8)
        let manifest = try TripPackManifest(
            map: LibraryEntry(
                id: SHA256Digest.hex(for: map),
                title: "Leadville, Colorado",
                source: "https://build.protomaps.com/sample.pmtiles",
                attribution: "© OpenStreetMap contributors · Protomaps",
                license: "ODbL-1.0",
                bytes: Int64(map.count),
                sha256: SHA256Digest.hex(for: map),
                bounds: BoundingBox(west: -106.55, south: 39.13, east: -106.14, north: 39.40)
            ),
            files: [
                PackFile(name: "map.pmtiles", bytes: Int64(map.count), sha256: SHA256Digest.hex(for: map)),
                PackFile(name: "search.sqlite", bytes: Int64(search.count), sha256: SHA256Digest.hex(for: search)),
            ],
            places: PackPlacesMetadata(count: 1, source: "https://download.geofabrik.de/colorado.osm.pbf")
        )
        try map.write(to: source.appendingPathComponent("map.pmtiles"))
        try search.write(to: source.appendingPathComponent("search.sqlite"))
        try manifest.canonicalJSONData().write(to: source.appendingPathComponent("manifest.json"))
    }

    @Test("It becomes the active pack, stays after a relaunch, and can be opened again")
    func installsAndActivates() async throws {
        defer { try? FileManager.default.removeItem(at: directory) }
        try writeSample()

        let installed = try await PackStore(rootDirectoryURL: packs).installPack(from: source)
        let relaunched = PackStore(rootDirectoryURL: packs)
        #expect(try await relaunched.installedPack(verifyDigests: true) == installed)
        #expect(try await relaunched.installPack(from: source) == installed)
        #expect(try await relaunched.listInstalledPacks(verifyDigests: true) == [installed])
        #expect(FileManager.default.fileExists(atPath: source.appendingPathComponent("map.pmtiles").path))
    }

    @Test("A damaged installed copy is replaced")
    func repairsADamagedCopy() async throws {
        defer { try? FileManager.default.removeItem(at: directory) }
        try writeSample()
        let store = PackStore(rootDirectoryURL: packs)
        let installed = try await store.installPack(from: source)
        try Data("sample MAP".utf8).write(to: installed.mapFileURL)

        _ = try await store.installPack(from: source)

        #expect(try await store.installedPack(verifyDigests: true) == installed)
    }

    @Test("A sample that does not match its checksums installs nothing")
    func refusesADamagedSample() async throws {
        defer { try? FileManager.default.removeItem(at: directory) }
        try writeSample()
        try Data("sample MAP".utf8).write(to: source.appendingPathComponent("map.pmtiles"))
        let store = PackStore(rootDirectoryURL: packs)

        await #expect(throws: PackError.self) { try await store.installPack(from: source) }

        #expect(try await store.installedPack() == nil)
        #expect(try FileManager.default.contentsOfDirectory(atPath: packs.path).isEmpty)
    }
}
